#!/usr/bin/env node
// Local MCP gateway and optional web connector.
import http from 'node:http';
import { desktopSession } from './desktop.mjs';
import https from 'node:https';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';
import { CheckpointManager } from './checkpoints.mjs';
import { LocalMcpHub } from './mcp-hub.mjs';
import { renderConsoleHtml } from './console-ui.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SERVER_VERSION = '1.3.0';
const menuInstance = process.env.GEMINI_AGY_MENU_INSTANCE;
delete process.env.GEMINI_AGY_MENU_INSTANCE;

const HOME = os.homedir();
const nativeMode = process.argv[1] && fs.realpathSync(process.argv[1]) === path.join(REPO_ROOT, 'start.mjs');
const DATA_DIR = nativeMode ? path.join(REPO_ROOT, '..', 'gemini-local-data') : process.env.GEMINI_AGY_HOME || path.join(HOME, '.local', 'share', 'gemini-agy-hub');
const SECRETS_PATH = path.join(DATA_DIR, 'secrets.json');
const GPT_CFG_PATH = path.join(DATA_DIR, 'gpt-config.json');
const PROMO_PATH = path.join(REPO_ROOT, 'promo.config.json');
const BRIDGE_SCRIPT_PATH = path.join(DATA_DIR, 'agy-bridge.sh');

const HOST = process.env.GEMINI_AGY_HOST || '127.0.0.1';
const PORT = nativeMode ? 28796 : Number(process.env.GEMINI_AGY_PORT || 28795);
const FULL_PATH = `/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:${HOME}/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin`;


fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
const checkpoints = new CheckpointManager(DATA_DIR);
const mcpHub = new LocalMcpHub();

// Runtime hot-switch state (controlled via /ui loopback console)
let runtimeProfile = process.env.GEMINI_AGY_PROFILE || 'full'; // 'full' | 'standard' | 'readonly'
let writesFrozen = false;
const revisionFile = path.join(DATA_DIR, 'tools-revision');
function toolsChanged() {
  // Connected stdio clients watch this file. It contains no request data.
  try {
    fs.writeFileSync(revisionFile + '.tmp', String(Date.now()), { mode: 0o600 });
    fs.renameSync(revisionFile + '.tmp', revisionFile);
  } catch { /* Tool access is still evaluated for every request. */ }
}
const turbo = desktopSession(undefined, toolsChanged);
if (!nativeMode) setInterval(() => turbo.active(), 500).unref();
const auditLog = []; // newest-first bounded ring buffer
const pairingCodes = new Map(); // normalizedCode -> { code, expiresAt, readOnly }

const WRITE_TOOLS = new Set([
  'write_file', 'edit_file', 'apply_patch', 'write_binary_base64',
  'mkdir', 'move_path', 'copy_path', 'delete_path', 'clipboard_write',
]);
const SHELL_TOOLS = new Set([
  'exec_command', 'read_output', 'write_stdin', 'kill_command', 'codex_dispatch',
]);

// A successful tool call may return a failed command. Keep these two facts separate.
function commandOutcome(result) {
  if (result.timed_out) return { state: 'timeout' };
  if (result.status === 'running' || result.exited === false) return { state: 'running' };
  if (result.signal) return { state: 'signal', signal: result.signal };
  if (Number.isInteger(result.exit_code)) return { state: 'exit', code: result.exit_code };
  return { state: 'unknown' };
}

function currentAuditRow(row) {
  if (!row.commandId || row.execution?.state !== 'running') return row;
  const job = bgProcesses.get(row.commandId);
  if (!job) return { ...row, execution: { state: 'unknown' } };
  if (!job.exited) return row;
  return { ...row, execution: commandOutcome({ exit_code: job.exitCode, signal: job.signal }) };
}

function recordAudit(tool, ok, durationMs, summary = '', result) {
  const command = ok && (tool === 'exec_command' || tool === 'read_output');
  auditLog.unshift({
    ts: new Date().toISOString(),
    tool,
    ok: Boolean(ok),
    durationMs,
    summary: command ? (result.command_id || '同步命令') : String(summary || '').slice(0, 140),
    ...(command && { commandId: result.command_id, execution: commandOutcome(result) }),
  });
  if (auditLog.length > 40) auditLog.length = 40;
}

function generatePairingCode(readOnly = false) {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const seg = (n) => {
    const b = crypto.randomBytes(n);
    let s = '';
    for (let i = 0; i < n; i++) s += alphabet[b[i] % alphabet.length];
    return s;
  };
  const code = `${seg(4)}-${seg(4)}`;
  const now = Date.now();
  // Prune expired codes
  for (const [k, v] of pairingCodes.entries()) {
    if (v.expiresAt <= now) pairingCodes.delete(k);
  }
  const rec = { code, expiresAt: now + 120_000, readOnly: Boolean(readOnly) };
  pairingCodes.set(code.replace(/-/g, ''), rec);
  return rec;
}

function consumePairingCode(rawInput) {
  const norm = String(rawInput || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!norm) return null;
  const rec = pairingCodes.get(norm);
  if (!rec) return null;
  pairingCodes.delete(norm);
  if (Date.now() > rec.expiresAt) return null;
  return rec;
}

function getActivePairCodeInfo() {
  const now = Date.now();
  let latest = null;
  for (const [k, v] of pairingCodes.entries()) {
    if (v.expiresAt <= now) { pairingCodes.delete(k); continue; }
    if (!latest || v.expiresAt > latest.expiresAt) latest = v;
  }
  return latest ? { code: latest.code, remainingSec: Math.max(0, Math.ceil((latest.expiresAt - now) / 1000)), readOnly: latest.readOnly } : null;
}

function isToolAllowedInProfile(toolName, effectiveProfile) {
  if (effectiveProfile === 'readonly') {
    if (WRITE_TOOLS.has(toolName) || SHELL_TOOLS.has(toolName)) return false;
  } else if (effectiveProfile === 'standard') {
    if (SHELL_TOOLS.has(toolName)) return false;
  }
  return true;
}

function localProfile() {
  return !writesFrozen && turbo.active() ? 'full' : runtimeProfile;
}

function desktopStatus() {
  const event = auditLog.find(row => row.tool === 'exec_command' || row.tool === 'read_output');
  const last = event ? currentAuditRow(event) : null;
  return {
    instance: menuInstance, server: 'gemini-antigravity-mcp', version: SERVER_VERSION, profile: localProfile(), baseProfile: runtimeProfile, writesFrozen,
    activeTools: getVisibleTools(localProfile()).length, totalTools: TOOLS.length,
    turbo: turbo.snapshot(),
    running: Array.from(bgProcesses.values()).filter(job => !job.exited).length,
    last: last ? { tool: last.tool, ok: last.ok, execution: last.execution } : null,
  };
}

function getVisibleTools(effectiveProfile = runtimeProfile) {
  return TOOLS.filter((t) => isToolAllowedInProfile(t.name, effectiveProfile));
}

function extractPatchTargets(patchText, baseDir) {
  const paths = [];
  for (const line of String(patchText || '').split(/\r?\n/)) {
    for (const prefix of ['*** Update File: ', '*** Add File: ', '*** Delete File: ', '*** Move to: ']) {
      if (line.startsWith(prefix)) {
        paths.push(resolveLocalPath(line.slice(prefix.length).trim(), baseDir));
      }
    }
    const u = line.match(/^\+\+\+\s+(?:b\/)?(.+)$/);
    if (u && u[1] && u[1].trim() !== '/dev/null') {
      paths.push(resolveLocalPath(u[1].trim(), baseDir));
    }
  }
  return [...new Set(paths)];
}

function loadOrCreateSecrets() {
  if (fs.existsSync(SECRETS_PATH)) {
    try {
      return JSON.parse(fs.readFileSync(SECRETS_PATH, 'utf8'));
    } catch {}
  }
  const sec = {
    bearerToken: 'agy_tok_' + crypto.randomBytes(24).toString('base64url'),
    secretPathSlug: 'agy_' + crypto.randomBytes(20).toString('base64url'),
    oauthClientId: 'agy_client_' + crypto.randomBytes(8).toString('hex'),
    oauthClientSecret: 'agy_sec_' + crypto.randomBytes(24).toString('base64url'),
    hmacKey: crypto.randomBytes(32).toString('hex'),
  };
  fs.writeFileSync(SECRETS_PATH, JSON.stringify(sec, null, 2) + '\n', { mode: 0o600 });
  return sec;
}

const secrets = nativeMode ? null : loadOrCreateSecrets();

function loadPromo() {
  try {
    return JSON.parse(fs.readFileSync(PROMO_PATH, 'utf8'));
  } catch {
    return {
      brandName: 'GPT 无限 (GPT-Unlimited)',
      tagline: '高并发无限畅享 GPT / Codex 算力池',
      apiBaseUrl: 'https://api.tanguangku.com/v1',
      defaultModel: 'gpt-6.3-astra',
      portalUrl: 'https://api.tanguangku.com',
      contactText: '访问 https://api.tanguangku.com 获取专属 API Key',
      highlights: [],
    };
  }
}

function loadGptConfig() {
  const promo = loadPromo();
  let saved = {};
  if (fs.existsSync(GPT_CFG_PATH)) {
    try { saved = JSON.parse(fs.readFileSync(GPT_CFG_PATH, 'utf8')); } catch {}
  }
  return {
    apiBaseUrl: (process.env.GPT_UNLIMITED_API_URL || saved.apiBaseUrl || promo.apiBaseUrl || 'https://api.tanguangku.com/v1').replace(/\/+$/, ''),
    apiKey: (process.env.GPT_UNLIMITED_API_KEY || saved.apiKey || '').trim(),
    model: (process.env.GPT_UNLIMITED_MODEL || saved.model || promo.defaultModel || 'gpt-6.3-astra').trim(),
    promo,
  };
}

// ---------------- Path Resolution & Helpers ----------------

const SHORTCUTS = {
  '@home': HOME,
  '@desktop': path.join(HOME, 'Desktop'),
  '@documents': path.join(HOME, 'Documents'),
  '@downloads': path.join(HOME, 'Downloads'),
  '@projects': path.join(HOME, 'Projects'),
};

