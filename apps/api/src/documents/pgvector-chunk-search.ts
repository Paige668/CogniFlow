import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import {
  ChunkSearch,
  SEARCH_LIMIT,
  type ChunkQuery,
  type SearchResult,
} from './chunk-search';

// One row of the similarity search below.
interface SearchRow {
  documentId: string;
  chunkIndex: number;
  content: string;
  metadata: Prisma.JsonValue;
  similarity: number;
}

/** Searches the document_chunks table in PostgreSQL with pgvector. */
@Injectable()
export class PgvectorChunkSearch extends ChunkSearch {
  constructor(private prisma: PrismaService) {
    super();
  }

  async search({
    userId,
    embedding,
    minSimilarity,
  }: ChunkQuery): Promise<SearchResult[]> {
    const vectorString = `[${embedding.join(',')}]`;
    // The owner filter sits in the same WHERE as the similarity cut-off, so it applies before
    // ORDER BY and LIMIT: the top 3 are chosen among the caller's chunks only. Filtering after
    // LIMIT would rank everyone's chunks and could return none of the caller's. The join only
    // fetches the file name: a chunk's userId always equals its document's (see schema.prisma).
    const rows = await this.prisma.$queryRawUnsafe<SearchRow[]>(
      `
      SELECT c."documentId", c."chunkIndex", c.content, d.metadata,
             1 - (c.embedding <=> $1::vector) AS similarity
      FROM document_chunks c
      JOIN documents d ON d.id = c."documentId"
      WHERE c."userId" = $2
        AND 1 - (c.embedding <=> $1::vector) > $3
      ORDER BY similarity DESC
      LIMIT ${SEARCH_LIMIT}
    `,
      vectorString,
      userId,
      minSimilarity,
    );

    return rows.map((row) => ({
      document: originalName(row.metadata) ?? row.documentId,
      chunk: row.chunkIndex,
      content: row.content,
      similarity: row.similarity,
    }));
  }
}

function originalName(metadata: Prisma.JsonValue): string | undefined {
  if (typeof metadata !== 'object' || metadata === null) return undefined;
  if (Array.isArray(metadata)) return undefined;
  const name = metadata.originalName;
  return typeof name === 'string' ? name : undefined;
}
