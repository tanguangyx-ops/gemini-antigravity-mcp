import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');
const PORT = 28841;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-agy-test-'));
const WORK = path.join(TMP, 'workspace');
fs.mkdirSync(WORK, { recursive: true });
fs.writeFileSync(path.join(WORK, 'hello.txt'), 'original line 1\noriginal line 2\n', 'utf8');

const env = { ...process.env, GEMINI_AGY_HOME: TMP, GEMINI_AGY_PORT: String(PORT) };
spawnSync(process.execPath, [path.join(REPO, 'bin', 'cli.mjs'), 'install', '--skip-launchd', '--no-clipboard', '--no-plugin', '--port', String(PORT)], { env, stdio: 'pipe' });

const srv = spawn(process.execPath, [path.join(REPO, 'src', 'server.mjs')], { env, stdio: 'pipe' });

function req(method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const h = { ...headers };
    if (raw != null && !h['Content-Type']) h['Content-Type'] = 'application/json';
    if (raw != null) h['Content-Length'] = Buffer.byteLength(raw);
    const r = http.request({ hostname: '127.0.0.1', port: PORT, path: urlPath, method, headers: h, timeout: 10_000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    r.on('error', reject);
    if (raw != null) r.write(raw);
    r.end();
  });
}

async function waitReady() {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await req('GET', '/health');
      if (r.status === 200 && r.json?.ok) return r.json;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Server failed to start');
}

const secretsReady = async () => JSON.parse(fs.readFileSync(path.join(TMP, 'secrets.json'), 'utf8'));

test.before(async () => {
  await waitReady();
});

test.after(() => {
  try { srv.kill('SIGTERM'); } catch {}
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
});

test('1. RegisterDevice schema audit passes for all 37 tools (<35KB)', async () => {
  const sec = await secretsReady();
  const r = await req('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, { Authorization: `Bearer ${sec.bearerToken}` });
  assert.equal(r.status, 200);
  const tools = r.json.result.tools;
  assert.equal(tools.length, 37);
  const bytes = Buffer.byteLength(JSON.stringify(tools), 'utf8');
  assert.ok(bytes < 35_000, `Schema too large: ${bytes}`);

  const FORBIDDEN = new Set(['$schema', 'additionalProperties', 'anyOf', 'oneOf', 'allOf', 'not', 'const', 'default', 'outputSchema']);
  function audit(node, loc, isProp) {
    for (const k of Object.keys(node)) assert.ok(!FORBIDDEN.has(k), `Forbidden key ${k} at ${loc}`);
    assert.equal(typeof node.type, 'string', `Missing type at ${loc}`);
    if (node.type === 'object') {
      assert.ok(node.properties && typeof node.properties === 'object', `Missing properties at ${loc}`);
      if (isProp) assert.ok(Object.keys(node.properties).length > 0, `Empty nested object at ${loc}`);
      for (const [k, v] of Object.entries(node.properties)) audit(v, `${loc}.${k}`, true);
    }
    if (node.type === 'array') {
      assert.ok(node.items && node.items.type !== 'array', `Invalid array items at ${loc}`);
      audit(node.items, `${loc}[]`, true);
    }
  }
  for (const t of tools) audit(t.inputSchema, t.name, false);
});

test('2. /ui loopback console works locally & returns 404 on proxied public traffic', async () => {
  const okUi = await req('GET', '/ui');
  assert.equal(okUi.status, 200);
  assert.ok(okUi.text.includes('Gemini Antigravity MCP Hub'));

  const blocked = await req('GET', '/ui', null, { 'X-Forwarded-For': '203.0.113.5' });
  assert.equal(blocked.status, 404);

  const blockedApi = await req('GET', '/ui/api/state', null, { 'CF-Connecting-IP': '203.0.113.5' });
  assert.equal(blockedApi.status, 404);
});

test('3. Automatic checkpoint capture + 1-click rollback restores original content', async () => {
  const sec = await secretsReady();
  const h = { Authorization: `Bearer ${sec.bearerToken}` };
  const target = path.join(WORK, 'hello.txt');

  const editRes = await req('POST', '/mcp', {
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'edit_file', arguments: { path: target, target: 'original line 1', replacement: 'BROKEN EDIT' } },
  }, h);
  assert.equal(editRes.json.result.isError, false);
  const editPayload = JSON.parse(editRes.json.result.content[0].text);
  assert.ok(editPayload.checkpoint_id);
  assert.ok(fs.readFileSync(target, 'utf8').includes('BROKEN EDIT'));

  const rbRes = await req('POST', '/mcp', {
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'checkpoints_manage', arguments: { action: 'rollback', checkpoint_id: editPayload.checkpoint_id } },
  }, h);
  assert.equal(rbRes.json.result.isError, false);
  assert.equal(fs.readFileSync(target, 'utf8'), 'original line 1\noriginal line 2\n');
});

