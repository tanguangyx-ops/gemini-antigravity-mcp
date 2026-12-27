#!/usr/bin/env node
// Local authenticated HTTP bridge. Send an RPC at most once.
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
const SECRETS_PATH = path.join(DATA_DIR, 'secrets.json');
const PORT = Number(process.env.GEMINI_AGY_PORT || 28795);

function ensureSecretsAndDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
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
let autostartAttempted = false;

function tryAutostartLocalServer() {
  if (autostartAttempted || process.env.GEMINI_AGY_MENU_BRIDGE === '1') return;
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

// The desktop app can switch profiles while a stdio client's connection stays open.
let initialized = false;
let watching = false;
function sendResult(raw, response) {
  if (!response) return;
  if (!watching) {
    const request = JSON.parse(raw);
    if (request.method === 'initialize') {
      const reply = JSON.parse(response);
      if (reply.result?.capabilities?.tools) {
        fs.watchFile(path.join(DATA_DIR, 'tools-revision'), { persistent: false, interval: 200 }, () => {
          if (initialized && !closed) {
            process.stdout.write('{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n');
          }
        });
        watching = true;
        reply.result.capabilities.tools.listChanged = true;
        response = JSON.stringify(reply);
      }
    }
  }
  process.stdout.write(response + '\n');
}

async function forward(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  if (watching && !initialized && JSON.parse(trimmed).method === 'notifications/initialized') initialized = true;
  try {
    sendResult(trimmed, await sendHttp(trimmed));
  } catch (err) {
    if (err.code !== 'ECONNREFUSED' || JSON.parse(trimmed).method !== 'initialize') throw err;
    tryAutostartLocalServer();
    await sleep(350);
    sendResult(trimmed, await sendHttp(trimmed));
  }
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
