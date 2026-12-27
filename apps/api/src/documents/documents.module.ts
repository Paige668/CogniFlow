import { Module } from '@nestjs/common';
import { DocumentsService } from './documents.service';
import { DocumentsController } from './documents.controller';
import { DocumentsQueueModule } from './documents-queue.module';
import { AgentService } from './agent.service';
import { PrismaService } from '../prisma.service';
import { AzureChunkSearch } from './azure-chunk-search';
import { AzureDocuments } from './azure-documents';
import { AzureDocumentsModule } from './azure-documents.module';
import { ChunkSearch } from './chunk-search';
import { PgvectorChunkSearch } from './pgvector-chunk-search';

@Module({
  imports: [DocumentsQueueModule, AzureDocumentsModule],
  controllers: [DocumentsController],
  providers: [
    DocumentsService,
    AgentService,
    {
      provide: ChunkSearch,
      inject: [PrismaService, AzureDocuments],
      useFactory: (prisma: PrismaService, azure: AzureDocuments | null) =>
        azure
          ? new AzureChunkSearch(azure.chunks, prisma)
          : new PgvectorChunkSearch(prisma),
    },
  ],
  exports: [AgentService],
})
export class DocumentsModule {}
