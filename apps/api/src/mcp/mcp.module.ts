import { join } from 'node:path';
import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AgentService } from '../documents/agent.service';
import { ChunkSearchModule } from '../documents/chunk-search.module';
import { EmbeddingService } from '../embedding.service';
import { FeatureFlagsService } from '../feature-flags.service';
import { PrismaService } from '../prisma.service';

/**
 * Only what reading needs. AppModule would also start the upload worker, so every MCP client
 * would run one more worker on the API's queue.
 */
@Global()
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // MCP clients start the server from a folder of their own, so the path is not relative.
      envFilePath: join(__dirname, '../../.env'),
    }),
    ChunkSearchModule,
  ],
  providers: [
    PrismaService,
    EmbeddingService,
    FeatureFlagsService,
    AgentService,
  ],
  exports: [PrismaService],
})
export class McpModule {}
