import {
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import type { EmbeddingService } from '../embedding.service';
import type { PrismaService } from '../prisma.service';
import type { AzureDocuments } from './azure-documents';
import {
  DocumentsProcessor,
  type AwaitIngestionJob,
} from './documents.processor';
import { DocumentsService } from './documents.service';

const pdf = {
  originalname: 'plan.pdf',
  mimetype: 'application/pdf',
  size: 3,
  buffer: Buffer.from('pdf'),
} as Express.Multer.File;

describe('documents with SEARCH_BACKEND=azure', () => {
  let doc: { id: string; userId: string } | null;
  let prisma: { document: Record<string, jest.Mock> };
  let azure: { upload: jest.Mock; readResult: jest.Mock; remove: jest.Mock };
  let queue: { add: jest.Mock };
  let service: DocumentsService;
  let processor: DocumentsProcessor;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    doc = { id: 'doc-1', userId: 'user_a' };
    prisma = {
      document: {
        create: jest.fn(() => doc),
        findFirst: jest.fn(({ where }: { where: { userId: string } }) =>
          doc?.userId === where.userId ? doc : null,
        ),
        updateMany: jest.fn(),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    azure = { upload: jest.fn(), readResult: jest.fn(), remove: jest.fn() };
    queue = { add: jest.fn() };
    const db = prisma as unknown as PrismaService;
    const store = azure as unknown as AzureDocuments;
    service = new DocumentsService(db, queue as unknown as Queue, store);
    processor = new DocumentsProcessor(db, {} as EmbeddingService, store);
  });

  afterEach(() => jest.restoreAllMocks());

  const waitJob = (attemptsMade: number) =>
    processor.process({
      name: 'await-ingestion',
      data: { documentId: 'doc-1', userId: 'user_a' },
      attemptsMade,
      opts: { attempts: 3 },
    } as unknown as Job<AwaitIngestionJob>);

  it('uploads the file unchanged and queues only the wait for its result', async () => {
    await service.create('user_a', {}, pdf);

    expect(azure.upload).toHaveBeenCalledWith('user_a', 'doc-1', pdf.buffer);
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledWith(
      'await-ingestion',
      { documentId: 'doc-1', userId: 'user_a' },
      expect.anything(),
    );
  });

  it('leaves no document behind when the upload fails', async () => {
    azure.upload.mockRejectedValue(new Error('AccountKey=secret'));

    const failure = service.create('user_a', {}, pdf);
    await expect(failure).rejects.toThrow(ServiceUnavailableException);
    await expect(failure).rejects.not.toThrow(/secret/);
    expect(prisma.document.deleteMany).toHaveBeenCalledWith({
      where: { id: 'doc-1', userId: 'user_a' },
    });
  });

  it.each([
    ['READY', null, 'the text'],
    ['FAILED', 'It may be a scan', null],
  ])('copies a %s result to the document', async (status, error, text) => {
    azure.readResult.mockResolvedValue({ status, error, text, chunkCount: 1 });
    await waitJob(0);

    expect(prisma.document.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc-1', userId: 'user_a' },
      data: { status, error, content: text ?? '' },
    });
  });

  it('looks again while there is no result, and fails the document at the end', async () => {
    azure.readResult.mockResolvedValue(null);
    await expect(waitJob(1)).rejects.toThrow('no result yet');
    expect(prisma.document.updateMany).not.toHaveBeenCalled();

    await waitJob(2);
    expect(prisma.document.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          status: 'FAILED',
          error: expect.stringContaining('took too long') as string,
        },
      }),
    );
  });

  it('cleans up in Azure when the document was deleted during processing', async () => {
    doc = null;
    azure.readResult.mockResolvedValue({ status: 'READY', chunkCount: 1 });
    await waitJob(0);

    expect(azure.remove).toHaveBeenCalledWith('user_a', 'doc-1');
    expect(prisma.document.updateMany).not.toHaveBeenCalled();
  });

  it('deletes in Azure and in the database', async () => {
    await service.remove('user_a', 'doc-1');
    expect(azure.remove).toHaveBeenCalledWith('user_a', 'doc-1');
    expect(prisma.document.deleteMany).toHaveBeenCalled();
  });

  it("does not touch another user's document", async () => {
    await expect(service.remove('user_b', 'doc-1')).rejects.toThrow(
      NotFoundException,
    );
    expect(azure.remove).not.toHaveBeenCalled();
    expect(prisma.document.deleteMany).not.toHaveBeenCalled();
  });

  it('keeps the document listed when Azure cannot delete it', async () => {
    azure.remove.mockRejectedValue(new Error('down'));
    await expect(service.remove('user_a', 'doc-1')).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(prisma.document.deleteMany).not.toHaveBeenCalled();
  });
});
