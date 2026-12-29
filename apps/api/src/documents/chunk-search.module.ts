import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { AzureChunkSearch } from './azure-chunk-search';
import { AzureDocuments } from './azure-documents';
import { AzureDocumentsModule } from './azure-documents.module';
import { ChunkSearch } from './chunk-search';
import { PgvectorChunkSearch } from './pgvector-chunk-search';

// The search backend chosen by SEARCH_BACKEND; the API and the MCP server both use it.
@Module({
  imports: [AzureDocumentsModule],
  providers: [
    {
      provide: ChunkSearch,
      inject: [PrismaService, AzureDocuments],
      useFactory: (prisma: PrismaService, azure: AzureDocuments | null) =>
        azure
          ? new AzureChunkSearch(azure.chunks, prisma)
          : new PgvectorChunkSearch(prisma),
    },
  ],
  exports: [ChunkSearch],
})
export class ChunkSearchModule {}