test('4. Write freeze (423) and /mcp/ro readonly isolation work instantly', async () => {
  const sec = await secretsReady();
  const h = { Authorization: `Bearer ${sec.bearerToken}` };

  // /mcp/ro hides write/shell tools
  const roList = await req('POST', '/mcp/ro', { jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} }, h);
  const roNames = new Set(roList.json.result.tools.map((t) => t.name));
  assert.ok(!roNames.has('write_file') && !roNames.has('exec_command'));
  assert.ok(roNames.has('read_file') && roNames.has('workspace_overview'));

  // Freeze writes via /ui API
  await req('POST', '/ui/api/freeze', { frozen: true });
  const blockedWrite = await req('POST', '/mcp', {
    jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: { name: 'write_file', arguments: { path: path.join(WORK, 'x.txt'), content: 'nope' } },
  }, h);
  assert.equal(blockedWrite.json.result.isError, true);
  assert.ok(blockedWrite.json.result.content[0].text.includes('423'));
  await req('POST', '/ui/api/freeze', { frozen: false });
});

test('5. OAuth 2.1 DCR + 2-minute 8-char pairing code (XXXX-XXXX) + PKCE S256 full flow', async () => {
  const dcr = await req('POST', '/oauth/register', { redirect_uris: ['https://gemini.google.com/callback'] });
  assert.equal(dcr.status, 201);
  const { client_id, client_secret } = dcr.json;

  const pair = await req('POST', '/ui/api/pair', {});
  assert.match(pair.json.code, /^[23456789A-Z]{4}-[23456789A-Z]{4}$/);

  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

  const getAuth = await req('GET', `/oauth/authorize?client_id=${encodeURIComponent(client_id)}&redirect_uri=${encodeURIComponent('https://gemini.google.com/callback')}&state=st1&code_challenge=${challenge}&code_challenge_method=S256`);
  assert.equal(getAuth.status, 200);
  const csrfMatch = getAuth.text.match(/name="csrf"\s+value="([^"]+)"/);
  assert.ok(csrfMatch);

  const form = new URLSearchParams({
    client_id,
    redirect_uri: 'https://gemini.google.com/callback',
    state: 'st1',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    csrf: csrfMatch[1],
    pairing_code: pair.json.code,
  }).toString();

  const postAuth = await req('POST', '/oauth/authorize', form, { 'Content-Type': 'application/x-www-form-urlencoded' });
  assert.equal(postAuth.status, 302);
  const redirUrl = new URL(postAuth.headers.location);
  const authCode = redirUrl.searchParams.get('code');
  assert.ok(authCode);

  const tokForm = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id,
    client_secret,
    code: authCode,
    code_verifier: verifier,
  }).toString();
  const tokRes = await req('POST', '/oauth/token', tokForm, { 'Content-Type': 'application/x-www-form-urlencoded' });
  assert.equal(tokRes.status, 200);
  assert.ok(tokRes.json.access_token);

  const pingRes = await req('POST', '/mcp', { jsonrpc: '2.0', id: 9, method: 'ping' }, { Authorization: `Bearer ${tokRes.json.access_token}` });
  assert.equal(pingRes.status, 200);
  assert.deepEqual(pingRes.json.result, {});
});

test('6. workspace_overview, batch_search, and mcp_hub work end-to-end', async () => {
  const sec = await secretsReady();
  const h = { Authorization: `Bearer ${sec.bearerToken}` };

  const ov = await req('POST', '/mcp', {
    jsonrpc: '2.0', id: 10, method: 'tools/call',
    params: { name: 'workspace_overview', arguments: { path: WORK } },
  }, h);
  assert.equal(ov.json.result.isError, false);
  const ovData = JSON.parse(ov.json.result.content[0].text);
  assert.ok(ovData.tree.some((l) => l.includes('hello.txt')));

  const bs = await req('POST', '/mcp', {
    jsonrpc: '2.0', id: 11, method: 'tools/call',
    params: { name: 'batch_search', arguments: { path: WORK, queries: [{ query: 'original line', mode: 'text' }, { query: '*.txt', mode: 'glob' }] } },
  }, h);
  assert.equal(bs.json.result.isError, false);
  const bsData = JSON.parse(bs.json.result.content[0].text);
  assert.equal(bsData.results.length, 2);

  const hub = await req('POST', '/mcp', {
    jsonrpc: '2.0', id: 12, method: 'tools/call',
    params: { name: 'mcp_hub', arguments: { action: 'list_servers' } },
  }, h);
  assert.equal(hub.json.result.isError, false);
});

test('7. Route A bridge penetrates strict macOS sandbox-exec (deny network*) via FS IPC', async () => {
  if (process.platform !== 'darwin') return;
  const bridge = path.join(TMP, 'agy-bridge.sh');
  const lines = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'sb', version: '1.0' } } }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'exec_command', arguments: { command: 'echo IPC_PENETRATED' } } }),
  ].join('\n') + '\n';
  const r = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)', bridge], { input: lines, encoding: 'utf8', env, timeout: 15_000 });
  const msgs = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  const execMsg = msgs.find((m) => m.id === 2);
  assert.ok(execMsg && !execMsg.result.isError);
  assert.ok(execMsg.result.content[0].text.includes('IPC_PENETRATED'));
});
