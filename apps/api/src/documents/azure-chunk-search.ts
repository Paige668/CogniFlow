import { SearchClient, odata } from '@azure/search-documents';
import { PrismaService } from '../prisma.service';
import type { IndexedChunk } from './azure-documents';
import {
  ChunkSearch,
  SEARCH_LIMIT,
  type ChunkQuery,
  type SearchResult,
} from './chunk-search';
import { originalName } from './original-name';

/**
 * Azure AI Search scores a cosine match as 1 / (1 + distance), where distance = 1 - similarity.
 * Undoing that gives the cosine similarity the cut-off was chosen for. Without it, an unrelated
 * chunk (similarity 0) would score 0.5 and pass the 0.47 cut-off.
 */
export function cosineFromScore(score: number): number {
  return 2 - 1 / score;
}

/** Searches the index that apps/doc-functions fills. */
export class AzureChunkSearch extends ChunkSearch {
  constructor(
    private chunks: SearchClient<IndexedChunk>,
    private prisma: PrismaService,
  ) {
    super();
  }

  async search({
    userId,
    embedding,
    minSimilarity,
  }: ChunkQuery): Promise<SearchResult[]> {
    const response = await this.chunks.search('*', {
      // odata`` quotes the value, so an ID can never change the filter's meaning.
      filter: odata`userId eq ${userId}`,
      select: ['documentId', 'chunkIndex', 'content'],
      top: SEARCH_LIMIT,
      vectorSearchOptions: {
        // The owner filter runs before the nearest chunks are picked, not on the ones picked.
        filterMode: 'preFilter',
        queries: [
          {
            kind: 'vector',
            vector: embedding,
            fields: ['embedding'],
            kNearestNeighborsCount: SEARCH_LIMIT,
          },
        ],
      },
    });

    const matches: Omit<SearchResult, 'document'>[] = [];
    const ids: string[] = [];
    for await (const { document, score } of response.results) {
      const similarity = cosineFromScore(score);
      if (similarity <= minSimilarity) continue;
      ids.push(document.documentId);
      matches.push({
        chunk: document.chunkIndex,
        content: document.content,
        similarity,
      });
    }
    if (matches.length === 0) return [];

    // PostgreSQL decides which documents exist. This gives the file names, checks the owner a
    // second time, and drops chunks of documents that are deleted, failed or not READY yet.
    const docs = await this.prisma.document.findMany({
      where: { id: { in: ids }, userId, status: 'READY' },
      select: { id: true, metadata: true },
    });
    const names = new Map(
      docs.map((doc) => [doc.id, originalName(doc.metadata) ?? doc.id]),
    );
    return matches.flatMap((match, i) => {
      const document = names.get(ids[i]);
      return document === undefined ? [] : [{ document, ...match }];
    });
  }
}
