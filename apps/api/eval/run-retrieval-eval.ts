/**
 * Retrieval eval: how often does the search tool hand the model the passage that answers a question?
 *
 * Usage, from apps/api with Docker running and OPENAI_API_KEY in apps/api/.env:
 *   npm run eval:retrieval -- <label>              pgvector, Markdown files
 *   npm run eval:retrieval -- <label> azure        Azure AI Search, Markdown files
 *   npm run eval:retrieval -- <label> azure pdf    Azure AI Search, the same documents as PDFs
 * The azure runs also need the AZURE_* settings and the deployed function (apps/doc-functions).
 *
 * 1. Connects to a separate database, cogniflow_eval, and applies the migrations there,
 *    so the development data is never touched.
 * 2. Stores every file in eval/docs/ (or eval/docs-pdf/) as a document of the user 'eval-user'.
 *    pgvector: runs the real worker code (DocumentsProcessor.process) on it, without Redis.
 *    azure: uploads it to Blob Storage and waits for the function; removes it again at the end.
 * 3. Asks every question in eval/questions.json and keeps the top 3.
 *    pgvector and azure vector search use the real search code (AgentService.searchKnowledgeBase).
 *    An azure run also tries hybrid search (keywords and vector), which only the eval has.
 * 4. Prints hit rate@3 and writes every result to eval/results/<label>.json, or for azure to
 *    <label>-vector.json and <label>-hybrid.json.
 *
 * The search has no similarity cut-off, but scores with one can still be computed: a search with a
 * cut-off keeps the chunks above it and then takes the 3 most similar. Taking the 3 most similar first and then dropping those at or
 * below the cut-off gives the same chunks, so any cut-off can be applied afterwards.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { odata } from '@azure/search-documents';
import type { Job } from 'bullmq';
import { EMBEDDING_MODEL, EmbeddingService } from '../src/embedding.service';
import { FeatureFlagsService } from '../src/feature-flags.service';
import { AgentService } from '../src/documents/agent.service';
import { AzureChunkSearch } from '../src/documents/azure-chunk-search';
import {
  createAzureDocuments,
  type AzureDocuments,
} from '../src/documents/azure-documents';
import { SEARCH_LIMIT } from '../src/documents/chunk-search';
import { PgvectorChunkSearch } from '../src/documents/pgvector-chunk-search';
import {
  DocumentsProcessor,
  type ProcessDocumentJob,
} from '../src/documents/documents.processor';
import type { PrismaService } from '../src/prisma.service';
import { connectToSeparateDatabase } from '../test/separate-database';

const DOCS_DIR = join(__dirname, 'docs');
const PDF_DIR = join(__dirname, 'docs-pdf');
const RESULTS_DIR = join(__dirname, 'results');
const EVAL_USER = 'eval-user';
const TOP_K = SEARCH_LIMIT;
// Cosine similarity is never below -1, so this cut-off keeps every row.
const NO_CUTOFF = -2;
// The cut-off the search had until 2026-12-27. The evals still report it, for comparison.
export const OLD_CUTOFF = 0.47;
// A labelled answer passage must be short, so it can fit whole in one returned piece of text.
const MAX_EVIDENCE_CHARS = 200;
// Candidates each half of a hybrid search passes on to the merged ranking.
const HYBRID_CANDIDATES = 50;
const INGEST_TIMEOUT_MS = 120_000;

export interface Question {
  id: string;
  split: 'tune' | 'test';
  doc: string | null; // null: the answer is in none of the documents
  section: string | null;
  question: string;
  evidence: string | null; // text of the document that answers the question (spaces = line breaks)
}

export interface Retrieved {
  document: string; // file name of the document the text came from
  similarity: number | null; // null for hybrid search, whose score is a rank and not a similarity
  containsEvidence: boolean; // the text given to the model contains the whole evidence
}

export interface QuestionResult extends Question {
  evidenceStart: number | null; // character offset of the evidence in its document
  top: Retrieved[];
}

export type SearchKind = 'pgvector' | 'azure-vector' | 'azure-hybrid';

export interface EvalRun {
  label: string;
  createdAt: string;
  embeddingModel: string;
  search?: SearchKind; // missing in results from before Azure was added: pgvector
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

/**
 * Scores the saved top 3 as if the search had used `cutoff` (results at or below it are dropped).
 * Results without a similarity are always kept.
 */