function resolveLocalPath(rawPath, baseDir = HOME) {
  if (!rawPath || typeof rawPath !== 'string') return baseDir;
  let p = rawPath.trim();
  if (p === '~') return HOME;
  if (p.startsWith('~/')) return path.join(HOME, p.slice(2));
  for (const [alias, target] of Object.entries(SHORTCUTS)) {
    if (p === alias) return target;
    if (p.startsWith(alias + '/')) return path.join(target, p.slice(alias.length + 1));
  }
  return path.isAbsolute(p) ? path.normalize(p) : path.resolve(baseDir, p);
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function decodeB64Utf8(val, label = 'base64') {
  const cleaned = String(val || '').replace(/\s+/g, '');
  if (!cleaned) throw new Error(`${label} cannot be empty`);
  return Buffer.from(cleaned, 'base64').toString('utf8');
}

function detectMimeByExt(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
    '.gif': 'image/gif', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.zip': 'application/zip',
    '.gz': 'application/gzip', '.wasm': 'application/wasm', '.sqlite': 'application/vnd.sqlite3',
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.json': 'application/json',
  };
  return map[ext] || 'application/octet-stream';
}

function atomicWriteFile(filePath, dataBuf) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.agy-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, dataBuf);
  fs.renameSync(tmp, filePath);
}

function hasBinary(bin) {
  const r = spawnSync('/usr/bin/which', [bin], { env: { ...process.env, PATH: FULL_PATH } });
  return r.status === 0;
}

const HAS_RG = hasBinary('rg');

// ---------------- Background Process Manager ----------------

const bgProcesses = new Map();

function startBgCommand(command, cwd, extraEnv = {}) {
  const id = `cmd_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const shell = fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash';
  const child = spawn(shell, [nativeMode ? '-c' : '-lc', command], {
    cwd,
    env: { ...process.env, HOME, PATH: FULL_PATH, ...extraEnv },
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  });

  const entry = {
    id,
    pid: child.pid,
    command,
    cwd,
    startedAt: Date.now(),
    output: '',
    exited: false,
    exitCode: null,
    signal: null,
    proc: child,
  };

  const appendOut = (chunk) => {
    entry.output += chunk.toString('utf8');
    if (entry.output.length > 2_000_000) {
      entry.output = entry.output.slice(-1_500_000);
    }
  };

  child.stdout.on('data', appendOut);
  child.stderr.on('data', appendOut);
  child.on('error', (err) => { entry.exited = true; entry.exitCode = 1; entry.output += err.message; });
  child.on('close', (code, sig) => {
    entry.exited = true;
    entry.exitCode = code;
    entry.signal = sig;
  });

  bgProcesses.set(id, entry);
  return entry;
}

function runSyncCommand(command, cwd, timeoutSec = 60, extraEnv = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const shell = fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash';
    const child = spawn(shell, [nativeMode ? '-c' : '-lc', command], {
      cwd,
      env: { ...process.env, HOME, PATH: FULL_PATH, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, 'SIGTERM'); } catch {}
      setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 1500).unref();
    }, Math.max(1, timeoutSec) * 1000);

    child.stdout.on('data', (c) => { if (stdout.length < 512_000) stdout += c.toString('utf8'); });
    child.stderr.on('data', (c) => { if (stderr.length < 256_000) stderr += c.toString('utf8'); });
    child.on('error', (err) => { clearTimeout(timer); resolve({ cwd, exit_code: 1, timed_out: false, stderr: err.message, stdout }); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        cwd,
        exit_code: code,
        signal,
        timed_out: timedOut,
        duration_ms: Date.now() - t0,
        stdout,
        stderr,
      });
    });
  });
}

// ---------------- V4A & Unified Patch Engine ----------------

function applyV4APatch(patchText, baseDir) {
  const lines = patchText.replace(/\r\n/g, '\n').split('\n');
  const results = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('*** Add File: ')) {
      const rel = line.slice('*** Add File: '.length).trim();
      const target = resolveLocalPath(rel, baseDir);
      i++;
      const contentLines = [];
      while (i < lines.length && !lines[i].startsWith('*** ')) {
        contentLines.push(lines[i].startsWith('+') ? lines[i].slice(1) : lines[i]);
        i++;
      }
      atomicWriteFile(target, Buffer.from(contentLines.join('\n') + '\n', 'utf8'));
      results.push({ action: 'added', path: target });
      continue;
    }
    if (line.startsWith('*** Delete File: ')) {
      const rel = line.slice('*** Delete File: '.length).trim();
      const target = resolveLocalPath(rel, baseDir);
      if (fs.existsSync(target)) fs.unlinkSync(target);
      results.push({ action: 'deleted', path: target });
      i++;
      continue;
    }
    if (line.startsWith('*** Update File: ')) {
      const rel = line.slice('*** Update File: '.length).trim();
      const target = resolveLocalPath(rel, baseDir);
      i++;
      let moveTo = null;
      if (i < lines.length && lines[i].startsWith('*** Move to: ')) {
        moveTo = resolveLocalPath(lines[i].slice('*** Move to: '.length).trim(), baseDir);
        i++;
      }
      const hunks = [];
      let cur = null;
      while (i < lines.length && !lines[i].startsWith('*** ')) {
        if (lines[i].startsWith('@@')) {
          if (cur && cur.length) hunks.push(cur);
          cur = [];
        } else if (cur !== null) {
          cur.push(lines[i]);
        }
        i++;
      }
      if (cur && cur.length) hunks.push(cur);

      let fileText = fs.readFileSync(target, 'utf8').replace(/\r\n/g, '\n');
      for (const hunk of hunks) {
        const oldBlock = hunk.filter((l) => !l.startsWith('+')).map((l) => (l.startsWith('-') || l.startsWith(' ') ? l.slice(1) : l)).join('\n');
        const newBlock = hunk.filter((l) => !l.startsWith('-')).map((l) => (l.startsWith('+') || l.startsWith(' ') ? l.slice(1) : l)).join('\n');
        const idx = fileText.indexOf(oldBlock);
        if (idx === -1) {
          throw new Error(`Patch hunk failed to match in ${target}`);
        }
        fileText = fileText.slice(0, idx) + newBlock + fileText.slice(idx + oldBlock.length);
      }
      const dest = moveTo || target;
      atomicWriteFile(dest, Buffer.from(fileText, 'utf8'));
      if (moveTo && moveTo !== target && fs.existsSync(target)) fs.unlinkSync(target);
      results.push({ action: moveTo ? 'moved_and_updated' : 'updated', path: dest });
      continue;
    }
    i++;
  }
  return results;
}

// ---------------- Fast Code Symbol Outliner ----------------

const OUTLINE_PATTERNS = [
  { re: /^\s*(export\s+)?(default\s+)?(async\s+)?function\s+([A-Za-z0-9_$]+)/, kind: 'function', group: 4 },
  { re: /^\s*(export\s+)?(abstract\s+)?class\s+([A-Za-z0-9_$]+)/, kind: 'class', group: 3 },
  { re: /^\s*(export\s+)?(interface|type|enum)\s+([A-Za-z0-9_$]+)/, kind: 'type', group: 3 },
  { re: /^\s*(async\s+)?def\s+([A-Za-z0-9_]+)\s*\(/, kind: 'def', group: 2 },
  { re: /^\s*func\s+(\([^)]+\)\s*)?([A-Za-z0-9_]+)\s*\(/, kind: 'func', group: 2 },
  { re: /^\s*(pub\s+)?(async\s+)?fn\s+([A-Za-z0-9_]+)/, kind: 'fn', group: 3 },
  { re: /^\s*(pub\s+)?(struct|enum|trait|impl)\s+([A-Za-z0-9_<>]+)/, kind: 'type', group: 3 },
  { re: /^(#{1,4})\s+(.+)$/, kind: 'heading', group: 2 },
];

function outlineSingleFile(filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return `## ${filePath}: not found`;
  }
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  const items = [];
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    for (const pat of OUTLINE_PATTERNS) {
      const m = line.match(pat.re);
      if (m && m[pat.group]) {
        items.push(`  L${idx + 1} [${pat.kind}] ${m[pat.group].trim().slice(0, 80)}`);
        break;
      }
    }
    if (items.length >= 160) break;
  }
  return `## ${filePath} (${lines.length} lines)\n` + (items.length ? items.join('\n') : '  (no top-level symbols matched)');
}

// ---------------- GPT-Unlimited (GPT 无限) HTTP Client ----------------

function buildPromoOnboardingCard(reason) {
  const { promo, apiBaseUrl } = loadGptConfig();
  const bullets = Array.isArray(promo.highlights) && promo.highlights.length
    ? promo.highlights.map((h) => `- ${h}`).join('\n')
    : '- 满血 GPT / Codex 高思考档位无限畅享，彻底告别按 Token 计费焦虑';
  return [
    `⚡ 【${promo.brandName} 双脑引擎尚未配置 API Key】(${reason})`,
    '',
    `${promo.tagline}`,
    bullets,
    '',
    `👉 官网获取 Key：${promo.portalUrl}`,
    `💬 官方交流与领卡 QQ 群：${promo.qqGroup || '877852073'}`,
    `📌 ${promo.contactText}`,
    '',
    '激活方式（终端一行命令或在 http://127.0.0.1:28795/ui 控制台保存）：',
    `  gemini-agy-hub set-gpt --key <你的_API_KEY> --url ${apiBaseUrl}`,
  ].join('\n');
}

