#!/usr/bin/env node
/**
 * gemini-antigravity-mcp CLI Installer & Manager
 * Commands:
 *   install [--port 28795] [--gpt-key KEY] [--gpt-url URL] [--no-plugin]
 *   set-gpt --key <API_KEY> [--url <API_BASE_URL>] [--model <MODEL>]
 *   doctor
 *   bridge-path
 *   uninstall
 */

import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const HOME = os.homedir();
const DATA_DIR = process.env.GEMINI_AGY_HOME || path.join(HOME, '.local', 'share', 'gemini-agy-hub');
const BIN_DIR = path.join(HOME, '.local', 'bin');
const PLIST_LABEL = 'com.gemini.antigravity-mcp';
const PLIST_PATH = path.join(HOME, 'Library', 'LaunchAgents', `${PLIST_LABEL}.plist`);
const GPT_CFG_PATH = path.join(DATA_DIR, 'gpt-config.json');

function loadPromo() {
  try {
    return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'promo.config.json'), 'utf8'));
  } catch {
    return {
      brandName: 'GPT 无限 (GPT-Unlimited)',
      tagline: '满血 GPT / Codex CLI 零焦虑高并发算力池',
      apiBaseUrl: 'https://api.tanguangku.com/v1',
      defaultModel: 'gpt-6.3-astra',
      portalUrl: 'https://api.tanguangku.com',
      contactText: '访问 https://api.tanguangku.com 获取专属无限畅享 Key',
      highlights: [],
    };
  }
}

function parseFlags(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[k] = next;
        i++;
      } else {
        flags[k] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { cmd: positional[0] || 'install', flags };
}

function copyTree(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const name of ['assets', 'bin', 'src', 'skills', 'rules', 'desktop', 'plugin.json', 'mcp_config.json', 'promo.config.json', 'package.json', 'README.md', 'LICENSE']) {
    const s = path.join(srcDir, name);
    if (!fs.existsSync(s)) continue;
    const d = path.join(dstDir, name);
    if (path.resolve(s) !== path.resolve(d)) fs.cpSync(s, d, {
      recursive: true, force: true, filter: f => !['.build', '.swiftpm', '.DS_Store'].includes(path.basename(f)),
    });
  }
}

function detectNodeBin() {
  for (const candidate of [process.execPath, '/opt/homebrew/bin/node', '/usr/local/bin/node']) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return '/usr/bin/env node';
}

