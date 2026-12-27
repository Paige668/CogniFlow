import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AzureDocuments, createAzureDocuments } from './azure-documents';

// Provides null when SEARCH_BACKEND is pgvector, so nothing in Azure is needed or called.
@Module({
  providers: [
    {
      provide: AzureDocuments,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        createAzureDocuments((name) => config.get<string>(name)),
    },
  ],
  exports: [AzureDocuments],
})
export class AzureDocumentsModule {}
