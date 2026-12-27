/**
 * Chunk search and deletion against a real PostgreSQL with pgvector (no OpenAI calls).
 *
 * Run from apps/api with Docker running: npm run test:int
 * Uses its own database, cogniflow_test, which it migrates and empties; the development
 * database is not touched (connectToSeparateDatabase checks which database it reached).
 */
import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Queue } from 'bullmq';
import { PrismaService } from '../src/prisma.service';
import { EmbeddingService } from '../src/embedding.service';
import { FeatureFlagsService } from '../src/feature-flags.service';
import { AgentService } from '../src/documents/agent.service';
import { PgvectorChunkSearch } from '../src/documents/pgvector-chunk-search';
import { DocumentsService } from '../src/documents/documents.service';
import { connectToSeparateDatabase } from './separate-database';

const DIMENSIONS = 1536;

// Unit vector a·e0 + b·e1 (a² + b² = 1): its cosine similarity to e0 is a.
function vector(a: number, b: number): string {
  const values = new Array<number>(DIMENSIONS).fill(0);
  values[0] = a;
  values[1] = b;
  return `[${values.join(',')}]`;
}
const QUERY = [1, ...new Array<number>(DIMENSIONS - 1).fill(0)]; // e0

describe('chunk search on PostgreSQL', () => {
  let prisma: PrismaService;
  let agent: AgentService;
  let documents: DocumentsService;

  async function addDocument(userId: string, chunkVectors: string[]) {
    const doc = await prisma.document.create({
      data: {
        userId,
        content: `document of ${userId}`,
        status: 'READY',
        metadata: { originalName: `${userId}.md` },
      },
    });
    for (const [index, embedding] of chunkVectors.entries()) {
      await insertChunk(doc.id, userId, index, embedding);
    }
    return doc.id;
  }

  function insertChunk(
    documentId: string,
    userId: string,
    index: number,
    embedding: string,
  ) {
    return prisma.$executeRaw(Prisma.sql`
      INSERT INTO document_chunks
        ("documentId", "userId", "chunkIndex", "startOffset", "endOffset", content, embedding)
      VALUES (${documentId}, ${userId}, ${index}, 0, 1,
        ${`chunk ${index} of ${userId}`}, ${embedding}::vector)`);
  }

  const chunkCount = (documentId: string) =>
    prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM document_chunks WHERE "documentId" = ${documentId}`.then(
      ([row]) => row.n,
    );

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = await connectToSeparateDatabase('cogniflow_test');
    const embeddings = {
      embed: () => Promise.resolve(QUERY),
    } as unknown as EmbeddingService;
    agent = new AgentService(
      new PgvectorChunkSearch(prisma),
      embeddings,
      new FeatureFlagsService(),
    );
    // remove() only uses the database; the queue is for uploads.
    documents = new DocumentsService(prisma, {} as Queue);
  });

  beforeEach(async () => {
    await prisma.document.deleteMany(); // chunks go with their documents
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it("returns only the caller's chunks, chosen before LIMIT 3", async () => {
    // B has five chunks identical to the query; A has one weaker match. If the owner filter ran
    // after ORDER BY ... LIMIT 3, the top 3 would be B's and A would get nothing.
    await addDocument(
      'user_b',
      Array.from({ length: 5 }, () => vector(1, 0)),
    );
    await addDocument('user_a', [vector(0.6, 0.8)]);

    const forA = await agent.searchKnowledgeBase('user_a', 'anything');
    expect(forA).toEqual([
      {
        document: 'user_a.md',
        chunk: 0,
        content: 'chunk 0 of user_a',
        similarity: expect.closeTo(0.6, 5) as number,
      },
    ]);

    const forB = await agent.searchKnowledgeBase('user_b', 'anything');
    expect(forB).toHaveLength(3);
    expect(forB.every((r) => r.document === 'user_b.md')).toBe(true);

    expect(await agent.searchKnowledgeBase('user_c', 'anything')).toEqual([]);
  });

  it('returns the 3 most similar chunks, best first, however weak they are', async () => {
    await addDocument('user_a', [
      vector(0, 1),
      vector(0.28, 0.96),
      vector(-1, 0),
      vector(0.6, 0.8),
    ]);

    const results = await agent.searchKnowledgeBase('user_a', 'anything');
    expect(results.map((r) => r.chunk)).toEqual([3, 1, 0]);
  });

  it("deletes a document's chunks with it, and leaves other documents' chunks", async () => {
    const docA = await addDocument('user_a', [vector(1, 0), vector(0.6, 0.8)]);
    const docB = await addDocument('user_b', [vector(1, 0)]);

    await documents.remove('user_a', docA);

    expect(await chunkCount(docA)).toBe(0);
    expect(await chunkCount(docB)).toBe(1);
    expect(await agent.searchKnowledgeBase('user_a', 'anything')).toEqual([]);
  });

  it('rejects a chunk whose owner differs from its document’s owner', async () => {
    const docA = await addDocument('user_a', []);

    await expect(insertChunk(docA, 'user_b', 0, vector(1, 0))).rejects.toThrow(
      /document_chunks_documentId_userId_fkey/,
    );
  });
});
