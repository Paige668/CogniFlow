import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { EmbeddingService } from '../embedding.service';
import { FeatureFlagsService } from '../feature-flags.service';
import { PrismaService } from '../prisma.service';
import { AzureChunkSearch } from './azure-chunk-search';
import { AzureDocuments } from './azure-documents';
import { ChunkSearch } from './chunk-search';
import { DocumentsModule } from './documents.module';
import { DocumentsProcessor } from './documents.processor';
import { DocumentsService } from './documents.service';
import { PgvectorChunkSearch } from './pgvector-chunk-search';

// Builds the real modules: upload, worker and search must all use the same backend.
async function build(settings: Record<string, string>) {
  @Global()
  @Module({
    providers: [
      {
        provide: ConfigService,
        useValue: { get: (name: string) => settings[name] },
      },
      { provide: PrismaService, useValue: {} },
      { provide: EmbeddingService, useValue: {} },
      { provide: FeatureFlagsService, useValue: {} },
    ],
    exports: [
      ConfigService,
      PrismaService,
      EmbeddingService,
      FeatureFlagsService,
    ],
  })
  class Globals {}

  const moduleRef = await Test.createTestingModule({
    imports: [Globals, DocumentsModule],
  })
    .overrideProvider(getQueueToken('documents'))
    .useValue({})
    .compile();
  const get = <T>(token: unknown) =>
    moduleRef.get<T>(token as string, { strict: false });
  return {
    search: get<ChunkSearch>(ChunkSearch),
    service: get<DocumentsService>(DocumentsService)['azure'],
    processor: get<DocumentsProcessor>(DocumentsProcessor)['azure'],
  };
}

describe('SEARCH_BACKEND', () => {
  it('connects upload, worker and search to Azure', async () => {
    const { search, service, processor } = await build({
      SEARCH_BACKEND: 'azure',
      AZURE_STORAGE_CONNECTION_STRING:
        'DefaultEndpointsProtocol=https;AccountName=test;AccountKey=a2V5;EndpointSuffix=core.windows.net',
      AZURE_SEARCH_ENDPOINT: 'https://test.search.windows.net',
      AZURE_SEARCH_INDEX: 'chunks',
      AZURE_SEARCH_API_KEY: 'key',
    });
    expect(search).toBeInstanceOf(AzureChunkSearch);
    expect(service).toBeInstanceOf(AzureDocuments);
    expect(processor).toBe(service);
  });

  it('leaves Azure out by default', async () => {
    const { search, service, processor } = await build({});
    expect(search).toBeInstanceOf(PgvectorChunkSearch);
    expect(service).toBeNull();
    expect(processor).toBeNull();
  });
});
