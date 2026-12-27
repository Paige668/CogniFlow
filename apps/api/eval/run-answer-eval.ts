/**
 * Answer eval: does the chat answer correctly, and does it admit when the documents have no answer?
 *
 * Usage, from apps/api with Docker running and OPENAI_API_KEY in apps/api/.env:
 *   npm run eval:answers -- <label>
 *
 * Asks every question in eval/questions.json through the real chat code (AgentService.chat, with
 * pgvector), once with the similarity cut-off MIN_SIMILARITY and once without a cut-off. The model
 * writes its own search queries here. Saves the queries, the passages found and the answers to
 * eval/results/<label>.json. It does not grade them: that is done by reading,
 * and the verdict added to each result as `correct` (for a question the documents do not answer:
 * the answer says so).
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { EmbeddingService } from '../src/embedding.service';
import { FeatureFlagsService } from '../src/feature-flags.service';
import {
  AgentService,
  CHAT_MODEL,
  MIN_SIMILARITY,
} from '../src/documents/agent.service';
import type { SearchResult } from '../src/documents/chunk-search';
import { DocumentsProcessor } from '../src/documents/documents.processor';
import { PgvectorChunkSearch } from '../src/documents/pgvector-chunk-search';
import { connectToSeparateDatabase } from '../test/separate-database';
import { ingestWithWorker, type Question } from './run-retrieval-eval';

const EVAL_USER = 'eval-user';
const NO_CUTOFF = -2;
const PARALLEL = 6;
const TRIES = 6; // a low OpenAI rate limit answers some requests with "slow down"

/** The real agent, with another cut-off for the searches the model makes. */
class AgentWithCutoff extends AgentService {
  constructor(
    search: PgvectorChunkSearch,
    embeddings: EmbeddingService,
    private cutoff: number,
  ) {
    super(search, embeddings, new FeatureFlagsService());
  }

  searchKnowledgeBase(userId: string, query: string) {
    return super.searchKnowledgeBase(userId, query, this.cutoff);
  }
}

async function ask(agent: AgentService, question: string) {
  const queries: string[] = [];
  const found: { document: string; chunk: number; similarity: number }[] = [];
  let answer = '';
  const stream = agent.chat([{ role: 'user', content: question }], EVAL_USER);
  for await (const part of stream.fullStream) {
    if (part.type === 'error' || part.type === 'tool-error') throw part.error;
    if (part.type === 'text-delta') answer += part.text;
    if (part.type === 'tool-call') {
      queries.push((part.input as { query: string }).query);
    }
    if (part.type === 'tool-result') {
      for (const r of part.output as SearchResult[]) {
        found.push({
          document: r.document,
          chunk: r.chunk,
          similarity: r.similarity,
        });
      }
    }
  }
  return { queries, found, answer };
}

async function askWithRetries(agent: AgentService, question: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await ask(agent, question);
    } catch (error) {
      if (attempt === TRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
    }
  }
}

async function main() {
  const label = process.argv[2];
  if (!label) throw new Error('Usage: npm run eval:answers -- <label>');

  Logger.overrideLogger(['error', 'warn']);
  const prisma = await connectToSeparateDatabase('cogniflow_eval');
  const embeddings = new EmbeddingService();
  const search = new PgvectorChunkSearch(prisma);
  const processor = new DocumentsProcessor(prisma, embeddings);
  const questions = JSON.parse(
    readFileSync(join(__dirname, 'questions.json'), 'utf-8'),
  ) as Question[];

  try {
    await prisma.document.deleteMany({ where: { userId: EVAL_USER } });
    const docs = join(__dirname, 'docs');
    for (const file of readdirSync(docs).filter((f) => f.endsWith('.md'))) {
      const { id } = await prisma.document.create({
        data: {
          userId: EVAL_USER,
          content: readFileSync(join(docs, file), 'utf-8'),
          metadata: { originalName: file },
        },
      });
      await ingestWithWorker(processor, id);
      const { status } = await prisma.document.findUniqueOrThrow({
        where: { id },
      });
      if (status !== 'READY') throw new Error(`${file}: ${status}`);
    }

    const tasks = [MIN_SIMILARITY, NO_CUTOFF].flatMap((cutoff) => {
      const agent = new AgentWithCutoff(search, embeddings, cutoff);
      return questions.map((q) => ({ cutoff, q, agent }));
    });
    const results: object[] = [];
    let next = 0;
    const worker = async () => {
      while (next < tasks.length) {
        const i = next++;
        const { cutoff, q, agent } = tasks[i];
        results[i] = {
          id: q.id,
          cutoff: cutoff === NO_CUTOFF ? null : cutoff,
          question: q.question,
          evidence: q.evidence,
          ...(await askWithRetries(agent, q.question)),
        };
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));

    const out = join(__dirname, 'results', `${label}.json`);
    const run = {
      label,
      createdAt: new Date().toISOString(),
      chatModel: CHAT_MODEL,
      results,
    };
    writeFileSync(out, JSON.stringify(run, null, 2) + '\n');
    console.log(`Saved ${results.length} answers to ${out}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
