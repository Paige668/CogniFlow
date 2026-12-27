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
import { EmbeddingService } from '../embedding.service';
import { FeatureFlagsService } from '../feature-flags.service';
import { ChunkSearch, type SearchResult } from './chunk-search';

// Chunks at or below this cosine similarity are not returned to the model. Chosen with
// `npm run eval:threshold -- chunked-0.5` on the 15 tune questions of eval/questions.json
// (text-embedding-3-small, 800/200 chunks). It was the only best value there, set by one
// unanswerable and one answerable question, so it is a rough setting; re-tune if the
// embedding model or chunk size changes.
export const MIN_SIMILARITY = 0.47;

// The larger model is used when the flag `use_large_model` is on. After changing a model, run
// `npm run eval:answers`: whether it admits that an answer is missing depends on the model.
export const CHAT_MODEL = 'gpt-6-luna';
export const LARGE_CHAT_MODEL = 'gpt-6.1-terra';

// Model calls per question: up to 2 rounds of searching, then the answer.
const MAX_STEPS = 3;

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);

  constructor(
    private chunks: ChunkSearch,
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
    let results: SearchResult[];
    try {
      const embedding = await this.embeddings.embed(query);
      results = await this.chunks.search({ userId, embedding, minSimilarity });
    } catch (error) {
      this.logger.error(
        `Knowledge base search failed: ${error instanceof Error ? error.message : error}`,
      );
      // The model reads this message as the tool result, so provider details stay in the log.
      throw new Error(
        'Knowledge base search is unavailable right now. Tell the user the documents could not be searched.',
      );
    }

    this.logger.log(`Found ${results.length} relevant chunks`);
    return results;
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
    const ragEnabled = this.featureFlags.get('rag_enabled');
    const model = this.featureFlags.get('use_large_model')
      ? LARGE_CHAT_MODEL
      : CHAT_MODEL;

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
2. If you find relevant information, cite the document in your answer: its file name in parentheses, as plain text.
3. If the answer is not in the documents, rely on your general knowledge but mention that you couldn't find it in the docs.
4. Be concise and professional.`,
      // The SDK stops after one step by default, which ends the stream right after a tool call.
      // Allowing a few steps lets the model read the search results and write the answer.
      ...(tools && {
        tools,
        stopWhen: stepCountIs(MAX_STEPS),
        // A model that keeps rewording its search would use every step and answer nothing.
        prepareStep: ({ stepNumber }) =>
          stepNumber === MAX_STEPS - 1 ? { toolChoice: 'none' } : {},
      }),
    });

    return result;
  }
}
