import { BlobServiceClient, RestError } from '@azure/storage-blob';
import {
  AzureKeyCredential,
  SearchClient,
  odata,
} from '@azure/search-documents';
import { z } from 'zod';

/** A chunk as apps/doc-functions writes it to the search index. */
export interface IndexedChunk {
  id: string;
  userId: string;
  documentId: string;
  chunkIndex: number;
  content: string;
  embedding: number[];
}

// The result file apps/doc-functions writes when it is done with a document (IngestResult there).
const ingestResultSchema = z.object({
  userId: z.string(),
  documentId: z.string(),
  status: z.enum(['READY', 'FAILED']),
  error: z.string().nullable(),
  text: z.string().nullable(),
  chunkCount: z.number().int().nonnegative(),
});
export type IngestResult = z.infer<typeof ingestResultSchema>;

const DELETE_BATCH = 1000; // the most documents one index request may hold

/**
 * The files and chunks of uploaded documents in Azure. A file stored here is picked up by the
 * Azure Function in apps/doc-functions, which indexes it and leaves a result file.
 */
export class AzureDocuments {
  constructor(
    private blobs: BlobServiceClient,
    readonly chunks: SearchClient<IndexedChunk>,
  ) {}

  /** Stores the file; this starts the ingestion. */
  async upload(userId: string, documentId: string, data: Buffer) {
    await this.source(userId, documentId).uploadData(data);
  }

  /** The outcome of the ingestion, or null while there is none yet. */
  async readResult(
    userId: string,
    documentId: string,
  ): Promise<IngestResult | null> {
    let file: Buffer;
    try {
      file = await this.result(userId, documentId).downloadToBuffer();
    } catch (error) {
      if (error instanceof RestError && error.statusCode === 404) return null;
      throw error;
    }
    return ingestResultSchema.parse(JSON.parse(file.toString('utf-8')));
  }

  /** Deletes the document's chunks and files. Safe to repeat, and fine if there are none. */
  async remove(userId: string, documentId: string) {
    // The index shows new chunks only after a moment, so a search alone could miss some. Their
    // keys also follow from the number of chunks in the result file.
    const result = await this.readResult(userId, documentId);
    const ids = new Set(
      Array.from(
        { length: result?.chunkCount ?? 0 },
        (_, i) => `${documentId}-${i}`,
      ),
    );
    const found = await this.chunks.search('*', {
      filter: odata`userId eq ${userId} and documentId eq ${documentId}`,
      select: ['id'],
    });
    for await (const { document } of found.results) ids.add(document.id);

    const keys = [...ids];
    for (let i = 0; i < keys.length; i += DELETE_BATCH) {
      await this.chunks.deleteDocuments('id', keys.slice(i, i + DELETE_BATCH), {
        throwOnAnyFailure: true,
      });
    }
    // The files go last: if the index fails, the result file is still there for the next try.
    await this.source(userId, documentId).deleteIfExists();
    await this.result(userId, documentId).deleteIfExists();
  }

  private source(userId: string, documentId: string) {
    return this.blobs
      .getContainerClient('documents')
      .getBlockBlobClient(`${userId}/${documentId}/source`);
  }

  private result(userId: string, documentId: string) {
    return this.blobs
      .getContainerClient('results')
      .getBlockBlobClient(`${userId}/${documentId}.json`);
  }
}

/**
 * Reads SEARCH_BACKEND: `pgvector` (default) or `azure`. Returns null for pgvector. A wrong value
 * or a missing Azure setting stops the API at startup instead of failing on the first upload.
 */
export function createAzureDocuments(
  get: (name: string) => string | undefined,
): AzureDocuments | null {
  const backend = get('SEARCH_BACKEND') || 'pgvector';
  if (backend === 'pgvector') return null;
  if (backend !== 'azure') {
    throw new Error(
      `SEARCH_BACKEND must be "pgvector" or "azure", not "${backend}"`,
    );
  }

  const need = (name: string) => {
    const value = get(name);
    if (!value) throw new Error(`SEARCH_BACKEND=azure needs ${name}`);
    return value;
  };
  return new AzureDocuments(
    BlobServiceClient.fromConnectionString(
      need('AZURE_STORAGE_CONNECTION_STRING'),
    ),
    new SearchClient<IndexedChunk>(
      need('AZURE_SEARCH_ENDPOINT'),
      need('AZURE_SEARCH_INDEX'),
      new AzureKeyCredential(need('AZURE_SEARCH_API_KEY')),
    ),
  );
}
