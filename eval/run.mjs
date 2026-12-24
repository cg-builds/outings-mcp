// Tool-call eval: can a small local model drive this server's two tools?
//
// Reads the live tool list from the MCP server, sends each task in eval/tasks.json to an Ollama
// model the way OpenCode does (OpenAI-compatible streaming), scores the first tool call with
// vendor/score.mjs, then replays that call against the server to check it executes. Writes one
// JSON line per run to eval/results/scratch/ and a summary to eval/results/<model>.json.
//
// Usage: node eval/run.mjs [--model qwen3:4b] [--runs 5] [--temperature 0.6] [--tasks tasks.json]
// --tasks picks the task file in eval/ (holdout.json is the set never used to tune the schema).
// The headline score is the first call. When the server refuses that call, the error goes back to
// the model once, as a real client would send it, and the second call is scored the same way:
// that is the "after one retry" score. A call that runs but is wrong gets no second chance.
// Thinking stays at the model's default: Ollama's OpenAI-compatible endpoint has no clean way to
// turn it off for Qwen3 (checked on Ollama 0.40), and that endpoint is what OpenCode uses.
// Env:   MCP_URL (required, e.g. http://<server>:4520/mcp), OUTINGS_MCP_TOKEN (required),
//        OLLAMA_URL (default http://127.0.0.1:11434)
// Point MCP_URL at a copy of the server started with OUTINGS_TODAY set to tasks.json "today", so
// the date in the tool description and the past-date check agree with the system prompt. Run the
// model on another machine's Ollama (OLLAMA_URL), not the one hosting the MCP server.

import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { chat } from './vendor/client.mjs';
import { score } from './vendor/score.mjs';

const here = (p) => new URL(p, import.meta.url);
const { values: flags } = parseArgs({
  options: {
    model: { type: 'string', default: 'qwen3:4b' },
    runs: { type: 'string', default: '5' },
    temperature: { type: 'string', default: '0.6' },
    tasks: { type: 'string', default: 'tasks.json' },
  },
});
const MODEL = flags.model;
const RUNS = Number(flags.runs);
const TEMPERATURE = Number(flags.temperature);
const MCP_URL = process.env.MCP_URL || '';
const TOKEN = process.env.OUTINGS_MCP_TOKEN || '';
const OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
if (!MCP_URL) throw new Error('MCP_URL is not set');
if (!TOKEN) throw new Error('OUTINGS_MCP_TOKEN is not set');

// Plain JSON-RPC over Streamable HTTP: the server is stateless and answers each POST on its own.
let rpcId = 0;
async function mcp(method, params) {
  const res = await fetch(MCP_URL, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${TOKEN}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`MCP ${method}: HTTP ${res.status} ${raw.slice(0, 200)}`);
  const json = raw.trimStart().startsWith('{') ? raw : raw.split('\n').find((l) => l.startsWith('data:')).slice(5);
  const msg = JSON.parse(json);
  if (msg.error) throw new Error(`MCP ${method}: ${msg.error.message}`);
  return msg.result;
}
const callTool = (name, args) => mcp('tools/call', { name, arguments: args });

const TASK_FILE = flags.tasks;
const SET = TASK_FILE.replace(/\.json$/, '');
const spec = JSON.parse(readFileSync(here(`./${TASK_FILE}`), 'utf8'));
const mcpTools = (await mcp('tools/list', {})).tools;
const tools = mcpTools.map((t) => ({
  type: 'function',
  function: { name: t.name, description: t.description, parameters: t.inputSchema },
}));
const toolNames = tools.map((t) => t.function.name);

const system = spec.system;
const TIMEOUT_MS = 300_000; // a 4B model thinking on a 4 GB laptop GPU can take minutes

// Histories hold a "replay" in place of the tool output, filled in from the live server here so
// the follow-up tasks see the same ids a real client would.
const histories = {};
for (const [name, msgs] of Object.entries(spec.histories || {})) {
  histories[name] = [];
  for (const m of msgs) {
    if (!m.replay) { histories[name].push(m); continue; }
    const out = await callTool(m.replay.name, m.replay.arguments);
    histories[name].push({ role: 'tool', tool_call_id: m.tool_call_id, content: out.content[0].text });
  }
}
for (const t of spec.tasks.filter((x) => x.history)) {
  const want = t.checks.find((c) => c.arg === 'id')?.equals;
  const seen = histories[t.history].some((m) => m.role === 'tool' && m.content.includes(`"id":${want}`));
  if (!seen) throw new Error(`task ${t.id}: id ${want} is not in the replayed history; the data has moved on`);
}

// Prompt tokens the tool definitions cost: the same one-line request with and without tools,
// through Ollama's native API so it can stop after one generated token.
async function promptTokens(withTools) {
  const res = await fetch(new URL('/api/chat', OLLAMA), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL, stream: false, think: false, options: { num_predict: 1, temperature: 0 },
      messages: [{ role: 'system', content: system }, { role: 'user', content: 'Hi' }],
      ...(withTools ? { tools } : {}),
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`token probe: HTTP ${res.status}`);
  return (await res.json()).prompt_eval_count;
}
const toolTokens = (await promptTokens(true)) - (await promptTokens(false));

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const tag = MODEL.replace(/[^\w.-]/g, '_') + (SET === 'tasks' ? '' : `-${SET}`);
mkdirSync(here('./results/scratch/'), { recursive: true });
const rawFile = here(`./results/scratch/${tag}-${stamp}.jsonl`);
console.log(`${MODEL}, ${TASK_FILE}, ${spec.tasks.length} tasks x ${RUNS} runs, tools cost ${toolTokens} prompt tokens`);

