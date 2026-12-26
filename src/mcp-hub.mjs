/**
 * Built-in Local MCP Hub Aggregator
 * Auto-discovers local stdio MCP servers from Antigravity, Claude, Cursor, Codex, OpenCode & VS Code
 * and exposes them behind a compact catalog router (48KB truncation cap) so mounting external MCPs
 * never bloats Gemini's RegisterDevice tool schema limit.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

const HOME = os.homedir();
const FULL_PATH = `/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:${HOME}/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin`;
const SELF_BLOCKLIST = new Set([
  'antigravity-hub',
  'gemini-antigravity-mcp',
  'gemini-app',
  'geminidock',
]);
const MAX_OUTPUT_BYTES = 48 * 1024;

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function parseCodexTomlMcp(filePath) {
  const found = {};
  try {
    if (!fs.existsSync(filePath)) return found;
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    let cur = null;
    for (const raw of lines) {
      const line = raw.trim();
      const hdr = line.match(/^\[mcp_servers\.([A-Za-z0-9_.-]+)\]$/);
      if (hdr) {
        cur = hdr[1];
        found[cur] = { args: [] };
        continue;
      }
      if (line.startsWith('[')) {
        cur = null;
        continue;
      }
      if (!cur) continue;
      const cmdM = line.match(/^command\s*=\s*"([^"]+)"/);
      if (cmdM) found[cur].command = cmdM[1];
      const enM = line.match(/^enabled\s*=\s*(true|false)/);
      if (enM && enM[1] === 'false') found[cur].disabled = true;
      const argsM = line.match(/^args\s*=\s*(\[[^\]]*\])/);
      if (argsM) {
        try { found[cur].args = JSON.parse(argsM[1]); } catch {}
      }
    }
  } catch {}
  return found;
}

function isSelfCommand(name, command, args = []) {
  const lowName = String(name || '').toLowerCase();
  if (SELF_BLOCKLIST.has(lowName)) return true;
  const joined = `${command || ''} ${(args || []).join(' ')}`.toLowerCase();
  return joined.includes('gemini-agy-hub')
    || joined.includes('gemini-antigravity-mcp')
    || joined.includes('agy-mcp-hub')
    || joined.includes('geminidock/mcp_server.py');
}

export function discoverLocalMcpServers() {
  const discovered = new Map();

  const addServer = (source, rawName, spec) => {
    if (!spec || spec.disabled || !spec.command) return;
    if (isSelfCommand(rawName, spec.command, spec.args)) return;
    const key = String(rawName).trim();
    if (!key || discovered.has(key)) return;
    discovered.set(key, {
      name: key,
      source,
      command: String(spec.command),
      args: Array.isArray(spec.args) ? spec.args.map(String) : [],
      env: spec.env && typeof spec.env === 'object' ? spec.env : {},
      cwd: typeof spec.cwd === 'string' && spec.cwd ? spec.cwd : HOME,
    });
  };

  // 1. Standard mcpServers JSON files
  const jsonSources = [
    ['antigravity', path.join(HOME, '.gemini', 'config', 'mcp_config.json')],
    ['cursor', path.join(HOME, '.cursor', 'mcp.json')],
    ['claude', path.join(HOME, '.claude.json')],
    ['claude-desktop', path.join(HOME, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')],
  ];
  for (const [src, fp] of jsonSources) {
    const data = readJsonSafe(fp);
    if (data && data.mcpServers && typeof data.mcpServers === 'object') {
      for (const [name, cfg] of Object.entries(data.mcpServers)) {
        addServer(src, name, cfg);
      }
    }
  }

  // 2. OpenCode config
  const oc = readJsonSafe(path.join(HOME, '.config', 'opencode', 'opencode.json'));
  const ocServers = oc?.mcp?.servers;
  if (ocServers && typeof ocServers === 'object') {
    for (const [name, cfg] of Object.entries(ocServers)) {
      if (cfg?.type === 'local' && Array.isArray(cfg.command) && cfg.command.length > 0) {
        addServer('opencode', name, {
          command: cfg.command[0],
          args: cfg.command.slice(1),
          env: cfg.environment || {},
          cwd: cfg.cwd || HOME,
        });
      }
    }
  }

  // 3. Antigravity plugins
  const pluginsDir = path.join(HOME, '.gemini', 'config', 'plugins');
  if (fs.existsSync(pluginsDir)) {
    try {
      for (const ent of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const pRoot = path.join(pluginsDir, ent.name);
        const mc = readJsonSafe(path.join(pRoot, 'mcp_config.json'));
        if (mc?.mcpServers && typeof mc.mcpServers === 'object') {
          for (const [name, cfg] of Object.entries(mc.mcpServers)) {
            const resolvedArgs = (cfg.args || []).map((a) => String(a).replace(/\$\{PLUGIN_ROOT\}/g, pRoot));
            const resolvedCmd = String(cfg.command || '').replace(/\$\{PLUGIN_ROOT\}/g, pRoot);
            addServer(`plugin:${ent.name}`, name, { ...cfg, command: resolvedCmd, args: resolvedArgs });
          }
        }
      }
    } catch {}
  }

  // 4. Codex CLI config.toml
  const codexMap = parseCodexTomlMcp(path.join(HOME, '.codex', 'config.toml'));
  for (const [name, cfg] of Object.entries(codexMap)) {
    addServer('codex', name, cfg);
  }

  return [...discovered.values()];
}

class ManagedStdioClient {
  constructor(spec) {
    this.spec = spec;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.initPromise = null;
    this.idleTimer = null;
    this.cachedTools = null;
  }

  touchIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.pending.size === 0 && this.proc) {
        try { this.proc.kill('SIGTERM'); } catch {}
        this.proc = null;
        this.initPromise = null;
      }
    }, 10 * 60_000);
    this.idleTimer.unref?.();
  }

  async ensureStarted() {
    if (this.proc && this.initPromise) {
      await this.initPromise;
      return;
    }
    this.initPromise = new Promise((resolve, reject) => {
      const child = spawn(this.spec.command, this.spec.args, {
        cwd: this.spec.cwd || HOME,
        env: { ...process.env, HOME, PATH: FULL_PATH, ...(this.spec.env || {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.proc = child;
      const rl = readline.createInterface({ input: child.stdout });
      rl.on('line', (line) => {
        const s = line.trim();
        if (!s) return;
        let msg;
        try { msg = JSON.parse(s); } catch { return; }
        if (msg && msg.id !== undefined && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else entry.resolve(msg.result);
        }
      });
      child.stderr.on('data', () => {});
      const cleanup = (err) => {
        if (this.proc === child) {
          this.proc = null;
          this.initPromise = null;
        }
        for (const [, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(err || new Error(`${this.spec.name} exited`));
        }
        this.pending.clear();
      };
      child.on('error', (err) => { cleanup(err); reject(err); });
      child.on('exit', (code) => cleanup(new Error(`${this.spec.name} exited (${code})`)));

      this.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'gemini-antigravity-hub', version: '1.2.0' },
      }, 15_000)
        .then(() => {
          try { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'); } catch {}
          resolve();
        })
        .catch((err) => { cleanup(err); reject(err); });
    });
    await this.initPromise;
  }

  request(method, params, timeoutMs = 90_000) {
    return new Promise((resolve, reject) => {
      if (!this.proc || !this.proc.stdin.writable) return reject(new Error(`${this.spec.name} stdin closed`));
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.spec.name}.${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async listTools() {
    await this.ensureStarted();
    this.touchIdle();
    const res = await this.request('tools/list', {}, 20_000);
    this.cachedTools = (res?.tools || []).map((t) => ({
      name: t.name,
      description: String(t.description || '').slice(0, 180),
      required: t.inputSchema?.required || [],
      params: Object.keys(t.inputSchema?.properties || {}),
    }));
    return this.cachedTools;
  }

  async callTool(toolName, args = {}) {
    await this.ensureStarted();
    this.touchIdle();
    const res = await this.request('tools/call', { name: toolName, arguments: args }, 120_000);
    const serialized = JSON.stringify(res);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_OUTPUT_BYTES) {
      return {
        truncated: true,
        max_bytes: MAX_OUTPUT_BYTES,
        preview: serialized.slice(0, MAX_OUTPUT_BYTES - 256) + '...[truncated at 48KB]',
      };
    }
    return res;
  }
}

export class LocalMcpHub {
  constructor() {
    this.clients = new Map();
    this.specs = [];
    this.refresh();
  }

  refresh() {
    this.specs = discoverLocalMcpServers();
    return this.specs;
  }

  listServers() {
    this.refresh();
    return this.specs.map((s) => ({
      name: s.name,
      source: s.source,
      command: path.basename(s.command),
      running: Boolean(this.clients.get(s.name)?.proc),
    }));
  }

  _getClient(serverName) {
    this.refresh();
    const spec = this.specs.find((s) => s.name === serverName);
    if (!spec) throw new Error(`Unknown local MCP server "${serverName}". Call mcp_hub(action="list_servers") first.`);
    let client = this.clients.get(serverName);
    if (!client) {
      client = new ManagedStdioClient(spec);
      this.clients.set(serverName, client);
    }
    return client;
  }

  async listTools(serverName) {
    const client = this._getClient(serverName);
    return { server: serverName, tools: await client.listTools() };
  }

  async callTool(serverName, toolName, toolArgs = {}) {
    const client = this._getClient(serverName);
    return await client.callTool(toolName, toolArgs);
  }
}
