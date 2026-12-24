// Prints the eval summaries in eval/results/*.json as Markdown tables for the README, one section
// per task set (tasks.json, holdout.json).
import { readdirSync, readFileSync } from 'node:fs';

const dir = new URL('./results/', import.meta.url);
const all = readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(new URL(f, dir), 'utf8')));
if (!all.length) { console.log('No results yet: run npm run eval first.'); process.exit(0); }

const label = (r) => r.label || r.model;
const frac = (n, total) => `${n}/${total} (${Math.round((1000 * n) / total) / 10}%)`;
const unasked = (f) => (f.reason || '').startsWith('added unasked filter');
const patterns = {
  'Asked-for arguments right, but an unasked filter added': (f) => unasked(f),
  'Invented a town': (f) => unasked(f) && f.reason.includes('town'),
  'Sent kid_age_months 0 as a placeholder': (f) => f.args?.kid_age_months === 0,
  'Put a January or February date in the past year': (f) => /^2026-0[12]-/.test(f.args?.start ?? ''),
  'Other wrong dates': (f) => !unasked(f) && /^(start|end):/.test(f.reason || '') && !/^2026-0[12]-/.test(f.args?.start ?? ''),
  'Wrong tool, no call or leaked call text': (f) => ['WRONG_TOOL', 'NO_CALL', 'LEAKED', 'ERROR'].includes(f.outcome),
};

const sets = [...new Set(all.map((r) => r.taskSet || 'tasks'))];
for (const set of sets) {
  const runs = all.filter((r) => (r.taskSet || 'tasks') === set);
  const cols = (fn) => `| ${runs.map(fn).join(' | ')} |`;
  const rule = `|---|${runs.map(() => '---').join('|')}|`;
  console.log(`\n## ${set}.json\n`);
  console.log('| Model | Correct call | After one retry | Call executes | Wrong tool | Bad args | Leaked | No call | Tools, tokens | Median time |');
  console.log('|---|---|---|---|---|---|---|---|---|---|');
  for (const r of runs) {
    const o = r.outcomes;
    const retry = r.passAfterRetry === undefined ? 'not measured' : frac(r.passAfterRetry, r.total);
    console.log(`| ${label(r)} | ${frac(o.PASS, r.total)} | ${retry} | ${r.validCallRate}% | ${o.WRONG_TOOL} | ${o.BAD_ARGS} | ${o.LEAKED} | ${o.NO_CALL + o.ERROR} | ${r.toolTokens} | ${(r.medianMs / 1000).toFixed(1)} s |`);
  }
  // Why first calls failed. One call can show more than one pattern.
  console.log(`\n| Failure pattern ${cols(label)}\n${rule}`);
  for (const [name, test] of Object.entries(patterns)) console.log(`| ${name} ${cols((r) => r.failures.filter(test).length)}`);
  console.log(`\n| Lenient score (asked-for arguments right, extra filters allowed) ${cols((r) => frac(r.outcomes.PASS + r.failures.filter(unasked).length, r.total))}\n${rule}`);
  console.log(`\n| Task (first call) ${cols(label)}\n${rule}`);
  for (const task of Object.keys(runs[0].perTask)) console.log(`| ${task} ${cols((r) => r.perTask[task] ?? '')}`);
}
