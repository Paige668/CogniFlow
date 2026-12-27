import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError, type JobsOptions } from 'bullmq';
import { Inject, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import {
  EmbeddingService,
  isPermanentEmbeddingError,
} from '../embedding.service';
import { AzureDocuments, type IngestResult } from './azure-documents';
import { chunkText } from './chunking';

export interface ProcessDocumentJob {
  documentId: string;
}

export interface AwaitIngestionJob {
  documentId: string;
  userId: string; // to find the files in Azure even after the document is deleted
}

// Looks for the result file every 2 seconds, for about 5 minutes. The waiting is done by the
// queue, so it goes on after a restart, and a document whose function crashed ends as FAILED.
export const AWAIT_INGESTION_OPTIONS: JobsOptions = {
  attempts: 150,
  backoff: { type: 'fixed', delay: 2000 },
  delay: 2000,
  stackTraceLimit: 1,
};

@Processor('documents')
export class DocumentsProcessor extends WorkerHost {
  private readonly logger = new Logger(DocumentsProcessor.name);

  constructor(
    private prisma: PrismaService,
    private embeddings: EmbeddingService,
    // null when SEARCH_BACKEND is pgvector.
    // Injected by name: the type `| null` is not enough for Nest to find the provider.
    @Inject(AzureDocuments) private azure: AzureDocuments | null = null,
  ) {
    super();
  }

  async process(
    job: Job<ProcessDocumentJob> | Job<AwaitIngestionJob>,
  ): Promise<void> {
    // await-ingestion runs every 2 seconds per document; one line is enough.
    if (job.attemptsMade === 0 || job.name !== 'await-ingestion') {
      this.logger.log(`Processing job ${job.id} of type ${job.name}`);
    }

    switch (job.name) {
      case 'process-document':
        return this.handleProcessDocument(job as Job<ProcessDocumentJob>);
      case 'await-ingestion':
        return this.handleAwaitIngestion(job as Job<AwaitIngestionJob>);
      default:
        throw new UnrecoverableError(`Unknown job name: ${job.name}`);
    }
  }

  /** Copies the outcome of the Azure Function to the document; throws while there is none. */
  private async handleAwaitIngestion(job: Job<AwaitIngestionJob>) {
    const { documentId, userId } = job.data;
    if (!this.azure) {
      await this.failIngestion(
        job,
        'Azure was switched off while this document was processed.',
      );
      return;
    }

    let result: IngestResult | null = null;
    let problem = 'no result yet';
    try {
      result = await this.azure.readResult(userId, documentId);
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    if (!result && !lastAttempt) {
      throw new Error(`Document ${documentId}: ${problem}`); // the queue looks again
    }

    const doc = await this.prisma.document.findFirst({
      where: { id: documentId, userId },
    });
    if (!doc) {
      // Deleted while the function was still working, which may have written chunks since.
      await this.azure.remove(userId, documentId);
      return;
    }
    if (!result) {
      this.logger.warn(`Gave up on document ${documentId}: ${problem}`);
      await this.failIngestion(
        job,
        'Processing took too long. Delete the document and upload it again.',
      );
      return;
    }

    await this.prisma.document.updateMany({
      where: { id: documentId, userId },
      data: {
        status: result.status,
        error: result.error,
        content: result.text ?? '',
      },
    });
    this.logger.log(
      `Document ${documentId} is ${result.status} in Azure (${result.chunkCount} chunks)`,
    );
  }

  private async failIngestion(job: Job<AwaitIngestionJob>, error: string) {
    const { documentId, userId } = job.data;
    await this.prisma.document.updateMany({
      where: { id: documentId, userId },
      data: { status: 'FAILED', error },
    });
  }

  private async handleProcessDocument(job: Job<ProcessDocumentJob>) {
    const { documentId } = job.data;

    // Load the content here instead of carrying it in the job, so every retry
    // embeds what is actually stored.
    const doc = await this.prisma.document.findUnique({
      where: { id: documentId },
    });
    if (!doc) {
      this.logger.warn(
        `Document ${documentId} was deleted before it was processed`,
      );
      return;
    }

    const chunks = chunkText(doc.content);
    if (chunks.length === 0) {
      // Nothing to embed, and retrying will not add text.
      await this.prisma.document.updateMany({
        where: { id: documentId },
        data: { status: 'FAILED', error: 'Document has no text to search.' },
      });
      return;
    }

    let vectors: number[][];
    try {
      // No SDK-level retries here: the queue retries the whole job (see DocumentsQueueModule).
      vectors = await this.embeddings.embedMany(
        chunks.map((chunk) => chunk.content),
        { maxRetries: 0 },
      );
    } catch (error) {
      throw await this.recordEmbeddingFailure(job, error);
    }

    // Every value is a bound parameter; 7 per chunk.
    const rows = chunks.map((chunk, i) => {
      const vector = `[${vectors[i].join(',')}]`; // pgvector's text format
      return Prisma.sql`(${documentId}, ${doc.userId}, ${chunk.index},
        ${chunk.start}, ${chunk.end}, ${chunk.content}, ${vector}::vector)`;
    });
    // One transaction: search sees either all chunks of the document or none, and READY only with
    // them. Deleting first makes a second run of the same job (BullMQ re-runs a job whose worker
    // died before reporting success) replace the chunks instead of failing on the primary key.
    await this.prisma.$transaction([
      this.prisma.$executeRaw(
        Prisma.sql`DELETE FROM document_chunks WHERE "documentId" = ${documentId}`,
      ),
      this.prisma.$executeRaw(
        Prisma.sql`
          INSERT INTO document_chunks
            ("documentId", "userId", "chunkIndex", "startOffset", "endOffset", content, embedding)
          VALUES ${Prisma.join(rows)}`,
      ),
      this.prisma.$executeRaw(
        Prisma.sql`
          UPDATE documents
          SET status = 'READY', error = NULL, "updatedAt" = NOW()
          WHERE id = ${documentId}`,
      ),
    ]);

    this.logger.log(
      `Document ${documentId} split into ${chunks.length} chunks, embedded and searchable`,
    );
  }

  /**
   * Marks the document FAILED once no retry is left, and returns the error to throw so
   * BullMQ skips the remaining attempts for failures that retrying cannot fix.
   */
  private async recordEmbeddingFailure(
    job: Job<ProcessDocumentJob>,
    error: unknown,
  ): Promise<Error> {
    const { documentId } = job.data;
    const message = error instanceof Error ? error.message : String(error);
    const permanent = isPermanentEmbeddingError(error);
    // Same rule BullMQ applies after we throw, so the status we record matches what the queue does next.
    const attempts = job.opts.attempts ?? 1;
    const willRetry = !permanent && job.attemptsMade + 1 < attempts;

    this.logger.warn(
      `Embedding failed for document ${documentId} (attempt ${job.attemptsMade + 1}/${attempts}, ` +
        `${willRetry ? 'will retry' : 'giving up'}): ${message}`,
    );

    if (!willRetry) {
      // updateMany: the document may have been deleted meanwhile, which is not an error.
      await this.prisma.document.updateMany({
        where: { id: documentId },
        data: { status: 'FAILED', error: message },
      });
    }

    if (permanent) return new UnrecoverableError(message);
    return error instanceof Error ? error : new Error(message);
  }
}