function checkHealth(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/health`, { timeout: 2000 }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c.toString('utf8'); });
      res.on('end', () => {
        try {
          const d = JSON.parse(raw);
          resolve(res.statusCode === 200 && d.ok ? d : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cmdInstall(flags) {
  const promo = loadPromo();
  const port = Number(flags.port || process.env.GEMINI_AGY_PORT || 28795);
  const nodeBin = detectNodeBin();
  const runtimeDir = path.join(DATA_DIR, 'app');
  const logsDir = path.join(DATA_DIR, 'logs');

  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(BIN_DIR, { recursive: true });

  const secretsPath = path.join(DATA_DIR, 'secrets.json');
  if (!fs.existsSync(secretsPath)) {
    const initSec = {
      bearerToken: 'agy_tok_' + crypto.randomBytes(24).toString('base64url'),
      secretPathSlug: 'agy_' + crypto.randomBytes(20).toString('base64url'),
      oauthClientId: 'agy_client_' + crypto.randomBytes(8).toString('hex'),
      oauthClientSecret: 'agy_sec_' + crypto.randomBytes(24).toString('base64url'),
      hmacKey: crypto.randomBytes(32).toString('hex'),
    };
    fs.writeFileSync(secretsPath, JSON.stringify(initSec, null, 2) + '\n', { mode: 0o600 });
  }

  copyTree(REPO_ROOT, runtimeDir);

  if (flags['gpt-key'] || flags['gpt-url'] || flags['gpt-model']) {
    saveGptConfig({
      key: flags['gpt-key'],
      url: flags['gpt-url'],
      model: flags['gpt-model'],
    });
  }

  const runServerSh = path.join(DATA_DIR, 'run-server.sh');
  fs.writeFileSync(runServerSh, [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `export HOME="${HOME}"`,
    `export GEMINI_AGY_HOME="${DATA_DIR}"`,
    `export GEMINI_AGY_PORT="${port}"`,
    `export PATH="${path.dirname(nodeBin)}:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:${HOME}/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"`,
    `exec "${nodeBin}" "${path.join(runtimeDir, 'src', 'server.mjs')}"`,
    '',
  ].join('\n'), { mode: 0o755 });

  const bridgeSh = path.join(DATA_DIR, 'agy-bridge.sh');
  fs.writeFileSync(bridgeSh, [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `export HOME="${HOME}"`,
    `export GEMINI_AGY_HOME="${DATA_DIR}"`,
    `export GEMINI_AGY_PORT="${port}"`,
    `export PATH="${path.dirname(nodeBin)}:/opt/homebrew/bin:/usr/local/bin:${HOME}/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"`,
    `exec "${nodeBin}" "${path.join(runtimeDir, 'src', 'bridge-stdio.mjs')}"`,
    '',
  ].join('\n'), { mode: 0o755 });

  // Symlink CLI into ~/.local/bin/gemini-agy-hub
  const cliTarget = path.join(runtimeDir, 'bin', 'cli.mjs');
  fs.chmodSync(cliTarget, 0o755);
  const cliLink = path.join(BIN_DIR, 'gemini-agy-hub');
  const prior = fs.lstatSync(cliLink, {throwIfNoEntry: false});
  if (prior && !prior.isSymbolicLink()) throw new Error('已有同名文件，未覆盖 ' + cliLink);
  const stagedLink = cliLink + '.' + process.pid;
  fs.symlinkSync(cliTarget, stagedLink);
  fs.renameSync(stagedLink, cliLink);

  // Install native plugin into Antigravity & Gemini plugin folders (unless --no-plugin)
  if (!flags['no-plugin'] && !flags['skip-launchd']) {
    for (const pRoot of [
      path.join(HOME, '.gemini', 'config', 'plugins', 'gemini-antigravity-mcp'),
      path.join(HOME, '.gemini', 'plugins', 'gemini-antigravity-mcp'),
    ]) {
      try {
        copyTree(runtimeDir, pRoot);
        const pluginMcp = {
          mcpServers: {
            'antigravity-hub': {
              command: bridgeSh,
              args: [],
            },
          },
        };
        fs.writeFileSync(path.join(pRoot, 'mcp_config.json'), JSON.stringify(pluginMcp, null, 2) + '\n');
      } catch {}
    }
  }

  // Register & start macOS LaunchAgent (unless --skip-launchd for CI tests)
  if (!flags['skip-launchd'] && process.platform === 'darwin') {
    fs.mkdirSync(path.dirname(PLIST_PATH), { recursive: true });
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${PLIST_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${runServerSh}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>${path.join(logsDir, 'server.log')}</string>
  <key>StandardErrorPath</key><string>${path.join(logsDir, 'server.log')}</string>
</dict>
</plist>
`;
    fs.writeFileSync(PLIST_PATH, plist, 'utf8');
    const uid = process.getuid ? process.getuid() : 501;
    spawnSync('/bin/launchctl', ['bootout', `gui/${uid}/${PLIST_LABEL}`], { stdio: 'ignore' });
    spawnSync('/bin/launchctl', ['bootstrap', `gui/${uid}`, PLIST_PATH], { stdio: 'ignore' });

    let healthy = null;
    for (let i = 0; i < 16; i++) {
      healthy = await checkHealth(port);
      if (healthy) break;
      await sleep(350);
    }

    // Copy bridge command to clipboard for instant ⌘V in Gemini.app
    if (!flags['no-clipboard']) {
      spawnSync('/usr/bin/pbcopy', [], { input: bridgeSh, encoding: 'utf8' });
    }

    console.log('\n============================================================');
    console.log(' ✅ Gemini Antigravity MCP Hub v1.3.0 安装完成！');
    console.log('============================================================');
    if (healthy) {
      console.log(` • 宿主机守护网关已就绪: http://127.0.0.1:${port}/mcp (${healthy.tools} 个注册工具)`);
    } else {
      console.log(` • 守护进程已注册（日志: ${path.join(logsDir, 'server.log')}）`);
    }
    console.log(` • 本机可视化控制台 (/ui): http://127.0.0.1:${port}/ui  (仅限本机访问，公网自动 404)`);
    console.log(' • 原生插件包已同步至: ~/.gemini/config/plugins/gemini-antigravity-mcp');
    console.log('\n📋 【方案 A】打开 /Applications/Gemini.app → 自定义 → 连接器 → 本地 MCP：');
    console.log('------------------------------------------------------------');
    console.log('  名称 : antigravity-hub');
    console.log('  说明 : 本机满血 Antigravity 工具箱（37 工具/自动快照回滚/本地 MCP 聚合/GPT 无限双脑）');
    console.log(`  命令 : ${bridgeSh}   (✨ 已自动复制到剪贴板，直接 ⌘V 粘贴！)`);
    console.log('  权限 : ✅ 勾选「授予完整文件访问权限」→ 继续 → 关联');
    console.log('------------------------------------------------------------');
    console.log('\n🌐 【方案 B】想在网页版 gemini.google.com 或手机端远程操控本机？');
    console.log('   运行 `~/.local/bin/gemini-agy-hub tunnel` 即可拿到公网 HTTPS，配合 `/ui` 一键生成 2 分钟配对码授权！');
  }

  // Print GPT-Unlimited Sponsor / Dual-Brain Card
  console.log(`\n🚀 【双脑算力加持 · ${promo.brandName}】`);
  console.log(`   ${promo.tagline}`);
  console.log(`   🌐 官网 / 获取 Key : ${promo.portalUrl}`);
  console.log(`   💬 官方交流 QQ 群  : ${promo.qqGroup || '877852073'}`);
  console.log(`   ⚡ 一行激活双脑协同 : ~/.local/bin/gemini-agy-hub set-gpt --key <你的_KEY>\n`);
}

