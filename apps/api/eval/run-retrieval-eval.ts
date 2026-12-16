/**
 * Retrieval eval: how often does the search tool hand the model the passage that answers a question?
 *
 * Usage, from apps/api with Docker running and OPENAI_API_KEY in apps/api/.env:
 *   npm run eval:retrieval -- <label>
 *
 * 1. Points DATABASE_URL at a separate database, cogniflow_eval, and applies the migrations there,
 *    so the development data is never touched.
 * 2. Stores every file in eval/docs/ as a document of the user 'eval-user' and runs the real worker
 *    code (DocumentsProcessor.process) on it, without Redis.
 * 3. Asks every question in eval/questions.json through the real search code
 *    (AgentService.searchKnowledgeBase) with no similarity cut-off, and keeps the top 3.
 * 4. Prints hit rate@3 at the production cut-off, MIN_SIMILARITY, and writes every result to
 *    eval/results/<label>.json.
 *
 * Why one search without a cut-off is enough: the SQL keeps the rows above the cut-off and then
 * takes the 3 most similar. Taking the 3 most similar first and then dropping those at or below
 * the cut-off gives the same rows, so any cut-off can be applied afterwards to the saved top 3.
 */
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { PrismaService } from '../src/prisma.service';
import { EMBEDDING_MODEL, EmbeddingService } from '../src/embedding.service';
import { FeatureFlagsService } from '../src/feature-flags.service';
import { AgentService, MIN_SIMILARITY } from '../src/documents/agent.service';
import {
  DocumentsProcessor,
  type ProcessDocumentJob,
} from '../src/documents/documents.processor';

const API_DIR = join(__dirname, '..');
const DOCS_DIR = join(__dirname, 'docs');
const RESULTS_DIR = join(__dirname, 'results');
const EVAL_USER = 'eval-user';
const TOP_K = 3; // the LIMIT in the search SQL
// Cosine similarity is never below -1, so this cut-off keeps every row.
const NO_CUTOFF = -2;
// A labelled answer passage must be short, so it can fit whole in one returned piece of text.
const MAX_EVIDENCE_CHARS = 200;

export interface Question {
  id: string;
  split: 'tune' | 'test';
  doc: string | null; // null: the answer is in none of the documents
  section: string | null;
  question: string;
  evidence: string | null; // exact text of the document that answers the question
}

export interface Retrieved {
  document: string; // file name of the document the text came from
  similarity: number;
  containsEvidence: boolean; // the text given to the model contains the whole evidence
}

export interface QuestionResult extends Question {
  evidenceStart: number | null; // character offset of the evidence in its document
  top: Retrieved[];
}

export interface EvalRun {
  label: string;
  createdAt: string;
  embeddingModel: string;
  documents: { file: string; chars: number }[];
  results: QuestionResult[];
}

export interface Score {
  answerable: number;
  hitRate: number; // answerable questions whose evidence is in a returned text
  docHitRate: number; // answerable questions whose document is among the results
  unanswerable: number;
  rejectRate: number; // unanswerable questions that got no result at all
  balanced: number; // mean of hitRate and rejectRate
}

/** Scores the saved top 3 as if the search had used `cutoff` (results at or below it are dropped). */
export function score(results: QuestionResult[], cutoff: number): Score {
  const kept = (r: QuestionResult) =>
    r.top.filter((item) => item.similarity > cutoff);
  const answerable = results.filter((r) => r.evidence !== null);
  const unanswerable = results.filter((r) => r.evidence === null);
  const share = (n: number, of: number) => (of === 0 ? 0 : n / of);

  const hits = answerable.filter((r) =>
    kept(r).some((item) => item.containsEvidence),
  ).length;
  const docHits = answerable.filter((r) =>
    kept(r).some((item) => item.document === r.doc),
  ).length;
  const rejects = unanswerable.filter((r) => kept(r).length === 0).length;

  const hitRate = share(hits, answerable.length);
  const rejectRate = share(rejects, unanswerable.length);
  return {
    answerable: answerable.length,
    hitRate,
    docHitRate: share(docHits, answerable.length),
    unanswerable: unanswerable.length,
    rejectRate,
    balanced: (hitRate + rejectRate) / 2,
  };
}

export function printScores(
  results: QuestionResult[],
  cutoff: number,
  title: string,
) {
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  console.log(`\n${title}`);
  console.log(
    'split  questions  hit@3            doc hit@3        no result for unanswerable  balanced',
  );
  for (const split of ['tune', 'test', 'all'] as const) {
    const subset =
      split === 'all' ? results : results.filter((r) => r.split === split);
    const s = score(subset, cutoff);
    const hits = Math.round(s.hitRate * s.answerable);
    const docHits = Math.round(s.docHitRate * s.answerable);
    const rejects = Math.round(s.rejectRate * s.unanswerable);
    console.log(
      [
        split.padEnd(5),
        String(subset.length).padEnd(9),
        `${pct(s.hitRate)} (${hits}/${s.answerable})`.padEnd(16),
        `${pct(s.docHitRate)} (${docHits}/${s.answerable})`.padEnd(16),
        `${pct(s.rejectRate)} (${rejects}/${s.unanswerable})`.padEnd(27),
        pct(s.balanced),
      ].join('  '),
    );
  }
}

