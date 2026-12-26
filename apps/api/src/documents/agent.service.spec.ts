import { Test } from '@nestjs/testing';
import type { Tool } from 'ai';
import { AgentService, MIN_SIMILARITY } from './agent.service';
import { ChunkSearch } from './chunk-search';
import { PgvectorChunkSearch } from './pgvector-chunk-search';
import { PrismaService } from '../prisma.service';
import { EmbeddingService } from '../embedding.service';
import { FeatureFlagsService } from '../feature-flags.service';

describe('AgentService search tool', () => {
  let agent: AgentService;
  let prisma: { $queryRawUnsafe: jest.Mock };

  beforeEach(async () => {
    prisma = { $queryRawUnsafe: jest.fn().mockResolvedValue([]) };
    const moduleRef = await Test.createTestingModule({
      providers: [
        AgentService,
        { provide: ChunkSearch, useClass: PgvectorChunkSearch },
        { provide: PrismaService, useValue: prisma },
        {
          provide: EmbeddingService,
          useValue: { embed: jest.fn().mockResolvedValue([0.6, 0.8]) },
        },
        { provide: FeatureFlagsService, useValue: { get: jest.fn() } },
      ],
    }).compile();
    agent = moduleRef.get(AgentService);
    jest.spyOn(agent['logger'], 'log').mockImplementation();
  });

  const search = (userId: string, query: string) => {
    const tool = agent['getSearchTool'](userId) as Tool<{ query: string }>;
    return tool.execute!(
      { query },
      { toolCallId: 'call-1', messages: [] },
    ) as Promise<unknown>;
  };

  it("searches only the caller's documents, with the owner bound as a parameter", async () => {
    await search('user_a', 'deadlines');

    const [sql, ...params] = prisma.$queryRawUnsafe.mock.calls[0] as [
      string,
      ...unknown[],
    ];
    expect(params).toEqual(['[0.6,0.8]', 'user_a', MIN_SIMILARITY]);
    expect(sql).toContain('"userId" = $2');
  });

  it('filters by owner before ranking, so LIMIT 3 picks among the caller’s documents', async () => {
    await search('user_a', 'deadlines');

    const [sql] = prisma.$queryRawUnsafe.mock.calls[0] as [string];
    // The owner filter is in the WHERE clause, which runs before ORDER BY ... LIMIT.
    const where = sql.indexOf('WHERE');
    const owner = sql.indexOf('"userId" = $2');
    const orderBy = sql.indexOf('ORDER BY');
    expect(where).toBeGreaterThan(-1);
    expect(owner).toBeGreaterThan(where);
    expect(owner).toBeLessThan(orderBy);
  });

  it("ranks the caller's chunks, not whole documents", async () => {
    await search('user_a', 'deadlines');

    const [sql] = prisma.$queryRawUnsafe.mock.calls[0] as [string];
    expect(sql).toContain('FROM document_chunks c');
    expect(sql).toContain('c."userId" = $2');
  });

  it('returns the whole text of each matching chunk, named by its document', async () => {
    const long = 'x'.repeat(1200); // the old tool cut every result to 500 characters
    prisma.$queryRawUnsafe.mockResolvedValue([
      {
        documentId: 'doc-1',
        chunkIndex: 2,
        content: long,
        metadata: { originalName: 'notes.md' },
        similarity: 0.7,
      },
      {
        documentId: 'doc-2',
        chunkIndex: 0,
        content: 'pasted text',
        metadata: {},
        similarity: 0.6,
      },
    ]);

    await expect(search('user_a', 'deadlines')).resolves.toEqual([
      { document: 'notes.md', chunk: 2, content: long, similarity: 0.7 },
      // A document without a file name is named by its ID.
      { document: 'doc-2', chunk: 0, content: 'pasted text', similarity: 0.6 },
    ]);
  });

  it('never puts the user ID into the SQL text itself', async () => {
    await search("user_a' OR '1'='1", 'deadlines');

    const [sql] = prisma.$queryRawUnsafe.mock.calls[0] as [string];
    expect(sql).not.toContain('user_a');
  });
});
