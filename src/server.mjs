// Outings MCP server: Streamable HTTP, stateless, read-only.
//
// Every POST /mcp gets a fresh MCP server and a fresh read-only database handle, so there is no
// session state to leak between clients and each call sees the latest sync. Requests must come
// from an allowed network and carry the bearer token; both are checked before the MCP layer runs.

import { createServer } from 'node:http';
import { timingSafeEqual, createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { callTool, toolDefinitions } from './tools.mjs';
import { parseCidrs, ipAllowed } from './net.mjs';
import { isDay } from './time.mjs';

const env = process.env;
const PORT = Number(env.PORT || 4520);
const BIND = env.BIND || '0.0.0.0';
const DB_FILE = env.OUTINGS_DB || '/data/outings.db';
const TIME_ZONE = env.TZ_EVENTS || 'America/New_York';
const TOKEN = env.OUTINGS_MCP_TOKEN || '';
// Loopback only unless ALLOW_CIDRS names the networks to trust (the deploy sets its LAN there).
const ALLOWED = parseCidrs(env.ALLOW_CIDRS || '127.0.0.1/32');
const MAX_BODY = 64 * 1024;
// Eval only: OUTINGS_TODAY=YYYY-MM-DD pins the server's "today" (noon New York) so a replayed eval
// sees the same date as its system prompt. Never set in production.
const PINNED = env.OUTINGS_TODAY || '';
if (PINNED && !isDay(PINNED)) {
  console.error('[outings-mcp] OUTINGS_TODAY must be YYYY-MM-DD. Refusing to start.');
  process.exit(1);
}
const now = () => (PINNED ? new Date(`${PINNED}T17:00:00Z`) : new Date());

if (TOKEN.length < 32) {
  console.error('[outings-mcp] OUTINGS_MCP_TOKEN must be set (32+ characters). Refusing to start.');
  process.exit(1);
}
const digest = (s) => createHash('sha256').update(s).digest();
const TOKEN_DIGEST = digest(TOKEN);

function authorized(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
  // Comparing fixed-length digests keeps the check constant time whatever the input length.
  return Boolean(m) && timingSafeEqual(digest(m[1]), TOKEN_DIGEST);
}

function openDb() {
  const db = new Database(DB_FILE, { readonly: true, fileMustExist: true });
  db.pragma('query_only = ON');
  return db;
}

function mcpServer(db, client) {
  const server = new Server(
    { name: 'outings', version: '0.1.0' },
    {
      capabilities: { tools: {} },
      instructions: 'Read-only access to Hudson Valley kids events from Outings. Dates are local (America/New_York).',
    },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolDefinitions(db, TIME_ZONE, now()) }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const t0 = performance.now();
    const result = callTool(db, req.params.name, req.params.arguments, TIME_ZONE, now());
    // One line per call: tool, arguments, outcome, time. Arguments hold no secrets (dates, a town, an age).
    const ms = Math.round(performance.now() - t0);
    console.log(`[outings-mcp] ${client} ${req.params.name} ${JSON.stringify(req.params.arguments ?? {})} -> ${result.isError ? 'error' : 'ok'} ${ms}ms`);
    return result;
  });
  return server;
}

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};
const rpcError = (res, status, message, headers) =>
  send(res, status, { jsonrpc: '2.0', error: { code: -32000, message }, id: null }, headers);

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('body is not JSON'), { status: 400 });
  }
}

const http = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  const ip = req.socket.remoteAddress || '';
  if (!ipAllowed(ip, ALLOWED)) {
    console.warn(`[outings-mcp] refused ${ip} ${req.method} ${path}`);
    return rpcError(res, 403, 'forbidden');
  }

  if (path === '/healthz' && req.method === 'GET') return send(res, 200, { ok: true });
  if (path !== '/mcp') return rpcError(res, 404, 'not found');
  if (!authorized(req)) return rpcError(res, 401, 'unauthorized', { 'www-authenticate': 'Bearer' });
  // Stateless server: no SSE stream to resume and no session to delete.
  if (req.method !== 'POST') return rpcError(res, 405, 'method not allowed', { allow: 'POST' });

  let db;
  try {
    const body = await readJson(req);
    db = openDb();
    const server = mcpServer(db, ip.replace(/^::ffff:/, ''));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      transport.close();
      server.close();
      db?.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (err) {
    db?.close();
    if (!res.headersSent) rpcError(res, err.status || 500, err.status ? err.message : 'internal error');
    if (!err.status) console.error('[outings-mcp] request failed:', err);
  }
});

http.listen(PORT, BIND, () => console.log(`[outings-mcp] listening on ${BIND}:${PORT}, db ${DB_FILE} (read-only)${PINNED ? `, today pinned to ${PINNED}` : ''}`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => http.close(() => process.exit(0)));
