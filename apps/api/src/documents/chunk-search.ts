// A chunk returned by a search, as the search tool hands it to the model.
export interface SearchResult {
  document: string; // the uploaded file name, or the document ID if it has none
  chunk: number; // position of the chunk in the document, from 0
  content: string; // the whole chunk text
  similarity: number; // cosine similarity to the query, whatever score the backend uses itself
}

export interface ChunkQuery {
  userId: string; // owner of the chunks to search; always taken from the verified token
  embedding: number[]; // the query's vector, from the same model as the chunks'
  minSimilarity: number; // chunks at or below this cosine similarity are left out
}

/**
 * Where chunks are searched. An abstract class rather than an interface, because Nest needs a
 * value that still exists at runtime to inject by.
 *
 * Every backend must return at most SEARCH_LIMIT chunks, best first, and must apply the owner
 * filter before it picks them: filtering afterwards could drop all of the caller's own matches.
 */
export abstract class ChunkSearch {
  abstract search(query: ChunkQuery): Promise<SearchResult[]>;
}

export const SEARCH_LIMIT = 3;
