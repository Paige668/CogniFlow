import { RestError, type BlobServiceClient } from '@azure/storage-blob';
import type { SearchClient } from '@azure/search-documents';
import {
  AzureDocuments,
  createAzureDocuments,
  type IndexedChunk,
} from './azure-documents';

const result = {
  userId: 'user_a',
  documentId: 'doc-1',
  status: 'READY',
  error: null,
  text: 'hello',
  chunkCount: 2,
};

describe('AzureDocuments', () => {
  let files: Map<string, string>;
  let client: { search: jest.Mock; deleteDocuments: jest.Mock };
  let azure: AzureDocuments;

  beforeEach(() => {
    files = new Map([
      ['documents/user_a/doc-1/source', 'pdf'],
      ['results/user_a/doc-1.json', JSON.stringify(result)],
      ['documents/user_b/doc-2/source', 'pdf'],
    ]);
    const blobs = {
      getContainerClient: (container: string) => ({
        getBlockBlobClient: (name: string) => {
          const path = `${container}/${name}`;
          return {
            uploadData: (data: Buffer) => {
              files.set(path, data.toString());
              return Promise.resolve();
            },
            downloadToBuffer: () => {
              const file = files.get(path);
              return file === undefined
                ? Promise.reject(new RestError('no', { statusCode: 404 }))
                : Promise.resolve(Buffer.from(file));
            },
            deleteIfExists: () => Promise.resolve(files.delete(path)),
          };
        },
      }),
    };
    client = {
      search: jest.fn().mockResolvedValue({ results: [] }),
      deleteDocuments: jest.fn(),
    };
    azure = new AzureDocuments(
      blobs as unknown as BlobServiceClient,
      client as unknown as SearchClient<IndexedChunk>,
    );
  });

  it('stores a file where the function looks for it', async () => {
    await azure.upload('user_a', 'doc-9', Buffer.from('new'));
    expect(files.get('documents/user_a/doc-9/source')).toBe('new');
  });

  it('reads the result file, or null while there is none', async () => {
    await expect(azure.readResult('user_a', 'doc-1')).resolves.toEqual(result);
    await expect(azure.readResult('user_a', 'doc-9')).resolves.toBeNull();
  });

  it('removes chunks the index does not show yet, chunks it does show, and both files', async () => {
    client.search.mockResolvedValue({
      results: [
        { document: { id: 'doc-1-1' } },
        { document: { id: 'doc-1-7' } },
      ],
    });
    await azure.remove('user_a', 'doc-1');

    expect(client.deleteDocuments).toHaveBeenCalledWith(
      'id',
      ['doc-1-0', 'doc-1-1', 'doc-1-7'],
      { throwOnAnyFailure: true },
    );
    expect([...files.keys()]).toEqual(['documents/user_b/doc-2/source']);
  });

  it('keeps the files when the index fails, so the delete can be repeated', async () => {
    client.deleteDocuments.mockRejectedValue(new Error('index down'));
    await expect(azure.remove('user_a', 'doc-1')).rejects.toThrow('index down');
    expect(files.has('results/user_a/doc-1.json')).toBe(true);
  });
});

describe('createAzureDocuments', () => {
  const create = (settings: Record<string, string>) =>
    createAzureDocuments((name) => settings[name]);

  it('uses pgvector unless Azure is asked for', () => {
    expect(create({})).toBeNull();
    expect(create({ SEARCH_BACKEND: 'pgvector' })).toBeNull();
  });

  it('refuses an unknown backend and a missing setting at startup', () => {
    expect(() => create({ SEARCH_BACKEND: 'azrue' })).toThrow('azrue');
    expect(() => create({ SEARCH_BACKEND: 'azure' })).toThrow(
      'AZURE_STORAGE_CONNECTION_STRING',
    );
  });
});
