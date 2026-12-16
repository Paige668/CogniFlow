import { Injectable, Logger } from '@nestjs/common';
import { openai } from '@ai-sdk/openai';
import {
  streamText,
  stepCountIs,
  tool,
  type ModelMessage,
  type TextStreamPart,
  type ToolSet,
} from 'ai';
import { z } from 'zod';
import { zodSchema } from '@ai-sdk/provider-utils';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { EmbeddingService } from '../embedding.service';
import { FeatureFlagsService } from '../feature-flags.service';

// Chunks at or below this cosine similarity are not returned to the model. Chosen with
// `npm run eval:threshold -- chunked-0.5` on the 15 tune questions of eval/questions.json
// (text-embedding-3-small, 800/200 chunks). It was the only best value there, set by one
// unanswerable and one answerable question, so it is a rough setting; re-tune if the
// embedding model or chunk size changes.
export const MIN_SIMILARITY = 0.47;

// One row of the similarity search in searchKnowledgeBase.
interface SearchRow {
  documentId: string;
  chunkIndex: number;
  content: string;
  metadata: Prisma.JsonValue;
  similarity: number;
}

// What the search tool returns to the model for each matching chunk.
export interface SearchResult {
  document: string; // the uploaded file name, or the document ID if it has none
  chunk: number; // position of the chunk in the document, from 0
  content: string; // the whole chunk text
  similarity: number;
}

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);

  constructor(
    private prisma: PrismaService,
    private embeddings: EmbeddingService,
    private featureFlags: FeatureFlagsService,
  ) {}

  /**
   * Embeds the query and returns the caller's best-matching chunks, as the search tool
   * hands them to the model. Public so the retrieval eval (eval/) measures this exact code;
   * the eval also passes its own `minSimilarity` to try other cut-offs.
   */
  async searchKnowledgeBase(
    userId: string,
    query: string,
    minSimilarity = MIN_SIMILARITY,
  ): Promise<SearchResult[]> {
    let embedding: number[];
    try {
      embedding = await this.embeddings.embed(query);
    } catch (error) {
      this.logger.error(
        `Query embedding failed: ${error instanceof Error ? error.message : error}`,
      );
      // The model reads this message as the tool result, so provider details stay in the log.
      throw new Error(
        'Knowledge base search is unavailable right now. Tell the user the documents could not be searched.',
      );
    }

    const vectorString = `[${embedding.join(',')}]`;
    // The owner filter sits in the same WHERE as the similarity cut-off, so it applies before
    // ORDER BY and LIMIT: the top 3 are chosen among the caller's chunks only. Filtering after
    // LIMIT would rank everyone's chunks and could return none of the caller's. The join only
    // fetches the file name: a chunk's userId always equals its document's (see schema.prisma).
    const results = await this.prisma.$queryRawUnsafe<SearchRow[]>(
      `
      SELECT c."documentId", c."chunkIndex", c.content, d.metadata,
             1 - (c.embedding <=> $1::vector) AS similarity
      FROM document_chunks c
      JOIN documents d ON d.id = c."documentId"
      WHERE c."userId" = $2
        AND 1 - (c.embedding <=> $1::vector) > $3
      ORDER BY similarity DESC
      LIMIT 3
    `,
      vectorString,
      userId,
      minSimilarity,
    );

    this.logger.log(`Found ${results.length} relevant chunks`);
    return results.map((row) => ({
      document: originalName(row.metadata) ?? row.documentId,
      chunk: row.chunkIndex,
      content: row.content,
      similarity: row.similarity,
    }));
  }

  // The tool is built per request around the caller's user ID; the model cannot change it,
  // because the ID is never part of the tool's input.
  private getSearchTool(userId: string) {
    const searchInputSchema = z.object({
      query: z.string().describe('The search query to find relevant documents'),
    });

    return tool({
      description:
        'Search the knowledge base. Returns up to 3 passages from the uploaded documents, most relevant first, each with the name of its document.',
      inputSchema: zodSchema(searchInputSchema),
      execute: async ({ query }: { query: string }) => {
        this.logger.log(`Agent searching for: ${query}`);
        return this.searchKnowledgeBase(userId, query);
      },
    });
  }

  chat(
    messages: ModelMessage[],
    userId: string,
  ): {
    fullStream: AsyncIterable<TextStreamPart<ToolSet>>;
  } {
    const useGpt4o = this.featureFlags.get('use_gpt4o');
    const ragEnabled = this.featureFlags.get('rag_enabled');
    const model = useGpt4o ? 'gpt-4o' : 'gpt-4o-mini';

    this.logger.log(`Chat: model=${model}, rag=${ragEnabled}`);

    const tools = ragEnabled
      ? { search_knowledge_base: this.getSearchTool(userId) }
      : undefined;

    const result = streamText({
      model: openai(model),
      messages,
      system: `You are a helpful AI Knowledge Agent for CogniFlow.
You have access to a knowledge base of uploaded documents.

RULES:
1. ALWAYS search the knowledge base first if the user asks for specific information.
2. If you find relevant information, cite the document name in your answer.
3. If the answer is not in the documents, rely on your general knowledge but mention that you couldn't find it in the docs.
4. Be concise and professional.`,
      // The SDK stops after one step by default, which ends the stream right after a tool call.
      // Allowing a few steps lets the model read the search results and write the answer.
      ...(tools && { tools, stopWhen: stepCountIs(3) }),
    });

    return result;
  }
}

function originalName(metadata: Prisma.JsonValue): string | undefined {
  if (typeof metadata !== 'object' || metadata === null) return undefined;
  if (Array.isArray(metadata)) return undefined;
  const name = metadata.originalName;
  return typeof name === 'string' ? name : undefined;
}
