import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { CreateDocumentDto } from './dto/create-document.dto';
import { PrismaService } from '../prisma.service';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { AzureDocuments } from './azure-documents';
import {
  AWAIT_INGESTION_OPTIONS,
  type AwaitIngestionJob,
  type ProcessDocumentJob,
} from './documents.processor';

@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);

  constructor(
    private prisma: PrismaService,
    @InjectQueue('documents') private documentsQueue: Queue,
    // null when SEARCH_BACKEND is pgvector
    // Injected by name: the type `| null` is not enough for Nest to find the provider.
    @Inject(AzureDocuments) private azure: AzureDocuments | null = null,
  ) {}

  // Every method takes the owner's Clerk user ID and puts it in the query itself, so a
  // document of another user is never loaded in the first place.

  async create(
    userId: string,
    createDocumentDto: CreateDocumentDto,
    file?: Express.Multer.File,
  ) {
    if (this.azure) {
      return this.createInAzure(this.azure, userId, createDocumentDto, file);
    }

    let content = createDocumentDto.content || '';

    // Simple mock of file processing - in real app this goes to Queue
    if (file) {
      // Check if it's a text-based file
      const textMimeTypes = ['text/plain', 'text/markdown', 'application/json'];
      if (
        textMimeTypes.includes(file.mimetype) ||
        file.mimetype.startsWith('text/')
      ) {
        content = file.buffer.toString('utf-8');
      } else {
        // For binary files (PDF, DOC, etc.), use placeholder text
        // In production, you would use proper parsers (pdf-parse, mammoth, etc.)
        content = `[Binary file: ${file.originalname}] - Content extraction not implemented yet. File size: ${file.size} bytes.`;
      }
    }

    const doc = await this.prisma.document.create({
      data: {
        userId,
        content,
        metadata: {
          originalName: file?.originalname,
          size: file?.size,
          mimeType: file?.mimetype,
        },
      },
    });

    // Queue embedding in the background; retries are configured on the queue (DocumentsQueueModule)
    const job: ProcessDocumentJob = { documentId: doc.id };
    await this.documentsQueue.add('process-document', job);

    return doc;
  }

  /** Hands the file to Azure, which reads, chunks and embeds it (see apps/doc-functions). */
  private async createInAzure(
    azure: AzureDocuments,
    userId: string,
    { content = '' }: CreateDocumentDto,
    file?: Express.Multer.File,
  ) {
    const doc = await this.prisma.document.create({
      data: {
        userId,
        content: '', // filled in with the extracted text once Azure is done
        metadata: {
          originalName: file?.originalname,
          size: file?.size,
          mimeType: file?.mimetype,
        },
      },
    });
    try {
      // The job goes first: if the API stops in between, the job still ends the PENDING state.
      const job: AwaitIngestionJob = { documentId: doc.id, userId };
      await this.documentsQueue.add(
        'await-ingestion',
        job,
        AWAIT_INGESTION_OPTIONS,
      );
      await azure.upload(userId, doc.id, file?.buffer ?? Buffer.from(content));
    } catch (error) {
      this.logger.error(`Upload to Azure failed: ${String(error)}`);
      // Nothing was accepted, so leave no document behind; the job cleans up what may be in Azure.
      await this.prisma.document.deleteMany({ where: { id: doc.id, userId } });
      throw new ServiceUnavailableException(
        'The file could not be stored. Please try again later.',
      );
    }
    return doc;
  }

  findAll(userId: string) {
    return this.prisma.document.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(userId: string, id: string) {
    const doc = await this.prisma.document.findFirst({ where: { id, userId } });
    // Same 404 for "does not exist" and "belongs to someone else", so IDs of other
    // users' documents cannot be probed.
    if (!doc) throw new NotFoundException('Document not found');
    return doc;
  }

  async remove(userId: string, id: string) {
    if (this.azure) {
      await this.findOne(userId, id); // 404 before anything of another user is touched
      try {
        // Azure first: if it fails, the document stays listed and can be deleted again.
        await this.azure.remove(userId, id);
      } catch (error) {
        this.logger.error(`Delete in Azure failed: ${String(error)}`);
        throw new ServiceUnavailableException(
          'The document could not be deleted. Please try again later.',
        );
      }
    }
    // The owner check and the delete are one statement, so nothing can change in between.
    const { count } = await this.prisma.document.deleteMany({
      where: { id, userId },
    });
    if (count === 0) throw new NotFoundException('Document not found');
    return { id };
  }
}