// Scores one response: the shared scorer, then the check for filters the user never asked for.
function judge(response, task) {
  const s = score(response, task, tools);
  // A filter the user never asked for narrows the results silently, so it fails the task.
  if (s.outcome === 'PASS') {
    const extra = (task.forbid || []).filter((k) => s.args[k] !== undefined && s.args[k] !== null && s.args[k] !== false);
    if (extra.length) Object.assign(s, { outcome: 'BAD_ARGS', reason: `added unasked filter: ${extra.join(', ')}` });
  }
  return s;
}

// Replays a response's first call against the server: { call, args, out } or null if it can't run.
async function replay(response) {
  const call = response.toolCalls[0];
  const fn = call?.function;
  if (!fn || !toolNames.includes(fn.name)) return null;
  let args;
  try { args = typeof fn.arguments === 'string' ? JSON.parse(fn.arguments || '{}') : fn.arguments; } catch { return null; }
  if (args === undefined) return null;
  return { call, args, out: await callTool(fn.name, args) };
}
const executedText = (r) => (r === null ? null : r.out.isError ? `error: ${r.out.content[0].text}` : 'ok');

const results = [];
for (let run = 1; run <= RUNS; run++) {
  for (const task of spec.tasks) {
    const messages = [{ role: 'system', content: system }, ...(task.history ? histories[task.history] : []), { role: 'user', content: task.user }];
    const response = await chat({ baseUrl: OLLAMA, model: MODEL, messages, tools, temperature: TEMPERATURE, timeoutMs: TIMEOUT_MS });
    const s = judge(response, task);

    // Replay the call against the server whatever the score: does it run, or come back as an error?
    const first = await replay(response);
    const executed = executedText(first);

    // The server refused the call: send its error back once and score the second try.
    let retry = null;
    if (first?.out.isError) {
      const id = first.call.id || 'call_1';
      const retryMessages = [
        ...messages,
        { role: 'assistant', content: response.text || '', tool_calls: [{ id, type: 'function', function: { name: first.call.function.name, arguments: JSON.stringify(first.args) } }] },
        { role: 'tool', tool_call_id: id, content: first.out.content[0].text },
      ];
      const second = await chat({ baseUrl: OLLAMA, model: MODEL, messages: retryMessages, tools, temperature: TEMPERATURE, timeoutMs: TIMEOUT_MS });
      const s2 = judge(second, task);
      retry = { outcome: s2.outcome, args: s2.args ?? null, reason: s2.reason ?? null, executed: executedText(await replay(second)), ms: second.timings.totalMs };
    }

    const row = {
      run, task: task.id, outcome: s.outcome, tool: s.tool ?? null, args: s.args ?? null,
      reason: s.reason ?? null, callCount: s.callCount, executed, retry,
      ms: response.timings.totalMs, completionTokens: response.usage?.completion_tokens ?? null,
    };
    results.push(row);
    appendFileSync(rawFile, `${JSON.stringify(row)}\n`);
    const again = retry ? ` | retry ${retry.outcome} ${retry.reason ?? ''}` : '';
    console.log(`run ${run} ${task.id.padEnd(20)} ${s.outcome.padEnd(10)} ${String(row.ms).padStart(6)} ms ${row.reason ?? ''}${again}`);
  }
}

const count = (pred) => results.filter(pred).length;
const pct = (n) => Math.round((1000 * n) / results.length) / 10;
const outcomes = Object.fromEntries(['PASS', 'WRONG_TOOL', 'BAD_ARGS', 'LEAKED', 'NO_CALL', 'ERROR'].map((o) => [o, count((r) => r.outcome === o)]));
const passAfterRetry = (r) => r.outcome === 'PASS' || r.retry?.outcome === 'PASS';
const perTask = Object.fromEntries(spec.tasks.map((t) => [t.id, `${count((r) => r.task === t.id && r.outcome === 'PASS')}/${RUNS}`]));
const perTaskAfterRetry = Object.fromEntries(spec.tasks.map((t) => [t.id, `${count((r) => r.task === t.id && passAfterRetry(r))}/${RUNS}`]));
const msSorted = results.map((r) => r.ms).sort((a, b) => a - b);
const summary = {
  model: MODEL, taskSet: SET, temperature: TEMPERATURE, runs: RUNS, tasks: spec.tasks.length,
  today: spec.today, ranAt: new Date().toISOString(), toolTokens,
  total: results.length, passRate: pct(outcomes.PASS),
  validCallRate: pct(count((r) => r.executed === 'ok')),
  outcomes, perTask,
  retried: count((r) => r.retry), passAfterRetry: count(passAfterRetry), passAfterRetryRate: pct(count(passAfterRetry)), perTaskAfterRetry,
  medianMs: msSorted[Math.floor(msSorted.length / 2)],
  failures: results.filter((r) => r.outcome !== 'PASS').map(({ run, task, outcome, args, reason, executed, retry }) => ({ run, task, outcome, args, reason, executed, retry })),
};
writeFileSync(here(`./results/${tag}.json`), `${JSON.stringify(summary, null, 2)}\n`);
console.log(`\nPASS ${outcomes.PASS}/${results.length} (${summary.passRate}%), after one retry ${summary.passAfterRetry}/${results.length} (${summary.passAfterRetryRate}%), calls that executed cleanly ${summary.validCallRate}%, median ${summary.medianMs} ms`);