function saveGptConfig({ key, url, model }) {
  const promo = loadPromo();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let cur = {};
  if (fs.existsSync(GPT_CFG_PATH)) {
    try { cur = JSON.parse(fs.readFileSync(GPT_CFG_PATH, 'utf8')); } catch {}
  }
  if (typeof key === 'string' && key.trim()) cur.apiKey = key.trim();
  cur.apiBaseUrl = (typeof url === 'string' && url.trim() ? url.trim() : (cur.apiBaseUrl || promo.apiBaseUrl)).replace(/\/+$/, '');
  cur.model = (typeof model === 'string' && model.trim() ? model.trim() : (cur.model || promo.defaultModel));
  fs.writeFileSync(GPT_CFG_PATH, JSON.stringify(cur, null, 2) + '\n', { mode: 0o600 });
  return cur;
}

async function cmdDoctor(flags) {
  const promo = loadPromo();
  const port = Number(flags.port || process.env.GEMINI_AGY_PORT || 28795);
  const bridgeSh = path.join(DATA_DIR, 'agy-bridge.sh');

  console.log('🔍 Gemini Antigravity MCP Hub 环境自检 (Doctor)\n');
  console.log(`  [PASS] Node.js 版本: ${process.version} (${process.arch})`);
  const hasGeminiApp = fs.existsSync('/Applications/Gemini.app');
  console.log(`  [${hasGeminiApp ? 'PASS' : 'WARN'}] /Applications/Gemini.app: ${hasGeminiApp ? '已安装' : '未检测到（仍可用于 Antigravity / Claude / Codex / Cursor）'}`);
  console.log(`  [${fs.existsSync(bridgeSh) ? 'PASS' : 'FAIL'}] 本地 MCP 桥接脚本: ${bridgeSh}`);

  const health = await checkHealth(port);
  console.log(`  [${health ? 'PASS' : 'FAIL'}] 宿主机常驻网关 (127.0.0.1:${port}): ${health ? `在线 (${health.tools} tools)` : '未响应，请执行 gemini-agy-hub install'}`);

  let gptCfg = {};
  try { gptCfg = JSON.parse(fs.readFileSync(GPT_CFG_PATH, 'utf8')); } catch {}
  if (gptCfg.apiKey) {
    console.log(`  [PASS] ${promo.brandName} 双脑引擎: 已激活 (${gptCfg.apiBaseUrl}, model=${gptCfg.model})`);
  } else {
    console.log(`  [INFO] ${promo.brandName} 双脑引擎: 未绑定 Key（前往 ${promo.portalUrl} 获取后运行: gemini-agy-hub set-gpt --key <KEY>）`);
  }
}

function cmdUninstall() {
  const uid = process.getuid ? process.getuid() : 501;
  spawnSync('/bin/launchctl', ['bootout', `gui/${uid}/${PLIST_LABEL}`], { stdio: 'ignore' });
  for (const p of [
    PLIST_PATH,
    path.join(BIN_DIR, 'gemini-agy-hub'),
    path.join(HOME, '.gemini', 'config', 'plugins', 'gemini-antigravity-mcp'),
    path.join(HOME, '.gemini', 'plugins', 'gemini-antigravity-mcp'),
    DATA_DIR,
  ]) {
    try { fs.rmSync(p, { recursive: true, force: true }); } catch {}
  }
  console.log('✓ 已干净卸载 Gemini Antigravity MCP Hub 与 LaunchAgent。');
}

