/**
 * History: this chose the cut-off 0.47, which the search no longer has. Its rule counts "no result"
 * as the only right outcome for a question without an answer, but the model can refuse by itself
 * (run-answer-eval.ts), so the rule traded right answers for empty results.
 *
 * Chooses the similarity cut-off on the tune questions only, then reports it on the test questions.
 *
 * Usage, from apps/api: npm run eval:threshold -- <label>
 * Reads eval/results/<label>.json (written by run-retrieval-eval.ts); makes no API calls.
 *
 * Rule, fixed before looking at any test result: try 0.00, 0.01, ..., 0.80 and keep the cut-off
 * with the highest balanced score on the tune questions, the mean of
 *   - hit rate@3 on the answerable questions, and
 *   - the share of unanswerable questions that get no result at all.
 * Without the second half, the lowest cut-off would always win. If several cut-offs tie, take the
 * middle one, which is furthest from both edges of the tied range.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type EvalRun, printScores, score } from './run-retrieval-eval';

const label = process.argv[2];
if (!label) throw new Error('Usage: npm run eval:threshold -- <label>');
const run = JSON.parse(
  readFileSync(join(__dirname, 'results', `${label}.json`), 'utf-8'),
) as EvalRun;
const tune = run.results.filter((r) => r.split === 'tune');

// Integer steps, so the grid values are exact (0.47, not 0.47000000000000003).
const grid = Array.from({ length: 81 }, (_, i) => i / 100);
const scored = grid.map((cutoff) => ({
  cutoff,
  balanced: score(tune, cutoff).balanced,
}));
const best = Math.max(...scored.map((s) => s.balanced));
const tied = scored.filter((s) => s.balanced === best).map((s) => s.cutoff);
const chosen = tied[Math.floor((tied.length - 1) / 2)];

console.log(
  `${label}: best balanced score on tune ${(best * 100).toFixed(1)}% at cut-off ${tied.join(', ')}`,
);
console.log(`Chosen cut-off: ${chosen}`);
printScores(run.results, chosen, `${label} at the chosen cut-off ${chosen}`);
