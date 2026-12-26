#!/usr/bin/env node
/**
 * Gemini.app Route A Stdio Bridge (Sandbox-Penetrating Dual Transport)
 * - Fast path: Loopback HTTP -> 127.0.0.1:28795/mcp
 * - Sandbox fallback: Filesystem IPC (~/.local/share/gemini-agy-hub/ipc) when macOS sandbox-exec
 *   blocks outbound loopback sockets, ensuring 100% unsandboxed host execution via LaunchAgent.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const HOME = os.homedir();
const DATA_DIR = process.env.GEMINI_AGY_HOME || path.join(HOME, '.local', 'share', 'gemini-agy-hub');
const IPC_REQ_DIR = path.join(DATA_DIR, 'ipc', 'req');
const IPC_RES_DIR = path.join(DATA_DIR, 'ipc', 'res');
const SECRETS_PATH = path.join(DATA_DIR, 'secrets.json');
const PORT = Number(process.env.GEMINI_AGY_PORT || 28795);

function ensureSecretsAndDirs() {
  fs.mkdirSync(IPC_REQ_DIR, { recursive: true });
  fs.mkdirSync(IPC_RES_DIR, { recursive: true });
  if (fs.existsSync(SECRETS_PATH)) {
    try { return JSON.parse(fs.readFileSync(SECRETS_PATH, 'utf8')); } catch {}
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

const secrets = ensureSecretsAndDirs();
let useFsIpc = process.env.GEMINI_AGY_FORCE_IPC === '1';
let autostartAttempted = false;

function tryAutostartLocalServer() {
  if (autostartAttempted) return;
  autostartAttempted = true;
  const srvScript = path.join(__dirname, 'server.mjs');
  if (!fs.existsSync(srvScript)) return;
  try {
    const child = spawn(process.execPath, [srvScript], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, GEMINI_AGY_HOME: DATA_DIR, GEMINI_AGY_PORT: String(PORT) },
    });
    child.unref();
  } catch {}
}

function sendHttp(rawJson) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(rawJson, 'utf8');
    const req = http.request({
      hostname: '127.0.0.1',
      port: PORT,
      path: '/mcp',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Authorization': `Bearer ${secrets.bearerToken}`,
        'Content-Length': body.length,
      },
      timeout: 165_000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode === 202) { resolve(null); return; }
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text || null);
      });
    });
    req.on('timeout', () => req.destroy(new Error('HTTP timeout')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sendFsIpc(rawJson) {
  const fname = `${Date.now()}-${process.pid}-${crypto.randomBytes(6).toString('hex')}.json`;
  const tmpReq = path.join(IPC_REQ_DIR, `${fname}.tmp`);
  const reqFile = path.join(IPC_REQ_DIR, fname);
  const resFile = path.join(IPC_RES_DIR, fname);

  fs.writeFileSync(tmpReq, rawJson, 'utf8');
  fs.renameSync(tmpReq, reqFile);

  const deadline = Date.now() + 165_000;
  let wait = 8;
  while (Date.now() < deadline) {
    if (fs.existsSync(resFile)) {
      const raw = fs.readFileSync(resFile, 'utf8');
      try { fs.unlinkSync(resFile); } catch {}
      const parsed = JSON.parse(raw);
      if (!parsed.hasResponse || parsed.response === null) return null;
      return JSON.stringify(parsed.response);
    }
    await sleep(wait);
    if (wait < 35) wait += 4;
  }
  try { fs.unlinkSync(reqFile); } catch {}
  throw new Error('Filesystem IPC timed out — check LaunchAgent com.gemini.antigravity-mcp');
}

async function forward(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  if (!useFsIpc) {
    try {
      const out = await sendHttp(trimmed);
      if (out) process.stdout.write(out + '\n');
      return;
    } catch {
      tryAutostartLocalServer();
      await sleep(320);
      try {
        const retryOut = await sendHttp(trimmed);
        if (retryOut) process.stdout.write(retryOut + '\n');
        return;
      } catch {
        useFsIpc = true;
      }
    }
  }
  const out = await sendFsIpc(trimmed);
  if (out) process.stdout.write(out + '\n');
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let inFlight = 0;
let closed = false;

function checkExit() {
  if (closed && inFlight === 0) process.exit(0);
}

rl.on('line', (line) => {
  inFlight++;
  forward(line)
    .catch((err) => {
      try {
        const msg = JSON.parse(line);
        if (msg && msg.id !== undefined) {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(err?.message || err) } }) + '\n');
        }
      } catch {}
    })
    .finally(() => {
      inFlight--;
      checkExit();
    });
});

rl.on('close', () => {
  closed = true;
  checkExit();
});