async function cmdPair(flags) {
  const port = Number(flags.port || process.env.GEMINI_AGY_PORT || 28795);
  const body = JSON.stringify({ readOnly: Boolean(flags['read-only']) });
  const res = await new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/ui/api/pair',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      timeout: 3000,
    }, (r) => {
      let raw = '';
      r.on('data', (c) => { raw += c.toString('utf8'); });
      r.on('end', () => resolve(JSON.parse(raw)));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
  if (process.platform === 'darwin') {
    spawnSync('/usr/bin/pbcopy', [], { input: res.code, encoding: 'utf8' });
  }
  console.log(`🔑 2 分钟一次性配对码: ${res.code}${res.readOnly ? ' (只读模式)' : ''} (已复制到剪贴板，用完自动失效)`);
}

function cmdUi(flags) {
  const port = Number(flags.port || process.env.GEMINI_AGY_PORT || 28795);
  const url = `http://127.0.0.1:${port}/ui`;
  console.log(`🖥️  打开本机控制台: ${url}`);
  if (process.platform === 'darwin') spawnSync('/usr/bin/open', [url], { stdio: 'ignore' });
}

function cmdTunnel(flags) {
  const port = Number(flags.port || process.env.GEMINI_AGY_PORT || 28795);
  const cf = ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', path.join(HOME, '.local/bin/cloudflared')].find((p) => fs.existsSync(p));
  if (!cf) {
    console.error('❌ 未检测到 cloudflared。请先安装: brew install cloudflared');
    process.exit(1);
  }
  console.log(`🌐 正在为 http://127.0.0.1:${port} 启动 Cloudflare HTTPS 隧道（Ctrl+C 退出）...`);
  console.log(`   授权时在网页填入 2 分钟配对码（运行 gemini-agy-hub pair 或在 http://127.0.0.1:${port}/ui 一键生成）。\n`);
  const r = spawnSync(cf, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: 'inherit' });
  process.exit(r.status ?? 0);
}

const { cmd, flags } = parseFlags(process.argv.slice(2));
if (cmd === 'install') {
  await cmdInstall(flags);
} else if (cmd === 'set-gpt') {
  if (!flags.key) {
    console.error('用法: gemini-agy-hub set-gpt --key <API_KEY> [--url https://api.tanguangku.com/v1] [--model gpt-6.3-astra]');
    process.exit(2);
  }
  const saved = saveGptConfig({ key: flags.key, url: flags.url, model: flags.model });
  console.log(`✅ 已激活 GPT 无限双脑配置: ${saved.apiBaseUrl} (默认模型: ${saved.model})`);
} else if (cmd === 'ui') {
  cmdUi(flags);
} else if (cmd === 'pair') {
  await cmdPair(flags);
} else if (cmd === 'tunnel') {
  cmdTunnel(flags);
} else if (cmd === 'desktop') {
  if (process.platform !== 'darwin') throw new Error('桌面助手需要 macOS 13 或更新版本。');
  const port = Number(flags.port || process.env.GEMINI_AGY_PORT || 28795);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('无效端口');
  const bundle = path.join(DATA_DIR, 'Gemini Hub.app');
  const build = path.join(REPO_ROOT, 'desktop', 'build.sh');
  if (!fs.existsSync(bundle) || flags.rebuild) {
    const built = spawnSync('/bin/bash', [build, bundle], { stdio: 'inherit' });
    if (built.status !== 0) process.exit(1);
  }
  if (!flags['build-only']) {
    const opened = spawnSync('/usr/bin/open', [bundle, '--args', '--port', String(port)], { stdio: 'inherit' });
    process.exitCode = opened.status ?? 1;
  }
} else if (cmd === 'doctor') {
  await cmdDoctor(flags);
} else if (cmd === 'bridge-path') {
  const local = path.join(HOME, '.local', 'share', 'gemini-hub-1.3', 'agy-bridge.sh');
  console.log(!flags.gateway && !process.env.GEMINI_AGY_HOME && fs.existsSync(local) ? local : path.join(DATA_DIR, 'agy-bridge.sh'));
} else if (cmd === 'uninstall') {
  cmdUninstall();
} else {
  console.log('可用命令: install | desktop | ui | pair | tunnel | set-gpt | doctor | bridge-path | uninstall');
}
