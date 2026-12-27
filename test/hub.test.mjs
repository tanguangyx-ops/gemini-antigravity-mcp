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

// The installer also writes ~/.local/bin. Keep that directory inside the fixture.
const env = { ...process.env, HOME: TMP, GEMINI_AGY_HOME: TMP, GEMINI_AGY_PORT: String(PORT) };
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
  assert.ok(fs.existsSync(path.join(TMP, '.local', 'bin', 'gemini-agy-hub')));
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

test('7. A failed local connection never retries a command or queues it for later', () => {
  const bridge = path.join(TMP, 'agy-bridge.sh');
  const msg = JSON.stringify({jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'read_file',arguments:{path:path.join(WORK,'hello.txt')}}});
  const r = spawnSync(process.execPath, [path.join(REPO,'src','bridge-stdio.mjs')], {
    input: msg + '\n', encoding: 'utf8', env: {...env,GEMINI_AGY_PORT:'0',GEMINI_AGY_MENU_BRIDGE:'1'}, timeout: 5000
  });
  assert.equal(r.status, 0);
  const reply=JSON.parse(r.stdout);
  assert.equal(reply.id,7);
  assert.equal(reply.error.code,-32603);
  assert.ok(fs.existsSync(bridge));
  assert.ok(!fs.existsSync(path.join(TMP,'ipc','req')) || !fs.readdirSync(path.join(TMP,'ipc','req')).length);
});

