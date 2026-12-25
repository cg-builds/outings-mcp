// Starts the real server on a fixture database and talks to it with the MCP SDK client.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import Database from 'better-sqlite3';
import { fixtureDb } from './fixture.mjs';

const TOKEN = 'test-token-0123456789abcdef0123456789';
const dir = mkdtempSync(join(tmpdir(), 'outings-mcp-'));
const dbFile = join(dir, 'outings.db');
const procs = [];

function start(port, extraEnv = {}) {
  const p = spawn(process.execPath, ['src/server.mjs'], {
    env: { ...process.env, PORT: String(port), BIND: '127.0.0.1', OUTINGS_DB: dbFile, OUTINGS_MCP_TOKEN: TOKEN,
      // The fixture's dates are in December 2026; pin today so past-date checks stay stable.
      OUTINGS_TODAY: '2026-12-18', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  procs.push(p);
  return new Promise((resolve, reject) => {
    p.stdout.on('data', (d) => String(d).includes('listening') && resolve(p));
    p.on('exit', (code) => reject(new Error(`server exited ${code}`)));
  });
}

before(async () => {
  fixtureDb(dbFile).close();
  await start(45201);
  await start(45202, { ALLOW_CIDRS: '192.0.2.0/24' });
});
after(() => {
  for (const p of procs) p.kill();
  rmSync(dir, { recursive: true, force: true });
});

const url = (port, path = '/mcp') => `http://127.0.0.1:${port}${path}`;

test('refuses without the bearer token', async () => {
  const res = await fetch(url(45201), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 401);
  const wrong = await fetch(url(45201), { method: 'POST', headers: { authorization: 'Bearer nope' }, body: '{}' });
  assert.equal(wrong.status, 401);
});

test('refuses clients outside the allowed networks, even with the token', async () => {
  const res = await fetch(url(45202), { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: '{}' });
  assert.equal(res.status, 403);
});

test('refuses to start without a token', async () => {
  const p = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, OUTINGS_MCP_TOKEN: '', PORT: '45203' } });
  const code = await new Promise((r) => p.on('exit', r));
  assert.equal(code, 1);
});

test('MCP client lists both tools and calls them', async () => {
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url(45201)), {
    requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
  }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ['outings_list_events', 'outings_get_event']);
  assert.match(tools[0].description, /today is Friday Dec 18 2026/i); // OUTINGS_TODAY pin
  const r = await client.callTool({ name: 'outings_list_events', arguments: { start: '2026-12-19', end: '2026-12-19', kid_age_months: 33 } });
  const out = JSON.parse(r.content[0].text);
  assert.equal(out.events[0].title, 'Toddler Storytime');
  const bad = await client.callTool({ name: 'outings_list_events', arguments: { start: 'tomorrow', end: '2026-12-19' } });
  assert.equal(bad.isError, true);
  await client.close();
});

test('the database handle is read-only', () => {
  // Same options the server uses; a write must fail even though the file itself is writable here.
  const db = new Database(dbFile, { readonly: true, fileMustExist: true });
  db.pragma('query_only = ON');
  assert.throws(() => db.prepare("DELETE FROM events").run(), /readonly|read-only/i);
  db.close();
});
