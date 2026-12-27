import type { SearchClient } from '@azure/search-documents';
import type { PrismaService } from '../prisma.service';
import { AzureChunkSearch, cosineFromScore } from './azure-chunk-search';
import type { IndexedChunk } from './azure-documents';

// The score Azure AI Search returns for a given cosine similarity.
const scoreOf = (similarity: number) => 1 / (1 + (1 - similarity));

describe('AzureChunkSearch', () => {
  let client: { search: jest.Mock };
  let prisma: { document: { findMany: jest.Mock } };
  let backend: AzureChunkSearch;

  const hits = (...items: [string, number, number][]) => {
    const results = items.map(([documentId, chunkIndex, similarity]) => ({
      score: scoreOf(similarity),
      document: { documentId, chunkIndex, content: `text ${chunkIndex}` },
    }));
    client.search.mockResolvedValue({ results });
  };
  const search = (userId = 'user_a', minSimilarity = 0.47) =>
    backend.search({ userId, embedding: [0.6, 0.8], minSimilarity });

  beforeEach(() => {
    client = { search: jest.fn() };
    prisma = { document: { findMany: jest.fn() } };
    prisma.document.findMany.mockResolvedValue([
      { id: 'doc-1', metadata: { originalName: 'plan.pdf' } },
      { id: 'doc-2', metadata: {} },
    ]);
    backend = new AzureChunkSearch(
      client as unknown as SearchClient<IndexedChunk>,
      prisma as unknown as PrismaService,
    );
  });

  it('turns the scores measured on Azure back into cosine similarity', () => {
    // Measured on 2026-12-27; the cosines were computed from the vectors themselves.
    expect(cosineFromScore(0.8133)).toBeCloseTo(0.7705, 3);
    expect(cosineFromScore(0.501)).toBeCloseTo(0.0041, 3);
  });

  it('filters on the owner before the nearest chunks are picked', async () => {
    hits();
    await search();

    expect(client.search).toHaveBeenCalledWith(
      '*',
      expect.objectContaining({
        filter: "userId eq 'user_a'",
        vectorSearchOptions: expect.objectContaining({
          filterMode: 'preFilter',
        }) as unknown,
      }),
    );
  });

  it('quotes the user ID, so it cannot change the filter', async () => {
    hits();
    await search("x' or userId ne '");

    const [, options] = client.search.mock.calls[0] as [
      string,
      { filter: string },
    ];
    expect(options.filter).toBe("userId eq 'x'' or userId ne '''");
  });

  it('applies the cut-off to the similarity, not to the score', async () => {
    // Similarity 0.3 has a score of 0.59, which would pass a cut-off of 0.47.
    hits(['doc-1', 4, 0.8], ['doc-2', 0, 0.6], ['doc-1', 1, 0.3]);

    await expect(search()).resolves.toEqual([
      {
        document: 'plan.pdf',
        chunk: 4,
        content: 'text 4',
        similarity: expect.closeTo(0.8, 5) as number,
      },
      {
        document: 'doc-2', // no file name
        chunk: 0,
        content: 'text 0',
        similarity: expect.closeTo(0.6, 5) as number,
      },
    ]);
  });

  it("drops chunks whose document is not among the caller's READY documents", async () => {
    hits(['deleted', 0, 0.9], ['doc-1', 0, 0.8]);

    const results = await search();
    expect(results.map((r) => r.document)).toEqual(['plan.pdf']);
    expect(prisma.document.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { in: ['deleted', 'doc-1'] },
          userId: 'user_a',
          status: 'READY',
        },
      }),
    );
  });
});