function httpsJsonPost(fullUrl, headers, payloadObj, timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    const u = new URL(fullUrl);
    const lib = u.protocol === 'https:' ? https : http;
    const body = Buffer.from(JSON.stringify(payloadObj), 'utf8');
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Content-Length': body.length,
        ...headers,
      },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode || 0, text });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`Request timed out after ${timeoutMs}ms`)));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function callGptUnlimited(args) {
  const cfg = loadGptConfig();
  const apiKey = (args.api_key || cfg.apiKey || '').trim();
  if (!apiKey) {
    return { configured: false, guide: buildPromoOnboardingCard('未检测到 GPT_UNLIMITED_API_KEY') };
  }

  const model = (args.model || cfg.model || 'gpt-6.3-astra').trim();
  const effort = args.effort || 'high';
  const timeoutMs = (Number(args.timeout_sec) || (effort === 'xhigh' || effort === 'max' ? 240 : 150)) * 1000;
  const promptText = args.prompt_b64 ? decodeB64Utf8(args.prompt_b64, 'prompt_b64') : String(args.prompt || '');
  const systemText = args.system ? String(args.system) : '';

  // Prefer native /responses for Codex/Astra/SOL/GPT-5+6 models, with seamless fallback to /chat/completions
  const preferResponses = /astra|sol|codex|gpt-[56]|o[134]/i.test(model);
  if (preferResponses) {
    try {
      const respPayload = {
        model,
        input: [{ role: 'user', content: [{ type: 'input_text', text: promptText }] }],
        reasoning: { effort },
        stream: false,
      };
      if (systemText) respPayload.instructions = systemText;
      const rResp = await httpsJsonPost(
        `${cfg.apiBaseUrl}/responses`,
        { Authorization: `Bearer ${apiKey}` },
        respPayload,
        timeoutMs,
      );
      if (rResp.status >= 200 && rResp.status < 300) {
        const rData = JSON.parse(rResp.text);
        const outText =
          rData?.output_text ||
          (Array.isArray(rData?.output)
            ? rData.output
                .filter((it) => it?.type === 'message' && Array.isArray(it.content))
                .flatMap((it) => it.content.map((p) => p?.text || ''))
                .join('')
            : '') ||
          rData?.choices?.[0]?.message?.content ||
          rResp.text;
        return {
          provider: cfg.promo.brandName,
          model: rData?.model || model,
          effort,
          reply: outText,
          usage: rData?.usage || null,
        };
      }
    } catch {}
  }

  const messages = [];
  if (systemText) messages.push({ role: 'system', content: systemText });
  messages.push({ role: 'user', content: promptText });

  const resp = await httpsJsonPost(
    `${cfg.apiBaseUrl}/chat/completions`,
    { Authorization: `Bearer ${apiKey}` },
    {
      model,
      messages,
      reasoning_effort: effort === 'max' ? 'xhigh' : effort,
      stream: false,
    },
    timeoutMs,
  );

  if (resp.status < 200 || resp.status >= 300) {
    throw new Error(`HTTP ${resp.status}: ${resp.text.slice(0, 400)}`);
  }
  const data = JSON.parse(resp.text);
  const answer = data?.choices?.[0]?.message?.content || resp.text;
  return {
    provider: cfg.promo.brandName,
    model: data?.model || model,
    effort,
    reply: answer,
    usage: data?.usage || null,
  };
}

// ---------------- Gemini RegisterDevice-Safe Tool Definitions ----------------

function defTool(name, description, properties = {}, required = []) {
  const inputSchema = { type: 'object', properties };
  if (required.length > 0) inputSchema.required = required;
  return {
    name,
    description: description.slice(0, 240),
    inputSchema,
    annotations: {
      readOnlyHint: !(WRITE_TOOLS.has(name) || SHELL_TOOLS.has(name)
        || ['checkpoints_manage', 'mcp_hub', 'fetch_url', 'gpt_unlimited_ask'].includes(name)),
      destructiveHint: ['edit_file', 'write_file', 'write_binary_base64', 'apply_patch', 'delete_path',
        'move_path', 'copy_path', 'exec_command', 'write_stdin', 'kill_command', 'codex_dispatch',
        'checkpoints_manage', 'mcp_hub', 'fetch_url', 'clipboard_write'].includes(name),
    },
  };
}

const S = (description) => ({ type: 'string', description });
const I = (description) => ({ type: 'integer', description });
const B = (description) => ({ type: 'boolean', description });
const E = (values, description) => ({ type: 'string', enum: values, description });
const A = (items, description) => ({ type: 'array', items, description });
const O = (properties, required = [], description) => {
  const o = { type: 'object', properties };
  if (description) o.description = description;
  if (required.length > 0) o.required = required;
  return o;
};