test('8. The console distinguishes command outcomes from MCP call success', async () => {
  const sec = await secretsReady();
  async function run(args) {
    const res = await req('POST', '/mcp', {
      jsonrpc: '2.0', id: 80, method: 'tools/call',
      params: { name: 'exec_command', arguments: { cwd: WORK, ...args } },
    }, { Authorization: 'Bearer ' + sec.bearerToken });
    assert.equal(res.json.result.isError, false);
    return JSON.parse(res.json.result.content[0].text);
  }
  const last = async () => (await req('GET', '/ui/api/state')).json.auditLog[0];
  assert.equal((await run({ command: 'exit 1' })).exit_code, 1);
  assert.deepEqual((await last()).execution, { state: 'exit', code: 1 });
  assert.equal((await run({ command: 'exit 0' })).exit_code, 0);
  assert.deepEqual((await last()).execution, { state: 'exit', code: 0 });
  assert.equal((await run({ command: 'sleep 3', timeout_sec: 1 })).timed_out, true);
  assert.equal((await last()).execution.state, 'timeout');
  const bg = await run({ command: 'sleep 1; exit 7', background: true });
  const initial = await last();
  assert.equal(initial.commandId, bg.command_id);
  assert.equal(initial.execution.state, 'running');
  for (let i = 0; i < 50 && (await last()).execution.state === 'running'; ++i) {
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.deepEqual((await last()).execution, { state: 'exit', code: 7 });
});

test('9. Desktop Turbo is local, pause wins, and the previous profile is restored', async () => {
  const owner = crypto.randomUUID();
  const native = { 'X-Gemini-Hub-Desktop': '1' };
  const action = (action, h = native) => req('POST', '/ui/api/desktop', { action, owner, minutes: 0 }, h);
  const status = async () => (await req('GET', '/ui/api/desktop')).json;
  const sec = await secretsReady();
  const call = async (path, method, params = {}) => (await req('POST', path,
    { jsonrpc: '2.0', id: 31, method, params }, { Authorization: 'Bearer ' + sec.bearerToken })).json.result;
  const names = async path => (await call(path, 'tools/list')).tools.map(t => t.name);
  await req('POST', '/ui/api/profile', { profile: 'standard' });
  try {
    assert.equal((await action('start', {})).status, 409);
    assert.equal((await action('start')).json.activeTools, 37);
    assert.equal((await names('/mcp')).length, 37);
    assert.ok(!(await names('/mcp/ro')).includes('exec_command'));
    const run = await call('/mcp', 'tools/call', {name: 'exec_command', arguments: {cwd: WORK, command: 'printf hello'}});
    assert.equal(JSON.parse(run.content[0].text).stdout, 'hello');
    assert.equal((await status()).last.execution.code, 0);
    assert.ok((await action('renew')).json.turbo.enabled);
    assert.equal((await action('stop', {})).json.profile, 'standard');
    assert.ok(!(await names('/mcp')).includes('exec_command'));
    await action('start');
    await req('POST', '/ui/api/freeze', { frozen: true });
    assert.equal((await status()).turbo.enabled, false);
    assert.equal((await action('renew')).status, 409);
    assert.equal((await action('start')).status, 409);
    await req('POST', '/ui/api/freeze', { frozen: false });
    assert.equal((await status()).profile, 'standard');
    await action('start');
    await req('POST', '/ui/api/profile', {profile: 'readonly'});
    assert.equal((await status()).turbo.enabled, false);
  } finally {
    await req('POST', '/ui/api/freeze', { frozen: false });
    await req('POST', '/ui/api/profile', { profile: 'full' });
  }
});

test('10. One open desktop bridge refreshes the tool list in both directions', { timeout: 12000 }, async () => {
  const { createInterface } = await import('node:readline');
  const child = spawn(process.execPath, [path.join(REPO, 'src', 'bridge-stdio.mjs')], { env, stdio: 'pipe' });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = (method, id, params = {}) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  async function next(match) {
    const deadline = Date.now() + 3500;
    while (Date.now() < deadline) {
      let timer;
      try {
        const line = await Promise.race([lines.next(), new Promise((_, fail) => {
          timer = setTimeout(() => fail(new Error('MCP refresh timed out')), deadline - Date.now());
        })]);
        assert.ok(!line.done);
        const message = JSON.parse(line.value);
        if (match(message)) return message;
      } finally { clearTimeout(timer); }
    }
    assert.fail('missing matching message');
  }
  const changed = () => next(message => message.method === 'notifications/tools/list_changed');
  const list = async id => {
    send('tools/list', id);
    return (await next(message => message.id === id)).result.tools.map(t => t.name);
  };
  const change = action => req('POST', '/ui/api/desktop',
    { action, owner, minutes: 0 }, { 'X-Gemini-Hub-Desktop': '1' });
  const owner = crypto.randomUUID();
  try {
    await req('POST', '/ui/api/profile', { profile: 'standard' });
    send('initialize', 1, { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: {name: 'fixture', version: '1'} });
    assert.equal((await next(m => m.id === 1)).result.capabilities.tools.listChanged, true);
    send('notifications/initialized');
    const before = await list(2);
    assert.equal(before.length, 32);
    assert.ok(!before.includes('exec_command'));
    assert.equal((await change('start')).status, 200);
    await changed();
    assert.equal((await list(3)).length, 37);
    send('tools/call', 4, { name: 'exec_command', arguments: { cwd: WORK, command: 'printf ready' } });
    const task = await next(m => m.id === 4);
    assert.equal(JSON.parse(task.result.content[0].text).stdout, 'ready');
    await change('stop');
    await changed();
    assert.deepEqual(await list(5), before);
    send('tools/call', 6, { name: 'exec_command', arguments: { cwd: WORK, command: 'printf denied' } });
    assert.equal((await next(m => m.id === 6)).result.isError, true);
  } finally {
    child.stdin.end();
    child.kill();
    await req('POST', '/ui/api/profile', {profile: 'full'});
  }
});

test('11. The desktop card catalog matches the local server and keeps tool hints accurate', async () => {
  const sec = await secretsReady();
  const r = await req('POST', '/mcp', {jsonrpc:'2.0', id:54, method:'tools/list'},
    { Authorization: 'Bearer ' + sec.bearerToken });
  const catalog = fs.readFileSync(path.join(REPO, 'desktop/Sources/GeminiReviewKit/PermissionCard.swift'), 'utf8')
    .split('registeredHubTools: Set<String> = [')[1].split(']')[0];
  const names = Array.from(catalog.matchAll(/"([\w-]+)"/g), m => m[1]);
  const tools = r.json.result.tools;
  assert.equal(names.length, 37);
  assert.deepEqual(names.sort(), tools.map(tool => tool.name).sort());
  for (const tool of tools.filter(t => ['write_file','exec_command','delete_path','edit_file'].includes(t.name))) {
    assert.equal(tool.annotations.readOnlyHint, false);
    assert.equal(tool.annotations.destructiveHint, true);
  }
});
