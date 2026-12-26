import { Module } from '@nestjs/common';
import { DocumentsService } from './documents.service';
import { DocumentsController } from './documents.controller';
import { DocumentsQueueModule } from './documents-queue.module';
import { AgentService } from './agent.service';
import { ChunkSearch } from './chunk-search';
import { PgvectorChunkSearch } from './pgvector-chunk-search';

@Module({
  imports: [DocumentsQueueModule],
  controllers: [DocumentsController],
  providers: [
    DocumentsService,
    AgentService,
    { provide: ChunkSearch, useClass: PgvectorChunkSearch },
  ],
  exports: [AgentService],
})
export class DocumentsModule {}
