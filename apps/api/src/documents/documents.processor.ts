import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import {
  EmbeddingService,
  isPermanentEmbeddingError,
} from '../embedding.service';
import { chunkText } from './chunking';

export interface ProcessDocumentJob {
  documentId: string;
}

@Processor('documents')
export class DocumentsProcessor extends WorkerHost {
  private readonly logger = new Logger(DocumentsProcessor.name);

  constructor(
    private prisma: PrismaService,
    private embeddings: EmbeddingService,
  ) {
    super();
  }

  async process(job: Job<ProcessDocumentJob>): Promise<void> {
    this.logger.log(`Processing job ${job.id} of type ${job.name}`);

    switch (job.name) {
      case 'process-document':
        return this.handleProcessDocument(job);
      default:
        throw new UnrecoverableError(`Unknown job name: ${job.name}`);
    }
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