export function score(results: QuestionResult[], cutoff: number): Score {
  const kept = (r: QuestionResult) =>
    r.top.filter(
      (item) => item.similarity === null || item.similarity > cutoff,
    );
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

// A PDF breaks lines where the page ends, so line breaks and spaces count as the same.
const oneLine = (text: string) => text.replace(/\s+/g, ' ');

/** Checks the labels before spending anything on embeddings. */
function loadQuestions(docs: Map<string, string>): QuestionResult[] {
  const questions = JSON.parse(
    readFileSync(join(__dirname, 'questions.json'), 'utf-8'),
  ) as Question[];

  return questions.map((q) => {
    if (q.doc === null || q.evidence === null) {
      return { ...q, evidenceStart: null, top: [] };
    }
    const text = docs.get(q.doc);
    if (text === undefined) throw new Error(`${q.id}: no document ${q.doc}`);
    const content = oneLine(text);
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

/** Runs the worker code on the document, as after an upload in pgvector mode. */
export async function ingestWithWorker(
  processor: DocumentsProcessor,
  id: string,
) {
  await processor.process({
    id: `eval-${id}`,
    name: 'process-document',
    data: { documentId: id },
    attemptsMade: 0,
    opts: { attempts: 1 },
  } as unknown as Job<ProcessDocumentJob>);
}

/** Uploads the file, waits for the function, and for the index to show all of its chunks. */
async function ingestWithAzure(
  azure: AzureDocuments,
  prisma: PrismaService,
  id: string,
  file: Buffer,
) {
  await azure.upload(EVAL_USER, id, file);
  const deadline = Date.now() + INGEST_TIMEOUT_MS;
  const pause = async (waitingFor: string) => {
    if (Date.now() > deadline) throw new Error(`${id}: no ${waitingFor}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  };

  let result = await azure.readResult(EVAL_USER, id);
  while (!result) {
    await pause('result file');
    result = await azure.readResult(EVAL_USER, id);
  }
  await prisma.document.update({
    where: { id },
    data: {
      status: result.status,
      error: result.error,
      content: result.text ?? '',
    },
  });
  const indexed = async () =>
    (
      await azure.chunks.search('*', {
        filter: odata`userId eq ${EVAL_USER} and documentId eq ${id}`,
        includeTotalCount: true,
        top: 0,
      })
    ).count ?? 0;
  while ((await indexed()) < result.chunkCount) await pause('complete index');
}

/**
 * Keyword search (BM25) and vector search in one request; Azure merges the two rankings. The
 * keyword half weighs a word by how rare it is in the whole index, other users' chunks included,
 * so results can shift a little with what else is stored there.
 */
async function hybridSearch(
  azure: AzureDocuments,
  names: Map<string, string>,
  question: string,
  embedding: number[],
) {
  // The question is plain text here: in the simple syntax, "-" or "?" could act as operators.
  const plain = question.replace(/[^\p{L}\p{N}\s]/gu, ' ');
  const response = await azure.chunks.search(plain, {
    filter: odata`userId eq ${EVAL_USER}`,
    searchFields: ['content'],
    select: ['documentId', 'content'],
    top: TOP_K,
    vectorSearchOptions: {
      filterMode: 'preFilter',
      queries: [
        {
          kind: 'vector',
          vector: embedding,
          fields: ['embedding'],
          kNearestNeighborsCount: HYBRID_CANDIDATES,
        },
      ],
    },
  });
  const found: { document: string; content: string; similarity: null }[] = [];
  for await (const { document } of response.results) {
    found.push({
      document: names.get(document.documentId) ?? document.documentId,
      content: document.content,
      similarity: null,
    });
  }
  return found;
}

function save(run: EvalRun) {
  mkdirSync(RESULTS_DIR, { recursive: true });
  const out = join(RESULTS_DIR, `${run.label}.json`);
  writeFileSync(out, JSON.stringify(run, null, 2) + '\n');

  const about = `${run.label} (${run.search}): top ${TOP_K}, ${run.documents.length} documents, ${run.results.length} questions, ${EMBEDDING_MODEL}`;
  printScores(run.results, NO_CUTOFF, `${about}, no cut-off`);
  if (run.search !== 'azure-hybrid') {
    printScores(run.results, OLD_CUTOFF, `${about}, old cut-off ${OLD_CUTOFF}`);
  }
  console.log(`Saved ${out}`);
}

async function main() {
  const [label, backend = 'pgvector', format = 'md'] = process.argv.slice(2);
  if (
    !label ||
    !['pgvector', 'azure'].includes(backend) ||
    !['md', 'pdf'].includes(format) ||
    (backend === 'pgvector' && format === 'pdf') // only the function reads PDFs
  ) {
    throw new Error(
      'Usage: npm run eval:retrieval -- <label> [pgvector | azure [md | pdf]]',
    );
  }

  Logger.overrideLogger(['error', 'warn']);
  const prisma = await connectToSeparateDatabase('cogniflow_eval');
  const embeddings = new EmbeddingService();
  const processor = new DocumentsProcessor(prisma, embeddings);
  const azure = createAzureDocuments((name) =>
    name === 'SEARCH_BACKEND' ? backend : process.env[name],
  );
  const agent = new AgentService(
    azure
      ? new AzureChunkSearch(azure.chunks, prisma)
      : new PgvectorChunkSearch(prisma),
    embeddings,
    new FeatureFlagsService(),
  );

  const files = readdirSync(DOCS_DIR).filter((f) => f.endsWith('.md'));
  const docs = new Map(
    files.map((f) => [f, readFileSync(join(DOCS_DIR, f), 'utf-8')]),
  );
  loadQuestions(docs); // stops on a wrong label before anything is uploaded or embedded
  const names = new Map<string, string>(); // document ID -> file name

  const runs = new Map<SearchKind, QuestionResult[]>();
  try {
    // Start from an empty knowledge base.
    await prisma.document.deleteMany({ where: { userId: EVAL_USER } });
    for (const file of files) {
      const { id } = await prisma.document.create({
        data: {
          userId: EVAL_USER,
          content: azure ? '' : docs.get(file)!,
          metadata: { originalName: file },
        },
      });
      names.set(id, file);
    }
    await Promise.all(
      [...names].map(async ([id, file]) => {
        if (azure) {
          const path =
            format === 'pdf'
              ? join(PDF_DIR, file.replace(/\.md$/, '.pdf'))
              : join(DOCS_DIR, file);
          await ingestWithAzure(azure, prisma, id, readFileSync(path));
        } else {
          await ingestWithWorker(processor, id);
        }
        const doc = await prisma.document.findUniqueOrThrow({ where: { id } });
        if (doc.status !== 'READY') {
          throw new Error(`${file}: ${doc.status} ${doc.error}`);
        }
        docs.set(file, doc.content); // the text as extracted
      }),
    );
    console.log(`Ingested ${docs.size} documents.`);

    const vector = loadQuestions(docs);
    runs.set(azure ? 'azure-vector' : 'pgvector', vector);
    const keep = (
      r: QuestionResult,
      found: {
        document: string;
        content: string;
        similarity: number | null;
      }[],
    ) => {
      r.top = found.slice(0, TOP_K).map((item) => ({
        document: item.document,
        similarity: item.similarity,
        containsEvidence:
          r.evidence !== null && oneLine(item.content).includes(r.evidence),
      }));
    };
    for (const r of vector) {
      keep(r, await agent.searchKnowledgeBase(EVAL_USER, r.question));
    }
    if (azure) {
      const hybrid = loadQuestions(docs);
      runs.set('azure-hybrid', hybrid);
      for (const r of hybrid) {
        const embedding = await embeddings.embed(r.question);
        keep(r, await hybridSearch(azure, names, r.question, embedding));
      }
    }
  } finally {
    if (azure) {
      const removed = await Promise.allSettled(
        [...names.keys()].map((id) => azure.remove(EVAL_USER, id)),
      );
      for (const r of removed) {
        if (r.status === 'rejected') console.error('Not removed:', r.reason);
      }
    }
    await prisma.$disconnect();
  }

  for (const [search, results] of runs) {
    save({
      label: azure ? `${label}-${search.replace('azure-', '')}` : label,
      createdAt: new Date().toISOString(),
      embeddingModel: EMBEDDING_MODEL,
      search,
      documents: [...docs].map(([file, c]) => ({ file, chars: c.length })),
      results,
    });
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