/** Checks the labels before spending anything on embeddings. */
function loadQuestions(docs: Map<string, string>): QuestionResult[] {
  const questions = JSON.parse(
    readFileSync(join(__dirname, 'questions.json'), 'utf-8'),
  ) as Question[];

  return questions.map((q) => {
    if (q.doc === null || q.evidence === null) {
      return { ...q, evidenceStart: null, top: [] };
    }
    const content = docs.get(q.doc);
    if (content === undefined) throw new Error(`${q.id}: no document ${q.doc}`);
    const start = content.indexOf(q.evidence);
    if (start === -1 || content.indexOf(q.evidence, start + 1) !== -1) {
      throw new Error(`${q.id}: evidence must occur exactly once in ${q.doc}`);
    }
    if (q.evidence.length > MAX_EVIDENCE_CHARS) {
      throw new Error(
        `${q.id}: evidence is longer than ${MAX_EVIDENCE_CHARS} characters`,
      );
    }
    return { ...q, evidenceStart: start, top: [] };
  });
}

async function main() {
  const label = process.argv[2];
  if (!label) throw new Error('Usage: npm run eval:retrieval -- <label>');

  process.loadEnvFile(join(API_DIR, '.env'));
  const url = new URL(process.env.DATABASE_URL ?? '');
  url.pathname = '/cogniflow_eval';
  process.env.DATABASE_URL = url.toString();
  execSync('npx prisma migrate deploy', { cwd: API_DIR, stdio: 'inherit' });

  Logger.overrideLogger(['error', 'warn']);
  const prisma = new PrismaService();
  const embeddings = new EmbeddingService();
  const processor = new DocumentsProcessor(prisma, embeddings);
  const agent = new AgentService(prisma, embeddings, new FeatureFlagsService());

  const files = readdirSync(DOCS_DIR).filter((f) => f.endsWith('.md'));
  const docs = new Map(
    files.map((f) => [f, readFileSync(join(DOCS_DIR, f), 'utf-8')]),
  );
  const results = loadQuestions(docs);

  try {
    // Start from an empty knowledge base, then ingest through the worker code.
    await prisma.document.deleteMany({ where: { userId: EVAL_USER } });
    for (const [file, content] of docs) {
      const doc = await prisma.document.create({
        data: { userId: EVAL_USER, content, metadata: { originalName: file } },
      });
      const job = {
        id: `eval-${file}`,
        name: 'process-document',
        data: { documentId: doc.id },
        attemptsMade: 0,
        opts: { attempts: 1 },
      } as unknown as Job<ProcessDocumentJob>;
      await processor.process(job);
      const { status, error } = await prisma.document.findUniqueOrThrow({
        where: { id: doc.id },
      });
      if (status !== 'READY') throw new Error(`${file}: ${status} ${error}`);
    }
    console.log(`Ingested ${docs.size} documents.`);

    for (const r of results) {
      const found = await agent.searchKnowledgeBase(
        EVAL_USER,
        r.question,
        NO_CUTOFF,
      );
      r.top = found.slice(0, TOP_K).map((item) => ({
        document: (item.metadata as { originalName: string }).originalName,
        similarity: item.similarity,
        containsEvidence:
          r.evidence !== null && item.content.includes(r.evidence),
      }));
    }
  } finally {
    await prisma.$disconnect();
  }

  const run: EvalRun = {
    label,
    createdAt: new Date().toISOString(),
    embeddingModel: EMBEDDING_MODEL,
    documents: [...docs].map(([file, c]) => ({ file, chars: c.length })),
    results,
  };
  mkdirSync(RESULTS_DIR, { recursive: true });
  const out = join(RESULTS_DIR, `${label}.json`);
  writeFileSync(out, JSON.stringify(run, null, 2) + '\n');

  printScores(
    results,
    MIN_SIMILARITY,
    `${label}: cut-off ${MIN_SIMILARITY}, top ${TOP_K}, ${docs.size} documents, ${results.length} questions, ${EMBEDDING_MODEL}`,
  );
  const late = results.filter((r) => (r.evidenceStart ?? 0) >= 500).length;
  console.log(
    `\n${late} of ${results.filter((r) => r.evidence).length} answers start at or after character 500 of their document.`,
  );
  console.log(`Saved ${out}`);
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
