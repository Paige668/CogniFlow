import { Test } from '@nestjs/testing';
import { Job, UnrecoverableError } from 'bullmq';
import { APICallError, LoadAPIKeyError } from 'ai';
import { Prisma } from '@prisma/client';
import { AzureDocuments } from './azure-documents';
import { DocumentsProcessor, ProcessDocumentJob } from './documents.processor';
import { PrismaService } from '../prisma.service';
import { EmbeddingService } from '../embedding.service';
import { CHUNK_OVERLAP, CHUNK_SIZE } from './chunking';

// A job as BullMQ hands it to the worker: `attemptsMade` counts the attempts that already failed.
function makeJob(attemptsMade: number, attempts = 3) {
  return {
    id: 'job-1',
    name: 'process-document',
    data: { documentId: 'doc-1' },
    attemptsMade,
    opts: { attempts },
  } as unknown as Job<ProcessDocumentJob>;
}

function apiError(
  statusCode: number,
  message: string,
  isRetryable: boolean,
  data?: unknown,
) {
  return new APICallError({
    message,
    url: 'https://api.openai.com/v1/embeddings',
    requestBodyValues: {},
    statusCode,
    isRetryable,
    data,
  });
}

// Shape of the error OpenAI returned on 2026-09-29 for an account without credits.
const outOfCredits = () =>
  apiError(429, 'You have no credits remaining.', true, {
    error: { type: 'insufficient_quota', code: 'credit_balance_exhausted' },
  });

describe('DocumentsProcessor', () => {
  let processor: DocumentsProcessor;
  let prisma: {
    document: { findUnique: jest.Mock; updateMany: jest.Mock };
    $executeRaw: jest.Mock;
    $transaction: jest.Mock;
  };
  let embeddings: { embedMany: jest.Mock };

  // The statements the worker ran in its one transaction, in order.
  const transactionStatements = () => {
    const [statements] = prisma.$transaction.mock.calls[0] as [Prisma.Sql[]];
    return statements;
  };

  beforeEach(async () => {
    prisma = {
      document: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'doc-1',
          userId: 'user_a',
          content: 'hello world',
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      // Hands back the statement, so the test can read what went into the transaction.
      $executeRaw: jest.fn((statement: Prisma.Sql) => statement),
      $transaction: jest.fn().mockResolvedValue([]),
    };
    embeddings = { embedMany: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      providers: [
        DocumentsProcessor,
        { provide: AzureDocuments, useValue: null },
        { provide: PrismaService, useValue: prisma },
        { provide: EmbeddingService, useValue: embeddings },
      ],
    }).compile();
    processor = moduleRef.get(DocumentsProcessor);
  });

  it('embeds the stored content without SDK retries, stores its chunks and marks the document READY', async () => {
    embeddings.embedMany.mockResolvedValue([[0.6, 0.8]]);

    await processor.process(makeJob(0));

    expect(embeddings.embedMany).toHaveBeenCalledWith(['hello world'], {
      maxRetries: 0,
    });
    const [remove, insert, ready] = transactionStatements();
    expect(remove.sql).toContain('DELETE FROM document_chunks');
    expect(remove.values).toEqual(['doc-1']);
    expect(insert.sql).toContain('INSERT INTO document_chunks');
    // documentId, the document's owner, index, start, end, content, vector
    expect(insert.values).toEqual([
      'doc-1',
      'user_a',
      0,
      0,
      11,
      'hello world',
      '[0.6,0.8]',
    ]);
    expect(ready.sql).toContain("status = 'READY'");
    expect(ready.values).toEqual(['doc-1']);
    expect(prisma.document.updateMany).not.toHaveBeenCalled();
  });

  it('splits a long document into overlapping chunks and stores each with its own vector', async () => {
    const content = 'a'.repeat(CHUNK_SIZE) + 'b'.repeat(CHUNK_SIZE);
    prisma.document.findUnique.mockResolvedValue({
      id: 'doc-1',
      userId: 'user_a',
      content,
    });
    embeddings.embedMany.mockImplementation((values: string[]) =>
      Promise.resolve(values.map((_, i) => [i, 1])),
    );

    await processor.process(makeJob(0));

    const [values] = embeddings.embedMany.mock.calls[0] as [string[]];
    const step = CHUNK_SIZE - CHUNK_OVERLAP;
    expect(values).toEqual([
      content.slice(0, CHUNK_SIZE),
      content.slice(step, step + CHUNK_SIZE),
      content.slice(2 * step),
    ]);
    const insert = transactionStatements()[1];
    // 7 values per chunk; each chunk gets the vector at its own position.
    expect(insert.values).toHaveLength(3 * 7);
    expect([insert.values[6], insert.values[13], insert.values[20]]).toEqual([
      '[0,1]',
      '[1,1]',
      '[2,1]',
    ]);
  });

  it('marks a document without text FAILED without calling the embedding API', async () => {
    prisma.document.findUnique.mockResolvedValue({
      id: 'doc-1',
      userId: 'user_a',
      content: '',
    });

    await processor.process(makeJob(0));

    expect(embeddings.embedMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.document.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc-1' },
      data: { status: 'FAILED', error: 'Document has no text to search.' },
    });
  });

  it('rethrows a transient error for BullMQ to retry and leaves the document PENDING', async () => {
    const error = apiError(429, 'Rate limit reached', true);
    embeddings.embedMany.mockRejectedValue(error);

    await expect(processor.process(makeJob(0))).rejects.toBe(error);
    expect(prisma.document.updateMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('marks the document FAILED when a transient error happens on the last attempt', async () => {
    embeddings.embedMany.mockRejectedValue(
      apiError(429, 'Rate limit reached', true),
    );

    await expect(processor.process(makeJob(2))).rejects.toThrow(
      'Rate limit reached',
    );
    expect(prisma.document.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc-1' },
      data: { status: 'FAILED', error: 'Rate limit reached' },
    });
  });

  it.each([
    ['a rejected API key', apiError(401, 'Incorrect API key provided', false)],
    [
      'an input that is too long',
      apiError(400, 'Maximum context length is 8192 tokens', false),
    ],
    [
      'a missing API key',
      new LoadAPIKeyError({ message: 'OpenAI API key is missing' }),
    ],
    [
      'an account without credits (a 429 the SDK calls retryable)',
      outOfCredits(),
    ],
  ])(
    'fails fast on %s: FAILED on the first attempt, no retries',
    async (_, error) => {
      embeddings.embedMany.mockRejectedValue(error);

      const thrown = await processor
        .process(makeJob(0))
        .catch((e: unknown) => e);

      expect(thrown).toBeInstanceOf(UnrecoverableError);
      expect(prisma.document.updateMany).toHaveBeenCalledWith({
        where: { id: 'doc-1' },
        data: { status: 'FAILED', error: error.message },
      });
    },
  );

  it('skips a document that was deleted before it was processed', async () => {
    prisma.document.findUnique.mockResolvedValue(null);

    await processor.process(makeJob(0));

    expect(embeddings.embedMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