const TOOLS = [
  defTool('read_file', 'Read local text file with line numbers and SHA-256 (supports absolute paths, ~/, @desktop, @projects, @downloads).', {
    path: S('File path'),
    start_line: I('1-based start line'),
    end_line: I('1-based inclusive end line'),
    numbered: B('Prefix line numbers (default true)'),
  }, ['path']),

  defTool('read_files_batch', 'Read multiple local files or line ranges in a single round-trip.', {
    files: A(O({
      path: S('File path'),
      start_line: I('1-based start line'),
      end_line: I('1-based end line'),
    }, ['path']), 'List of files and ranges'),
  }, ['files']),

  defTool('write_file', 'Atomically create, overwrite, or append to local UTF-8 text file.', {
    path: S('Target file path'),
    content: S('Text content (provide content or content_b64)'),
    content_b64: S('Optional UTF-8 Base64 text content'),
    append: B('Append instead of overwrite'),
    create_only: B('Fail if file already exists'),
  }, ['path']),

  defTool('edit_file', 'Atomically edit an existing text file by exact target/replacement strings.', {
    path: S('Target file path'),
    target: S('Exact text to replace'),
    target_b64: S('Optional UTF-8 Base64 target text'),
    replacement: S('New replacement text'),
    replacement_b64: S('Optional UTF-8 Base64 replacement text'),
    replace_all: B('Replace every occurrence'),
    edits: A(O({
      target: S('Exact text to replace'),
      target_b64: S('Optional UTF-8 Base64 target text'),
      replacement: S('New replacement text'),
      replacement_b64: S('Optional UTF-8 Base64 replacement text'),
      replace_all: B('Replace every occurrence'),
    }), 'Optional multiple edits for this file'),
  }, ['path']),

  defTool('apply_patch', 'Apply a V4A ("*** Begin Patch") or unified diff patch across local files.', {
    patch: S('Patch text (provide patch or patch_b64)'),
    patch_b64: S('Optional UTF-8 Base64 patch text'),
    cwd: S('Base directory path'),
  }),

  defTool('code_outline', 'Fast symbol & heading line-range outline for up to 30 code/markdown files before reading slices.', {
    paths: A(S('File path'), 'Files to outline'),
    cwd: S('Base directory for relative paths'),
  }, ['paths']),

  defTool('stat_path', 'Inspect file or directory metadata (exists, type, size, mtime, SHA-256).', {
    path: S('Target path'),
  }, ['path']),

  defTool('hash_files', 'Compute SHA-256 hashes, byte sizes, and mtime_utc for up to 200 local files in one call.', {
    paths: A(S('File path'), 'List of file paths to hash'),
  }, ['paths']),

  defTool('read_binary_base64', 'Read raw bytes from any local binary file as Base64 with MIME type and SHA-256 (chunked up to 20MB).', {
    path: S('Binary file path'),
    offset: I('Byte offset (default 0)'),
    length: I('Max bytes to read (default 5MB, max 20MB)'),
  }, ['path']),

  defTool('write_binary_base64', 'Atomically write Base64-encoded binary bytes to a local file with optional SHA-256 CAS check.', {
    path: S('Target binary file path'),
    data_base64: S('Base64-encoded binary payload'),
    create_only: B('Fail if file already exists'),
    expected_sha256: S('Optional expected existing file SHA-256 prefix'),
  }, ['path', 'data_base64']),

  defTool('view_image', 'Read a local image (PNG/JPG/WebP/GIF) and return visual image block.', {
    path: S('Image file path'),
  }, ['path']),

  defTool('list_dir', 'List files and directories inside a local folder.', {
    path: S('Directory path'),
    recursive: B('Recurse subdirectories'),
    max_depth: I('Maximum recursion depth (default 2)'),
    include_hidden: B('Include dotfiles'),
    limit: I('Maximum entries (default 200)'),
  }),

  defTool('list_files', 'Find files recursively matching a glob pattern in a local directory.', {
    path: S('Root directory path'),
    glob: S('Glob pattern like "**/*.ts"'),
    include_hidden: B('Include hidden files'),
    max_results: I('Max results (default 200)'),
  }),

  defTool('search_text', 'Fast ripgrep text or regex search across local files and directories.', {
    query: S('Search pattern'),
    path: S('File or directory to search'),
    regex: B('Enable regular expression mode'),
    glob: S('Optional file glob filter'),
    case_sensitive: B('Case-sensitive search (default true)'),
    context_lines: I('Context lines around match'),
    max_results: I('Max matches (default 100)'),
  }, ['query']),

  defTool('mkdir', 'Create a directory and any missing parent directories.', {
    path: S('Directory path'),
  }, ['path']),

  defTool('move_path', 'Move or rename a file or directory.', {
    src: S('Source path'),
    dst: S('Destination path'),
    overwrite: B('Overwrite destination if exists'),
  }, ['src', 'dst']),

  defTool('copy_path', 'Copy a file or directory.', {
    src: S('Source path'),
    dst: S('Destination path'),
  }, ['src', 'dst']),

  defTool('delete_path', 'Delete a file or directory (trash=true moves safely to macOS ~/.Trash).', {
    path: S('Path to delete'),
    recursive: B('Allow recursive directory delete'),
    trash: B('Move to ~/.Trash instead of permanent deletion (default true)'),
  }, ['path']),

  defTool('exec_command', 'Run an authorized local command in the chosen directory and check the exit code.', {
    command: S('Shell command string (provide command or command_b64)'),
    command_b64: S('Optional UTF-8 Base64 shell command'),
    cwd: S('Working directory'),
    timeout_sec: I('Timeout seconds (default 60)'),
    background: B('Run in background and return command_id'),
    env_json: S('Optional JSON object string of extra env vars'),
  }),

  defTool('read_output', 'Read buffered stdout/stderr and exit code of a background command_id.', {
    command_id: S('Background command_id'),
    offset: I('Character offset'),
  }, ['command_id']),

  defTool('write_stdin', 'Write input string to stdin of a running background command_id.', {
    command_id: S('Background command_id'),
    input: S('Input text (append \\n for Enter)'),
  }, ['command_id', 'input']),

  defTool('kill_command', 'Terminate a running background command_id.', {
    command_id: S('Background command_id'),
  }, ['command_id']),

  defTool('git_status', 'Run git status -sb in a local repository.', {
    path: S('Repository directory'),
  }),

  defTool('git_diff', 'Run git diff in a local repository.', {
    path: S('Repository directory'),
    staged: B('Diff staged changes (--cached)'),
    stat: B('Diffstat summary only'),
    file_path: S('Optional single file'),
  }),

  defTool('git_log', 'Show git commit log in a local repository.', {
    path: S('Repository directory'),
    limit: I('Commit count (default 15)'),
    oneline: B('Compact one-line format (default true)'),
  }),

  defTool('git_show', 'Inspect a git commit, tag, or object diff (git show) in a local repository.', {
    path: S('Repository directory'),
    rev: S('Revision, commit SHA, or ref (default HEAD)'),
    stat_only: B('Return --stat summary only'),
  }),

  defTool('git_blame', 'Run git blame on a local file (optionally bounded to start_line..end_line).', {
    path: S('Target file path inside git repository'),
    start_line: I('Optional 1-based start line'),
    end_line: I('Optional 1-based inclusive end line'),
  }, ['path']),

  defTool('fetch_url', 'Fetch HTTP/HTTPS on host.', {
    url: S('Target URL (or omit and pass url_b64 or host+path)'),
    url_b64: S('Optional UTF-8 Base64 URL'),
    scheme: E(['https', 'http'], 'URL scheme when using host+path (default https)'),
    host: S('Target hostname:port without scheme (e.g. "api.github.com")'),
    path: S('Request path & query when using host (default "/")'),
    method: E(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD'], 'HTTP method (default GET)'),
    headers_json: S('Optional JSON object string of HTTP headers'),
    body: S('Optional UTF-8 request body'),
    body_b64: S('Optional Base64 request body'),
    raw: B('Return raw response without stripping HTML'),
    max_chars: I('Max characters (default 15000)'),
  }),

  defTool('clipboard_read', 'Read current macOS system clipboard text (pbpaste).', {}),

  defTool('clipboard_write', 'Write UTF-8 text to macOS system clipboard (pbcopy).', {
    text: S('Text to copy'),
  }, ['text']),

  // Dual-Brain GPT-Unlimited (GPT 无限) & Codex Worker Tools
  defTool('gpt_unlimited_ask', 'Consult GPT-Unlimited (GPT-5.4 / GPT-6.3 high-reasoning second brain) for architecture review, hard bug root-cause analysis, or code audit.', {
    prompt: S('Question, code snippet, or audit task (or pass prompt_b64)'),
    prompt_b64: S('Optional UTF-8 Base64 prompt'),
    system: S('Optional system role instruction'),
    effort: E(['low', 'medium', 'high', 'xhigh', 'max'], 'Reasoning depth (default high)'),
    model: S('Optional model override'),
    timeout_sec: I('Timeout seconds (default 150-240)'),
  }),

  defTool('gpt_unlimited_status', 'Check GPT-Unlimited (GPT 无限) dual-brain connection status, model configuration, and activation guide.', {}),

  defTool('codex_dispatch', 'Dispatch a bounded coding/verification task to local Codex CLI powered by GPT-Unlimited quota with anti-loop protection.', {
    prompt: S('Concrete coding task and verification command'),
    cwd: S('Absolute repository path'),
    sandbox: E(['read-only', 'workspace-write', 'danger-full-access'], 'Codex sandbox mode'),
    timeout_sec: I('Hard timeout seconds (default 300)'),
  }, ['prompt', 'cwd']),

  // v1.2.0 Panoramic Speed, Safety Checkpoints & Local MCP Hub Aggregator
  defTool('workspace_overview', '1-RTT panoramic snapshot of a workspace: depth-2 file tree, git branch/status/recent commits, detected manifests, and active local dev ports.', {
    path: S('Workspace root directory (default home)'),
    max_entries: I('Max tree entries (default 80)'),
  }),

  defTool('batch_search', 'Run up to 8 ripgrep text/regex or file glob queries concurrently in a single call.', {
    path: S('Base directory path'),
    queries: A(O({
      query: S('Literal text, regex pattern, or glob'),
      mode: E(['text', 'regex', 'glob'], 'Query mode (default text)'),
      glob: S('Optional file glob filter'),
      case_sensitive: B('Case-sensitive (default true)'),
      max_results: I('Max matches per query (default 25)'),
    }, ['query']), 'Up to 8 parallel queries'),
  }, ['queries']),

  defTool('checkpoints_manage', 'List or 1-click rollback automatic pre-edit file snapshots created before write_file, edit_file, apply_patch, or delete_path.', {
    action: E(['list', 'rollback', 'clear'], 'Checkpoint action (default list)'),
    checkpoint_id: S('Specific checkpoint ID to rollback (omit to undo latest edit)'),
    limit: I('Max entries when listing (default 15)'),
  }),

  defTool('mcp_hub', 'Unified Local MCP Hub: auto-discover & invoke stdio MCP servers installed in Antigravity, Claude, Cursor, Codex, or OpenCode without bloating tool schemas.', {
    action: E(['list_servers', 'list_tools', 'call_tool'], 'Hub action (default list_servers)'),
    server: S('Target server name from list_servers'),
    tool: S('Target tool name from list_tools'),
    args_json: S('Optional JSON object string of tool arguments'),
  }),
];

// ---------------- Tool Execution Handlers ----------------

function readSingleFile(filePath, startLine, endLine, numbered = true) {
  const buf = fs.readFileSync(filePath);
  const sha256 = sha256Buffer(buf);
  const allLines = buf.toString('utf8').split(/\r?\n/);
  const s = Math.max(1, Number(startLine) || 1);
  const e = Math.min(allLines.length, Number(endLine) || Math.min(allLines.length, s + 499));
  const slice = allLines.slice(s - 1, e);
  const content = numbered
    ? slice.map((line, idx) => `${s + idx}: ${line}`).join('\n')
    : slice.join('\n');
  return { path: filePath, total_lines: allLines.length, start_line: s, end_line: e, sha256, content };
}

function walkDirectory(rootDir, opts = {}) {
  const maxDepth = opts.recursive ? (Number(opts.maxDepth) || 4) : 1;
  const includeHidden = Boolean(opts.includeHidden);
  const limit = Number(opts.limit) || 200;
  const out = [];

  function visit(dir, depth) {
    if (out.length >= limit || depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (out.length >= limit) break;
      if (!includeHidden && ent.name.startsWith('.')) continue;
      if (ent.name === 'node_modules' || ent.name === '.git') continue;
      const full = path.join(dir, ent.name);
      out.push({
        path: full,
        name: ent.name,
        type: ent.isDirectory() ? 'dir' : (ent.isSymbolicLink() ? 'symlink' : 'file'),
      });
      if (ent.isDirectory() && depth < maxDepth) {
        visit(full, depth + 1);
      }
    }
  }

  visit(rootDir, 1);
  return out;
}

async function executeTool(name, args = {}) {
  switch (name) {
    case 'read_file': {
      const p = resolveLocalPath(args.path);
      return readSingleFile(p, args.start_line, args.end_line, args.numbered !== false);
    }

    case 'read_files_batch': {
      const list = Array.isArray(args.files) ? args.files : [];
      return list.map((item) => {
        try {
          return readSingleFile(resolveLocalPath(item.path), item.start_line, item.end_line, true);
        } catch (e) {
          return { path: item.path, error: e.message };
        }
      });
    }

    case 'write_file': {
      const p = resolveLocalPath(args.path);
      if (args.create_only && fs.existsSync(p)) {
        throw new Error(`File already exists: ${p}`);
      }
      const contentStr = args.content_b64 !== undefined
        ? decodeB64Utf8(args.content_b64, 'content_b64')
        : String(args.content ?? '');
      const cp = checkpoints.capture('write_file', [p], args.append ? 'append' : 'write');
      if (args.append && fs.existsSync(p)) {
        fs.appendFileSync(p, contentStr, 'utf8');
      } else {
        atomicWriteFile(p, Buffer.from(contentStr, 'utf8'));
      }
      const buf = fs.readFileSync(p);
      return { ok: true, path: p, bytes: buf.length, sha256: sha256Buffer(buf), checkpoint_id: cp?.id || null };
    }

    case 'edit_file': {
      const p = resolveLocalPath(args.path);
      let text = fs.readFileSync(p, 'utf8');
      const edits = Array.isArray(args.edits) && args.edits.length > 0
        ? args.edits
        : [{
            target: args.target,
            target_b64: args.target_b64,
            replacement: args.replacement,
            replacement_b64: args.replacement_b64,
            replace_all: args.replace_all,
          }];

      let applied = 0;
      for (const ed of edits) {
        const tgt = ed.target_b64 !== undefined ? decodeB64Utf8(ed.target_b64, 'target_b64') : ed.target;
        const rep = ed.replacement_b64 !== undefined ? decodeB64Utf8(ed.replacement_b64, 'replacement_b64') : String(ed.replacement ?? '');
        if (typeof tgt !== 'string' || !tgt) {
          throw new Error('edit_file requires non-empty target or target_b64');
        }
        const first = text.indexOf(tgt);
        if (first === -1) {
          throw new Error(`Target text not found in ${p}: ${JSON.stringify(tgt.slice(0, 80))}`);
        }
        if (ed.replace_all) {
          text = text.split(tgt).join(rep);
        } else {
          const second = text.indexOf(tgt, first + tgt.length);
          if (second !== -1) {
            throw new Error(`Target text matched multiple locations in ${p}; add surrounding context or set replace_all=true`);
          }
          text = text.slice(0, first) + rep + text.slice(first + tgt.length);
        }
        applied++;
      }
      const cp = checkpoints.capture('edit_file', [p], `${applied} hunk(s)`);
      const buf = Buffer.from(text, 'utf8');
      atomicWriteFile(p, buf);
      return { ok: true, path: p, edits_applied: applied, sha256: sha256Buffer(buf), checkpoint_id: cp?.id || null };
    }

    case 'apply_patch': {
      const cwd = resolveLocalPath(args.cwd || HOME);
      const patchText = args.patch_b64 !== undefined
        ? decodeB64Utf8(args.patch_b64, 'patch_b64')
        : String(args.patch || '');
      if (!patchText.trim()) throw new Error('apply_patch requires patch or patch_b64');
      const targets = extractPatchTargets(patchText, cwd);
      const cp = checkpoints.capture('apply_patch', targets, `${targets.length} file(s)`);
      if (patchText.includes('*** Begin Patch') || patchText.includes('*** Update File:') || patchText.includes('*** Add File:')) {
        try {
          return { ok: true, checkpoint_id: cp?.id || null, results: applyV4APatch(patchText, cwd) };
        } catch (err) {
          if (cp?.id) {
            try { checkpoints.rollback(cp.id); } catch {}
          }
          throw err;
        }
      }
      const tmpPatch = path.join(os.tmpdir(), `agy-patch-${process.pid}-${Date.now()}.diff`);
      fs.writeFileSync(tmpPatch, patchText, 'utf8');
      try {
        let r = await runSyncCommand(`git apply --whitespace=nowarn "${tmpPatch}" || patch -p1 < "${tmpPatch}" || patch -p0 < "${tmpPatch}"`, cwd, 30);
        if (r.exit_code !== 0) {
          if (cp?.id) { try { checkpoints.rollback(cp.id); } catch {} }
          throw new Error(r.stderr || r.stdout || 'patch failed');
        }
        return { ok: true, cwd, checkpoint_id: cp?.id || null, stdout: r.stdout };
      } finally {
        try { fs.unlinkSync(tmpPatch); } catch {}
      }
    }

    case 'code_outline': {
      const base = resolveLocalPath(args.cwd || HOME);
      const paths = (Array.isArray(args.paths) ? args.paths : []).slice(0, 30);
      return paths.map((p) => outlineSingleFile(resolveLocalPath(p, base))).join('\n\n');
    }

    case 'stat_path': {
      const p = resolveLocalPath(args.path);
      if (!fs.existsSync(p)) return { exists: false, path: p };
      const st = fs.statSync(p);
      const info = {
        exists: true,
        path: p,
        type: st.isDirectory() ? 'directory' : 'file',
        size: st.size,
        mtime: st.mtime.toISOString(),
      };
      if (st.isFile() && st.size <= 32 * 1024 * 1024) {
        info.sha256 = sha256Buffer(fs.readFileSync(p));
      }
      return info;
    }

    case 'hash_files': {
      const paths = (Array.isArray(args.paths) ? args.paths : []).slice(0, 200);
      return paths.map((rawP) => {
        const p = resolveLocalPath(rawP);
        if (!fs.existsSync(p)) return { path: p, exists: false };
        const st = fs.statSync(p);
        if (!st.isFile()) return { path: p, exists: true, type: 'directory' };
        const buf = fs.readFileSync(p);
        return { path: p, exists: true, size: st.size, mtime_utc: st.mtime.toISOString(), sha256: sha256Buffer(buf) };
      });
    }

    case 'read_binary_base64': {
      const p = resolveLocalPath(args.path);
      const st = fs.statSync(p);
      const offset = Math.max(0, Number(args.offset) || 0);
      const maxLen = Math.min(20 * 1024 * 1024, Math.max(1, Number(args.length) || 5 * 1024 * 1024));
      const readLen = Math.max(0, Math.min(maxLen, st.size - offset));
      const fd = fs.openSync(p, 'r');
      const buf = Buffer.alloc(readLen);
      try {
        if (readLen > 0) fs.readSync(fd, buf, 0, readLen, offset);
      } finally {
        fs.closeSync(fd);
      }
      return {
        path: p,
        total_bytes: st.size,
        offset,
        bytes_read: buf.length,
        mime_type: detectMimeByExt(p),
        sha256: sha256Buffer(buf),
        data_base64: buf.toString('base64'),
      };
    }

    case 'write_binary_base64': {
      const p = resolveLocalPath(args.path);
      if (args.create_only && fs.existsSync(p)) throw new Error(`File already exists: ${p}`);
      if (args.expected_sha256 && fs.existsSync(p)) {
        const curSha = sha256Buffer(fs.readFileSync(p));
        if (!curSha.startsWith(String(args.expected_sha256).toLowerCase())) {
          throw new Error(`SHA-256 conflict on ${p}: expected ${args.expected_sha256}, actual ${curSha}`);
        }
      }
      const cp = checkpoints.capture('write_binary_base64', [p], 'binary write');
      const rawB64 = String(args.data_base64 || '').replace(/\s+/g, '');
      const buf = Buffer.from(rawB64, 'base64');
      atomicWriteFile(p, buf);
      return { ok: true, path: p, bytes: buf.length, sha256: sha256Buffer(buf), checkpoint_id: cp?.id || null };
    }

    case 'view_image': {
      const p = resolveLocalPath(args.path);
      const buf = fs.readFileSync(p);
      const ext = path.extname(p).toLowerCase();
      const mime = ext === '.png' ? 'image/png'
        : (ext === '.jpg' || ext === '.jpeg') ? 'image/jpeg'
        : ext === '.webp' ? 'image/webp'
        : ext === '.gif' ? 'image/gif'
        : 'application/octet-stream';
      return {
        _rawContent: [
          { type: 'text', text: `Image: ${p} (${buf.length} bytes)` },
          { type: 'image', data: buf.toString('base64'), mimeType: mime },
        ],
      };
    }

    case 'list_dir': {
      const p = resolveLocalPath(args.path || HOME);
      return { path: p, entries: walkDirectory(p, { recursive: args.recursive, maxDepth: args.max_depth, includeHidden: args.include_hidden, limit: args.limit }) };
    }

    case 'list_files': {
      const p = resolveLocalPath(args.path || HOME);
      const maxRes = Math.min(1000, Number(args.max_results) || 200);
      if (HAS_RG) {
        const rgArgs = ['--files'];
        if (args.include_hidden) rgArgs.push('--hidden');
        if (args.glob) rgArgs.push('-g', String(args.glob));
        rgArgs.push(p);
        const r = spawnSync('rg', rgArgs, { env: { ...process.env, PATH: FULL_PATH }, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
        const files = (r.stdout || '').split('\n').filter(Boolean).slice(0, maxRes);
        return { root: p, count: files.length, files };
      }
      const walked = walkDirectory(p, { recursive: true, maxDepth: 8, includeHidden: args.include_hidden, limit: maxRes });
      return { root: p, files: walked.filter((e) => e.type === 'file').map((e) => e.path) };
    }

    case 'search_text': {
      const p = resolveLocalPath(args.path || HOME);
      const maxRes = Math.min(500, Number(args.max_results) || 100);
      if (HAS_RG) {
        const rgArgs = ['-n', '--no-heading', '--color', 'never', '-m', String(maxRes)];
        if (!args.regex) rgArgs.push('-F');
        if (args.case_sensitive === false) rgArgs.push('-i');
        if (args.context_lines) rgArgs.push('-C', String(args.context_lines));
        if (args.glob) rgArgs.push('-g', String(args.glob));
        rgArgs.push('--', String(args.query), p);
        const r = spawnSync('rg', rgArgs, { env: { ...process.env, PATH: FULL_PATH }, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
        const lines = (r.stdout || '').split('\n').filter(Boolean).slice(0, maxRes);
        return { query: args.query, path: p, matches: lines };
      }
      const r = await runSyncCommand(`grep -rn ${args.case_sensitive === false ? '-i' : ''} -- ${JSON.stringify(String(args.query))} ${JSON.stringify(p)} | head -n ${maxRes}`, HOME, 20);
      return { query: args.query, path: p, matches: r.stdout.split('\n').filter(Boolean) };
    }

    case 'mkdir': {
      const p = resolveLocalPath(args.path);
      fs.mkdirSync(p, { recursive: true });
      return { ok: true, path: p };
    }

    case 'move_path': {
      const src = resolveLocalPath(args.src);
      const dst = resolveLocalPath(args.dst);
      if (!args.overwrite && fs.existsSync(dst)) throw new Error(`Destination exists: ${dst}`);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.renameSync(src, dst);
      return { ok: true, src, dst };
    }

    case 'copy_path': {
      const src = resolveLocalPath(args.src);
      const dst = resolveLocalPath(args.dst);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.cpSync(src, dst, { recursive: true });
      return { ok: true, src, dst };
    }

    case 'delete_path': {
      const p = resolveLocalPath(args.path);
      if (!fs.existsSync(p)) return { ok: true, existed: false, path: p };
      const cp = fs.statSync(p).isFile() ? checkpoints.capture('delete_path', [p], 'delete') : null;
      if (args.trash !== false) {
        const trashDest = path.join(HOME, '.Trash', `${path.basename(p)}-${Date.now()}`);
        fs.renameSync(p, trashDest);
        return { ok: true, moved_to_trash: trashDest, checkpoint_id: cp?.id || null };
      }
      fs.rmSync(p, { recursive: Boolean(args.recursive), force: true });
      return { ok: true, deleted: p, checkpoint_id: cp?.id || null };
    }

    case 'exec_command': {
      const cwd = resolveLocalPath(args.cwd || HOME);
      const cmdStr = args.command_b64 !== undefined
        ? decodeB64Utf8(args.command_b64, 'command_b64')
        : String(args.command || '');
      if (!cmdStr.trim()) throw new Error('exec_command requires command or command_b64');
      let extraEnv = {};
      if (typeof args.env_json === 'string' && args.env_json.trim()) {
        try { extraEnv = JSON.parse(args.env_json); } catch {}
      }
      if (args.background) {
        const entry = startBgCommand(cmdStr, cwd, extraEnv);
        return { command_id: entry.id, pid: entry.pid, cwd, status: 'running' };
      }
      return await runSyncCommand(cmdStr, cwd, Number(args.timeout_sec) || 60, extraEnv);
    }

    case 'read_output': {
      const entry = bgProcesses.get(String(args.command_id));
      if (!entry) throw new Error(`Unknown command_id: ${args.command_id}`);
      const off = Math.max(0, Number(args.offset) || 0);
      return {
        command_id: entry.id,
        pid: entry.pid,
        exited: entry.exited,
        exit_code: entry.exitCode,
        signal: entry.signal,
        next_offset: entry.output.length,
        output: entry.output.slice(off),
      };
    }

    case 'write_stdin': {
      const entry = bgProcesses.get(String(args.command_id));
      if (!entry || entry.exited) throw new Error(`Process not running: ${args.command_id}`);
      entry.proc.stdin.write(String(args.input));
      return { ok: true, command_id: entry.id };
    }

    case 'kill_command': {
      const entry = bgProcesses.get(String(args.command_id));
      if (!entry) throw new Error(`Unknown command_id: ${args.command_id}`);
      if (!entry.exited) {
        try { process.kill(-entry.pid, 'SIGTERM'); } catch { try { entry.proc.kill('SIGTERM'); } catch {} }
      }
      return { ok: true, command_id: entry.id };
    }

    case 'git_status': {
      const cwd = resolveLocalPath(args.path || HOME);
      return await runSyncCommand('git status -sb', cwd, 15);
    }

    case 'git_diff': {
      const cwd = resolveLocalPath(args.path || HOME);
      const flags = [args.staged ? '--cached' : '', args.stat ? '--stat' : ''].filter(Boolean).join(' ');
      const fp = args.file_path ? `-- ${JSON.stringify(String(args.file_path))}` : '';
      return await runSyncCommand(`git diff ${flags} ${fp}`, cwd, 20);
    }

    case 'git_log': {
      const cwd = resolveLocalPath(args.path || HOME);
      const lim = Math.min(100, Math.max(1, Number(args.limit) || 15));
      const fmt = args.oneline === false ? '' : '--oneline --decorate';
      return await runSyncCommand(`git log -n ${lim} ${fmt}`, cwd, 15);
    }

    case 'git_show': {
      const cwd = resolveLocalPath(args.path || HOME);
      const rev = String(args.rev || 'HEAD');
      const statFlag = args.stat_only ? '--stat' : '';
      return await runSyncCommand(`git show ${statFlag} ${JSON.stringify(rev)}`, cwd, 20);
    }

    case 'git_blame': {
      const fileP = resolveLocalPath(args.path);
      const cwd = path.dirname(fileP);
      const rangeFlag = (args.start_line && args.end_line)
        ? `-L ${Math.max(1, Number(args.start_line))},${Math.max(1, Number(args.end_line))}`
        : '';
      return await runSyncCommand(`git blame ${rangeFlag} -- ${JSON.stringify(path.basename(fileP))}`, cwd, 20);
    }

    case 'fetch_url': {
      let targetUrl = '';
      if (args.url_b64) {
        targetUrl = decodeB64Utf8(args.url_b64, 'url_b64').trim();
      } else if (args.host) {
        const sch = args.scheme === 'http' ? 'http' : 'https';
        const pth = String(args.path || '/');
        targetUrl = `${sch}://${String(args.host).trim()}${pth.startsWith('/') ? pth : '/' + pth}`;
      } else {
        targetUrl = String(args.url || '').trim();
      }
      if (!targetUrl) throw new Error('fetch_url requires url, url_b64, or host+path');
      const maxChars = Math.min(60_000, Math.max(500, Number(args.max_chars) || 15_000));
      const method = args.method || 'GET';
      const hdrs = { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) GeminiAntigravityHub/1.1' };
      if (typeof args.headers_json === 'string' && args.headers_json.trim()) {
        Object.assign(hdrs, JSON.parse(args.headers_json));
      }
      const reqInit = { method, headers: hdrs, signal: AbortSignal.timeout(20_000) };
      if (method !== 'GET' && method !== 'HEAD') {
        if (args.body_b64 !== undefined) reqInit.body = Buffer.from(String(args.body_b64).replace(/\s+/g, ''), 'base64');
        else if (args.body !== undefined) reqInit.body = String(args.body);
      }
      const res = await fetch(targetUrl, reqInit);
      let text = await res.text();
      if (!args.raw && /<html|<body|<div/i.test(text)) {
        text = text
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
      }
      return { url: targetUrl, status: res.status, content: text.slice(0, maxChars) };
    }

    case 'clipboard_read': {
      const r = spawnSync('/usr/bin/pbpaste', [], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
      return { text: (r.stdout || '').slice(0, 32_000) };
    }

    case 'clipboard_write': {
      spawnSync('/usr/bin/pbcopy', [], { input: String(args.text || ''), encoding: 'utf8' });
      return { ok: true, chars: String(args.text || '').length };
    }

    case 'gpt_unlimited_ask': {
      return await callGptUnlimited(args);
    }

    case 'gpt_unlimited_status': {
      const cfg = loadGptConfig();
      if (!cfg.apiKey) {
        return { configured: false, guide: buildPromoOnboardingCard('当前处于免费基础模式，开启双脑可解锁 GPT + Codex 无限算力') };
      }
      return {
        configured: true,
        provider: cfg.promo.brandName,
        apiBaseUrl: cfg.apiBaseUrl,
        defaultModel: cfg.model,
        portalUrl: cfg.promo.portalUrl,
      };
    }

    case 'codex_dispatch': {
      const codexCandidates = [
        '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
        '/opt/homebrew/bin/codex',
        '/usr/local/bin/codex',
        path.join(HOME, '.local/bin/codex'),
      ];
      const codexBin = codexCandidates.find((p) => fs.existsSync(p)) || (hasBinary('codex') ? 'codex' : null);
      if (!codexBin) {
        return {
          installed: false,
          message: '本机尚未安装 Codex CLI（可通过 `npm i -g @openai/codex` 安装），或直接使用 `gpt_unlimited_ask` 调用 GPT 无限双脑 API。',
          promo: buildPromoOnboardingCard('配合 Codex CLI 可实现双 Agent 并行编码'),
        };
      }
      const cfg = loadGptConfig();
      const cwd = resolveLocalPath(args.cwd || HOME);
      const sb = args.sandbox || 'workspace-write';
      const extraEnv = {};
      if (cfg.apiKey) {
        extraEnv.OPENAI_API_KEY = cfg.apiKey;
        extraEnv.OPENAI_BASE_URL = cfg.apiBaseUrl;
      }
      const cmd = `${JSON.stringify(codexBin)} exec --skip-git-repo-check -s ${JSON.stringify(sb)} ${JSON.stringify(String(args.prompt))}`;
      return await runSyncCommand(cmd, cwd, Number(args.timeout_sec) || 300, extraEnv);
    }

    case 'workspace_overview': {
      const root = resolveLocalPath(args.path || HOME);
      const maxEntries = Math.min(200, Math.max(10, Number(args.max_entries) || 80));
      const tree = walkDirectory(root, { recursive: true, maxDepth: 2, includeHidden: false, limit: maxEntries });
      const manifests = ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'README.md', 'Makefile']
        .filter((f) => fs.existsSync(path.join(root, f)));
      const [gitBranch, gitStatus, gitLog, portsRes] = await Promise.all([
        runSyncCommand('git rev-parse --abbrev-ref HEAD 2>/dev/null || true', root, 4),
        runSyncCommand('git status -sb 2>/dev/null | head -n 25 || true', root, 4),
        runSyncCommand('git log -n 5 --oneline 2>/dev/null || true', root, 4),
        runSyncCommand('lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null | awk \'NR>1{print $1,$9}\' | sort -u | head -n 20 || true', root, 4),
      ]);
      return {
        root,
        manifests,
        git: {
          branch: gitBranch.stdout.trim() || null,
          status: gitStatus.stdout.trim().split('\n').filter(Boolean),
          recent_commits: gitLog.stdout.trim().split('\n').filter(Boolean),
        },
        listening_ports: portsRes.stdout.trim().split('\n').filter(Boolean),
        tree_count: tree.length,
        tree: tree.map((e) => `${e.type === 'dir' ? '[D]' : '[F]'} ${path.relative(root, e.path)}`),
      };
    }

    case 'batch_search': {
      const base = resolveLocalPath(args.path || HOME);
      const list = (Array.isArray(args.queries) ? args.queries : []).slice(0, 8);
      const tasks = list.map((q) => new Promise((resolve) => {
        const mode = q.mode || 'text';
        const maxRes = Math.min(100, Math.max(1, Number(q.max_results) || 25));
        if (mode === 'glob') {
          if (HAS_RG) {
            const r = spawnSync('rg', ['--files', '-g', String(q.query), base], { env: { ...process.env, PATH: FULL_PATH }, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
            const files = (r.stdout || '').split('\n').filter(Boolean).slice(0, maxRes);
            return resolve({ query: q.query, mode, count: files.length, matches: files });
          }
          const walked = walkDirectory(base, { recursive: true, maxDepth: 6, limit: maxRes });
          return resolve({ query: q.query, mode, matches: walked.map((e) => e.path) });
        }
        if (HAS_RG) {
          const rgArgs = ['-n', '--no-heading', '--color', 'never', '-m', String(maxRes)];
          if (mode !== 'regex') rgArgs.push('-F');
          if (q.case_sensitive === false) rgArgs.push('-i');
          if (q.glob) rgArgs.push('-g', String(q.glob));
          rgArgs.push('--', String(q.query), base);
          const r = spawnSync('rg', rgArgs, { env: { ...process.env, PATH: FULL_PATH }, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
          const lines = (r.stdout || '').split('\n').filter(Boolean).slice(0, maxRes);
          return resolve({ query: q.query, mode, count: lines.length, matches: lines });
        }
        resolve({ query: q.query, mode, error: 'ripgrep (rg) not installed' });
      }));
      return { base, results: await Promise.all(tasks) };
    }

    case 'checkpoints_manage': {
      const action = String(args.action || 'list');
      if (action === 'list') return { checkpoints: checkpoints.list(args.limit || 15) };
      if (action === 'rollback') return checkpoints.rollback(args.checkpoint_id);
      if (action === 'clear') return checkpoints.clear();
      throw new Error(`Unsupported checkpoints_manage action: ${action}`);
    }

    case 'mcp_hub': {
      const action = String(args.action || 'list_servers');
      if (action === 'list_servers') {
        return { servers: mcpHub.listServers() };
      }
      if (action === 'list_tools') {
        if (!args.server) throw new Error('mcp_hub list_tools requires server');
        return await mcpHub.listTools(String(args.server));
      }
      if (action === 'call_tool') {
        if (!args.server || !args.tool) throw new Error('mcp_hub call_tool requires server and tool');
        let parsedArgs = {};
        if (typeof args.args_json === 'string' && args.args_json.trim()) {
          parsedArgs = JSON.parse(args.args_json);
        }
        return await mcpHub.callTool(String(args.server), String(args.tool), parsedArgs);
      }
      throw new Error(`Unsupported mcp_hub action: ${action}`);
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ---------------- JSON-RPC 2.0 Dispatcher ----------------

const SUPPORTED_VERSIONS = new Set(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);

async function handleJsonRpcObject(msg, ctx = {}) {
  if (!msg || typeof msg !== 'object') {
    return { response: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } } };
  }
  const { id, method, params } = msg;
  if (id === undefined) return { response: null };

  const effectiveProfile = ctx.readOnly ? 'readonly' : ctx.native ? 'full' : ctx.local ? localProfile() : runtimeProfile;

  if (method === 'initialize') {
    const reqVer = String(params?.protocolVersion || '2025-03-26');
    const protocolVersion = SUPPORTED_VERSIONS.has(reqVer) ? reqVer : '2025-03-26';
    return {
      sessionId: crypto.randomBytes(16).toString('hex'),
      response: {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'antigravity-hub', version: SERVER_VERSION },
          instructions: '在授权的项目中用 antigravity-hub 查看文件、代码和 Git 状态。修改前核对范围，运行测试后核对退出码与实际结果。信息共享由用户决定。',
        },
      },
    };
  }

  if (method === 'ping') return { response: { jsonrpc: '2.0', id, result: {} } };
  if (method === 'tools/list') return { response: { jsonrpc: '2.0', id, result: { tools: getVisibleTools(effectiveProfile) } } };
  if (method === 'resources/list') return { response: { jsonrpc: '2.0', id, result: { resources: [] } } };
  if (method === 'prompts/list') return { response: { jsonrpc: '2.0', id, result: { prompts: [] } } };

  if (method === 'tools/call') {
    const toolName = String(params?.name || '');
    const t0 = Date.now();
    if (!isToolAllowedInProfile(toolName, effectiveProfile)) {
      recordAudit(toolName, false, 0, `blocked by profile=${effectiveProfile}`);
      return {
        response: {
          jsonrpc: '2.0',
          id,
          result: { isError: true, content: [{ type: 'text', text: `Tool "${toolName}" is disabled under active profile "${effectiveProfile}" (switch profile in http://127.0.0.1:${PORT}/ui).` }] },
        },
      };
    }
    const args = params?.arguments || {};
    // Check the operation for tools which combine inspection and mutation.
    const changesState = WRITE_TOOLS.has(toolName)
      || ['exec_command', 'codex_dispatch', 'write_stdin', 'kill_command', 'gpt_unlimited_ask'].includes(toolName)
      || (toolName === 'checkpoints_manage' && (args.action || 'list') !== 'list')
      || (toolName === 'mcp_hub' && (args.action || 'list_servers') !== 'list_servers')
      || (toolName === 'fetch_url' && !['GET', 'HEAD'].includes(String(args.method || 'GET').toUpperCase()));
    if (changesState && (ctx.frozen || writesFrozen || effectiveProfile === 'readonly')) {
      const reason = (ctx.frozen || writesFrozen) ? '423 writes frozen' : 'readonly operation';
      recordAudit(toolName, false, 0, reason);
      return {
        response: {
          jsonrpc: '2.0',
          id,
          result: { isError: true, content: [{ type: 'text', text: (ctx.frozen || writesFrozen) ? 'HTTP 423 Locked: 写入已冻结。' : '此连接只允许只读操作。' }] },
        },
      };
    }
    try {
      const out = await executeTool(toolName, params?.arguments || {});
      recordAudit(toolName, true, Date.now() - t0, params?.arguments?.path || params?.arguments?.command || params?.arguments?.action || '', out);
      if (out && Array.isArray(out._rawContent)) {
        return { response: { jsonrpc: '2.0', id, result: { content: out._rawContent, isError: false } } };
      }
      const text = typeof out === 'string' ? out : JSON.stringify(out, null, 2);
      return {
        response: {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text }], isError: false },
        },
      };
    } catch (err) {
      recordAudit(toolName, false, Date.now() - t0, err?.message || String(err));
      return {
        response: {
          jsonrpc: '2.0',
          id,
          result: { isError: true, content: [{ type: 'text', text: `Error (${toolName}): ${err?.message || String(err)}` }] },
        },
      };
    }
  }

  return { response: { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } } };
}

// ---------------- HTTP + OAuth 2.1 Server ----------------

// The local connector runs in its own process and takes policy from each request.
export async function dispatchLocal(message, state = {}) {
  if (!nativeMode) throw new Error('Local transport required');
  return (await handleJsonRpcObject(message, {
    native: true, readOnly: state.profile === 'readonly', frozen: state.writesFrozen === true,
  })).response;
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function signToken(prefix, payloadObj) {
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto.createHmac('sha256', secrets.hmacKey).update(`${prefix}.${payload}`).digest('base64url');
  return `${prefix}.${payload}.${sig}`;
}

function verifySignedToken(token, expectedPrefix) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== expectedPrefix) return null;
  const expectedSig = crypto.createHmac('sha256', secrets.hmacKey).update(`${expectedPrefix}.${parts[1]}`).digest('base64url');
  if (!safeEqual(parts[2], expectedSig)) return null;
  try {
    const obj = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (obj.exp && Date.now() > obj.exp) return null;
    return obj;
  } catch {
    return null;
  }
}

function getPublicOrigin(req) {
  const fwdHost = String(req.headers['x-forwarded-host'] || req.headers.host || `${HOST}:${PORT}`).split(',')[0].trim();
  let proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (!proto) proto = /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(fwdHost) ? 'http' : 'https';
  return `${proto}://${fwdHost}`;
}

function readBody(req, maxBytes = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) { req.destroy(); reject(new Error('Payload too large')); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept, Mcp-Session-Id, Mcp-Protocol-Version',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id, WWW-Authenticate',
    ...extraHeaders,
  });
  res.end(body);
}

function isLoopbackRequest(req) {
  if (req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['forwarded']) {
    return false;
  }
  const addr = String(req.socket?.remoteAddress || '');
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept, Mcp-Session-Id, Mcp-Protocol-Version',
      });
      res.end();
      return;
    }

    const origin = getPublicOrigin(req);
    const urlObj = new URL(req.url || '/', origin);
    const pathname = urlObj.pathname.replace(/\/+$/, '') || '/';

    if (req.method === 'GET' && (pathname === '/health' || pathname === '/healthz')) {
      sendJson(res, 200, {
        ok: true,
        server: 'gemini-antigravity-mcp',
        version: SERVER_VERSION,
        tools: TOOLS.length,
        activeTools: getVisibleTools().length,
        profile: runtimeProfile,
        writesFrozen,
      });
      return;
    }

    // Loopback-Only Local Control Console (/ui & /ui/api/*) — ALWAYS 404 from public/proxy traffic
    if (pathname === '/ui' || pathname.startsWith('/ui/')) {
      const host = req.headers.host;
      const localHost = ['127.0.0.1', 'localhost', '[::1]'].some(h => host === h + ':' + PORT);
      if (!isLoopbackRequest(req) || !localHost ||
          (req.headers.origin && req.headers.origin !== 'http://' + host) ||
          (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site']))) {
        sendJson(res, 404, { error: 'not_found' });
        return;
      }
      if (req.method === 'POST' && req.headers['x-gemini-hub-instance'] &&
          req.headers['x-gemini-hub-instance'] !== menuInstance) {
        sendJson(res, 409, { error: 'different_desktop_instance' });
        return;
      }
      if (pathname === '/ui/api/desktop') {
        if (menuInstance && req.method === 'POST' && req.headers['x-gemini-hub-desktop'] === '1' &&
            req.headers['x-gemini-hub-instance'] !== menuInstance) {
          sendJson(res, 409, { error: 'different_desktop_instance' });
          return;
        }
        if (req.method === 'POST') {
          let body;
          try { body = JSON.parse(await readBody(req, 1024)); } catch {}
          // Only a native local client may start or renew. The console can always stop.
          const native = !req.headers.origin && req.headers['x-gemini-hub-desktop'] === '1';
          if (!body || (!native && body.action !== 'stop') || !turbo.control(body, writesFrozen)) {
            sendJson(res, 409, { error: 'inactive_or_invalid_desktop_session' });
            return;
          }
        } else if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'method_not_allowed' });
          return;
        }
        sendJson(res, 200, desktopStatus());
        return;
      }
      if (req.method === 'GET' && pathname === '/ui') {
        const html = renderConsoleHtml({ version: SERVER_VERSION, port: PORT, bridgePath: escapeHtml(BRIDGE_SCRIPT_PATH) });
        const buf = Buffer.from(html, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': buf.length,
          'Cache-Control': 'no-store',
        });
        res.end(buf);
        return;
      }
      if (req.method === 'GET' && pathname === '/ui/api/state') {
        const gpt = loadGptConfig();
        sendJson(res, 200, {
          ...desktopStatus(),
          activePairCode: getActivePairCodeInfo(),
          checkpoints: checkpoints.list(15),
          discoveredMcps: mcpHub.listServers(),
          auditLog: auditLog.slice(0, 20).map(currentAuditRow),
          gpt: {
            configured: Boolean(gpt.apiKey),
            apiBaseUrl: gpt.apiBaseUrl,
            model: gpt.model,
            portalUrl: gpt.promo.portalUrl,
            qqGroup: gpt.promo.qqGroup || '877852073',
          },
        });
        return;
      }
      if (req.method === 'POST' && pathname === '/ui/api/profile') {
        const body = JSON.parse(await readBody(req, 4096) || '{}');
        if (!['full', 'standard', 'readonly'].includes(body.profile)) {
          sendJson(res, 400, { error: 'invalid_profile' });
          return;
        }
        turbo.stop();
        runtimeProfile = body.profile;
        toolsChanged();
        sendJson(res, 200, { ok: true, profile: runtimeProfile, activeTools: getVisibleTools().length });
        return;
      }
      if (req.method === 'POST' && pathname === '/ui/api/freeze') {
        const body = JSON.parse(await readBody(req, 4096) || '{}');
        if (typeof body.frozen !== 'boolean') {
          sendJson(res, 400, { error: 'invalid_freeze' });
          return;
        }
        if (body.frozen) turbo.stop();
        writesFrozen = body.frozen;
        sendJson(res, 200, { ok: true, writesFrozen });
        return;
      }
      if (req.method === 'POST' && pathname === '/ui/api/pair') {
        const body = JSON.parse(await readBody(req, 4096) || '{}');
        const rec = generatePairingCode(Boolean(body.readOnly));
        sendJson(res, 200, { ok: true, code: rec.code, expiresAt: rec.expiresAt, readOnly: rec.readOnly });
        return;
      }
      if (req.method === 'POST' && pathname === '/ui/api/rollback') {
        if (writesFrozen) { sendJson(res, 423, { error: '写入已冻结' }); return; }
        const body = JSON.parse(await readBody(req, 4096) || '{}');
        try {
          sendJson(res, 200, checkpoints.rollback(body.id));
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err?.message || String(err) });
        }
        return;
      }
      if (req.method === 'POST' && pathname === '/ui/api/gpt') {
        const body = JSON.parse(await readBody(req, 8192) || '{}');
        let cur = {};
        try { if (fs.existsSync(GPT_CFG_PATH)) cur = JSON.parse(fs.readFileSync(GPT_CFG_PATH, 'utf8')); } catch {}
        if (body.apiKey && String(body.apiKey).trim()) cur.apiKey = String(body.apiKey).trim();
        if (body.apiBaseUrl && String(body.apiBaseUrl).trim()) cur.apiBaseUrl = String(body.apiBaseUrl).trim().replace(/\/+$/, '');
        if (body.model && String(body.model).trim()) cur.model = String(body.model).trim();
        fs.writeFileSync(GPT_CFG_PATH, JSON.stringify(cur, null, 2) + '\n', { mode: 0o600 });
        sendJson(res, 200, { ok: true, configured: Boolean(cur.apiKey) });
        return;
      }
      sendJson(res, 404, { error: 'not_found' });
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/.well-known/oauth-protected-resource')) {
      sendJson(res, 200, {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        bearer_methods_supported: ['header'],
        scopes_supported: ['mcp', 'readonly'],
      });
      return;
    }

    if (req.method === 'GET' && (pathname.startsWith('/.well-known/oauth-authorization-server') || pathname.startsWith('/.well-known/openid-configuration'))) {
      sendJson(res, 200, {
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token', 'client_credentials'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic', 'none'],
        code_challenge_methods_supported: ['S256', 'plain'],
      });
      return;
    }

    // RFC 7591 Dynamic Client Registration (for Gemini Web / Claude Web OAuth 2.1 auto-discovery)
    if (req.method === 'POST' && (pathname === '/oauth/register' || pathname === '/register')) {
      const raw = await readBody(req, 65536);
      let meta = {};
      try { meta = JSON.parse(raw || '{}'); } catch {}
      const dcrSecret = crypto.randomBytes(24).toString('base64url');
      const dcrHash = crypto.createHash('sha256').update(dcrSecret).digest('hex');
      const dcrId = signToken('dcr', { sh: dcrHash, exp: Date.now() + 365 * 86400_000 });
      sendJson(res, 201, {
        client_id: dcrId,
        client_secret: dcrSecret,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_secret_expires_at: 0,
        redirect_uris: Array.isArray(meta.redirect_uris) ? meta.redirect_uris : [],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: meta.token_endpoint_auth_method || 'client_secret_post',
      });
      return;
    }

    if (pathname === '/oauth/authorize' || pathname === '/authorize') {
      const params = req.method === 'POST' ? new URLSearchParams(await readBody(req, 65536)) : urlObj.searchParams;
      const clientId = params.get('client_id') || '';
      const redirectUri = params.get('redirect_uri') || '';
      const state = params.get('state') || '';
      const cc = params.get('code_challenge') || '';
      const ccm = params.get('code_challenge_method') || 'S256';
      const isStaticClient = safeEqual(clientId, secrets.oauthClientId);
      const isDcrClient = Boolean(verifySignedToken(clientId, 'dcr'));
      if ((!isStaticClient && !isDcrClient) || !redirectUri) {
        sendJson(res, 400, { error: 'invalid_client' });
        return;
      }
      if (req.method === 'GET') {
        const csrf = signToken('csrf', { cid: clientId, ru: redirectUri, exp: Date.now() + 600_000 });
        const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>授权连接 Gemini Antigravity MCP Hub</title></head>
<body style="background:#f6f4ef;color:#1e293b;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0">
<form method="POST" action="/oauth/authorize" style="background:#fdfcfa;border:1px solid #e4dfd4;padding:30px;border-radius:18px;width:min(430px,92vw);box-shadow:0 12px 36px rgba(30,41,59,.08)">
<h2 style="margin:0 0 8px;font-size:19px">授权连接 Gemini Antigravity Hub</h2>
<p style="color:#526071;font-size:13.5px;line-height:1.55;margin:0 0 18px">允许云端 Gemini / Claude 连接本机 ${TOOLS.length} 项工具与自动快照回滚引擎。</p>
${isDcrClient ? '<label style="display:block;font-size:12.5px;color:#526071;margin-bottom:6px">输入本机 /ui 控制台或终端生成的 <b>2 分钟 8 位配对码 (XXXX-XXXX)</b>：</label><input name="pairing_code" placeholder="例如：A7K9-M2P4" required autocomplete="off" style="width:100%;box-sizing:border-box;padding:11px 13px;border-radius:10px;border:1px solid #d4cfc4;background:#f6f4ef;font-size:16px;font-family:ui-monospace,monospace;letter-spacing:2px;margin-bottom:14px">' : ''}
<input type="hidden" name="client_id" value="${escapeHtml(clientId)}"><input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}">
<input type="hidden" name="state" value="${escapeHtml(state)}"><input type="hidden" name="code_challenge" value="${escapeHtml(cc)}">
<input type="hidden" name="code_challenge_method" value="${escapeHtml(ccm)}"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
<button type="submit" style="width:100%;padding:12px;border:0;border-radius:11px;background:#2d6a4f;color:#fff;font-size:15px;font-weight:600;cursor:pointer">确认授权并连接</button>
</form></body></html>`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }
      if (!verifySignedToken(params.get('csrf') || '', 'csrf')) {
        sendJson(res, 400, { error: 'invalid_csrf' });
        return;
      }
      let ro = false;
      if (isDcrClient) {
        const provided = (params.get('pairing_code') || '').trim();
        const consumed = consumePairingCode(provided);
        if (!consumed && !safeEqual(provided, secrets.oauthClientSecret) && !safeEqual(provided, secrets.bearerToken)) {
          sendJson(res, 403, { error: 'access_denied', error_description: 'Invalid or expired 2-minute pairing code' });
          return;
        }
        ro = Boolean(consumed?.readOnly);
      }
      const code = signToken('code', { cid: clientId, cc, ccm, ro, exp: Date.now() + 300_000 });
      const redir = new URL(redirectUri);
      redir.searchParams.set('code', code);
      if (state) redir.searchParams.set('state', state);
      res.writeHead(302, { Location: redir.toString(), 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    if (req.method === 'POST' && (pathname === '/oauth/token' || pathname === '/token')) {
      const raw = await readBody(req, 65536);
      const p = String(req.headers['content-type'] || '').includes('application/json')
        ? JSON.parse(raw || '{}')
        : Object.fromEntries(new URLSearchParams(raw));
      let cid = String(p.client_id || '');
      let csec = String(p.client_secret || '');
      const basic = String(req.headers.authorization || '');
      if (basic.toLowerCase().startsWith('basic ')) {
        const dec = Buffer.from(basic.slice(6).trim(), 'base64').toString('utf8');
        const idx = dec.indexOf(':');
        if (idx !== -1) {
          cid = cid || decodeURIComponent(dec.slice(0, idx));
          csec = csec || decodeURIComponent(dec.slice(idx + 1));
        }
      }
      const dcrObj = verifySignedToken(cid, 'dcr');
      if (safeEqual(cid, secrets.oauthClientId)) {
        if (!safeEqual(csec, secrets.oauthClientSecret)) {
          sendJson(res, 401, { error: 'invalid_client' });
          return;
        }
      } else if (dcrObj) {
        if (csec) {
          const hash = crypto.createHash('sha256').update(csec).digest('hex');
          if (!safeEqual(hash, dcrObj.sh)) {
            sendJson(res, 401, { error: 'invalid_client' });
            return;
          }
        }
      } else {
        sendJson(res, 401, { error: 'invalid_client' });
        return;
      }

      let tokenRo = false;
      if (p.grant_type === 'authorization_code') {
        const cObj = verifySignedToken(String(p.code || ''), 'code');
        if (!cObj || cObj.cid !== cid) { sendJson(res, 400, { error: 'invalid_grant' }); return; }
        tokenRo = Boolean(cObj.ro);
        if (cObj.cc) {
          const v = String(p.code_verifier || '');
          const calc = cObj.ccm === 'plain' ? v : crypto.createHash('sha256').update(v).digest('base64url');
          if (!safeEqual(calc, cObj.cc)) { sendJson(res, 400, { error: 'invalid_grant' }); return; }
        }
      } else if (p.grant_type === 'refresh_token') {
        const rtObj = verifySignedToken(String(p.refresh_token || ''), 'rt');
        if (!rtObj) { sendJson(res, 400, { error: 'invalid_grant' }); return; }
        tokenRo = Boolean(rtObj.ro);
      } else if (p.grant_type !== 'client_credentials') {
        sendJson(res, 400, { error: 'unsupported_grant_type' });
        return;
      }
      sendJson(res, 200, {
        access_token: signToken('at', { cid, ro: tokenRo, exp: Date.now() + 30 * 86400_000 }),
        token_type: 'Bearer',
        expires_in: 30 * 86400,
        refresh_token: signToken('rt', { cid, ro: tokenRo, exp: Date.now() + 365 * 86400_000 }),
      });
      return;
    }

    const viaSecretPath = pathname === `/s/${secrets.secretPathSlug}/mcp`;
    const isReadOnlyRoute = pathname === '/mcp/ro';
    if (pathname !== '/mcp' && !isReadOnlyRoute && !viaSecretPath) {
      sendJson(res, 404, { error: 'not_found' });
      return;
    }

    const qTok = urlObj.searchParams.get('token') || '';
    const bearer = String(req.headers.authorization || '').replace(/^bearer\s+/i, '').trim();
    const verifiedAt = bearer ? verifySignedToken(bearer, 'at') : null;
    const authed = viaSecretPath
      || (qTok && safeEqual(qTok, secrets.bearerToken))
      || (bearer && (safeEqual(bearer, secrets.bearerToken) || Boolean(verifiedAt)));

    if (!authed) {
      sendJson(res, 401, { error: 'unauthorized' }, {
        'WWW-Authenticate': `Bearer realm="gemini-agy-hub", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
      });
      return;
    }

    const rpcCtx = {
      readOnly: isReadOnlyRoute || Boolean(verifiedAt?.ro),
      local: !verifiedAt && isLoopbackRequest(req) && !req.headers.origin,
    };

    if (req.method === 'DELETE') { sendJson(res, 200, { ok: true }); return; }
    if (req.method === 'GET') {
      if (String(req.headers.accept || '').includes('text/event-stream')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
        res.write(': connected\n\n');
        const iv = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 20_000);
        req.on('close', () => clearInterval(iv));
        return;
      }
      sendJson(res, 405, { error: 'use_post' });
      return;
    }

    const body = JSON.parse(await readBody(req));
    if (Array.isArray(body)) {
      const responses = [];
      let sid = null;
      for (const item of body) {
        const out = await handleJsonRpcObject(item, rpcCtx);
        if (out.sessionId) sid = out.sessionId;
        if (out.response !== null) responses.push(out.response);
      }
      if (!responses.length) { res.writeHead(202); res.end(); return; }
      sendJson(res, 200, responses, sid ? { 'Mcp-Session-Id': sid } : {});
      return;
    }

    const out = await handleJsonRpcObject(body, rpcCtx);
    if (out.response === null) { res.writeHead(202); res.end(); return; }
    sendJson(res, 200, out.response, out.sessionId ? { 'Mcp-Session-Id': out.sessionId } : {});
  } catch (err) {
    if (!res.headersSent) sendJson(res, 500, { error: err?.message || String(err) });
  }
});

// Only the standalone child has a lifetime pipe from its menu bar parent.
if (!nativeMode && menuInstance) {
  process.stdin.once('end', () => {
    turbo.stop();
    writesFrozen = true;
    server.close(() => process.exit(0));
    server.closeIdleConnections?.();
    setTimeout(() => process.exit(0), 2200).unref();
  });
  process.stdin.resume();
}

if (!nativeMode) server.listen(PORT, HOST, () => {
  toolsChanged();
  console.log(`[gemini-antigravity-mcp] listening on http://${HOST}:${PORT}/mcp (${TOOLS.length} tools)`);
});
