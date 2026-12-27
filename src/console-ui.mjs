/**
 * Loopback-Only Visual Control Console (/ui)
 * Warm Oriental Porcelain Minimalist aesthetic (#F6F4EF alabaster · #1E293B ink · #2D6A4F celadon jade · zero gold).
 * Strictly accessible only from 127.0.0.1 / ::1 — any proxied external request returns HTTP 404.
 */

export function renderConsoleHtml({ version, port, bridgePath }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Gemini Antigravity MCP Hub · 本机控制台</title>
  <style>
    :root {
      --bg: #f6f4ef;
      --paper: #fdfcfa;
      --paper-2: #f1eee7;
      --border: #e4dfd4;
      --ink: #1e293b;
      --ink-soft: #526071;
      --ink-muted: #7c8999;
      --jade: #2d6a4f;
      --jade-bg: #eaf4ee;
      --indigo: #3b5998;
      --indigo-bg: #eef2fa;
      --danger: #b43c3c;
      --danger-bg: #fbeeee;
      --radius: 16px;
      --shadow: 0 8px 28px rgba(30, 41, 59, 0.05);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: radial-gradient(circle at 85% 10%, rgba(215, 228, 222, 0.35), transparent 42%), var(--bg);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .shell {
      max-width: 1120px;
      margin: 0 auto;
      padding: 28px 24px 64px;
    }
    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 20px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 24px;
      flex-wrap: wrap;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 14px;
    }
    .brand-mark {
      width: 44px; height: 44px; border-radius: 12px;
      background: linear-gradient(135deg, #1e293b, #334155);
      color: #f6f4ef;
      display: grid; place-items: center;
      font-weight: 700; font-size: 18px; letter-spacing: -0.5px;
      box-shadow: 0 6px 16px rgba(30,41,59,0.16);
    }
    .brand h1 { margin: 0; font-size: 20px; font-weight: 650; letter-spacing: -0.3px; }
    .brand p { margin: 3px 0 0; font-size: 13px; color: var(--ink-soft); }
    .badges { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .pill {
      display: inline-flex; align-items: center; gap: 6px;
      font-size: 12px; font-weight: 500;
      padding: 6px 12px; border-radius: 999px;
      background: var(--paper); border: 1px solid var(--border); color: var(--ink-soft);
    }
    .pill.jade { background: var(--jade-bg); border-color: #cde3d5; color: var(--jade); }
    .pill.indigo { background: var(--indigo-bg); border-color: #d6e0f2; color: var(--indigo); }
    .pill.danger { background: var(--danger-bg); border-color: #f0cccc; color: var(--danger); }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--jade); display: inline-block; }
    .dot.red { background: var(--danger); }

    .grid {
      display: grid;
      grid-template-columns: repeat(12, 1fr);
      gap: 18px;
    }
    .card {
      background: var(--paper);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 20px 22px;
      box-shadow: var(--shadow);
    }
    .span-12 { grid-column: span 12; }
    .span-7 { grid-column: span 7; }
    .span-6 { grid-column: span 6; }
    .span-5 { grid-column: span 5; }
    @media (max-width: 860px) {
      .span-7, .span-6, .span-5 { grid-column: span 12; }
    }

    .card-hdr {
      display: flex; align-items: center; justify-content: space-between;
      margin-bottom: 14px; gap: 12px;
    }
    .card-hdr h2 { margin: 0; font-size: 15px; font-weight: 650; }
    .card-hdr span { font-size: 12px; color: var(--ink-muted); }

    .mono-box {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      background: var(--paper-2); border: 1px solid var(--border);
      border-radius: 11px; padding: 10px 13px;
      font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 12.5px;
      color: var(--ink); word-break: break-all; margin-bottom: 10px;
    }
    .btn {
      appearance: none; border: 1px solid var(--border);
      background: var(--paper); color: var(--ink);
      padding: 7px 14px; border-radius: 10px; font-size: 12.5px; font-weight: 550;
      cursor: pointer; transition: all .15s ease; white-space: nowrap;
    }
    [hidden] { display: none !important; }
    .btn:hover { background: var(--paper-2); border-color: #cfc9bc; }
    .btn.primary { background: var(--ink); border-color: var(--ink); color: #fff; }
    .btn.primary:hover { background: #334155; }
    .btn.jade { background: var(--jade); border-color: var(--jade); color: #fff; }
    .btn.jade:hover { opacity: 0.92; }
    .btn.danger { background: var(--danger-bg); border-color: #e8bcbc; color: var(--danger); }
    .btn.danger.active { background: var(--danger); border-color: var(--danger); color: #fff; }

    .profiles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
    .profile-opt {
      border: 1px solid var(--border); background: var(--paper-2);
      border-radius: 12px; padding: 13px; cursor: pointer; text-align: left;
      transition: all .15s ease;
    }
    .profile-opt.active {
      background: var(--jade-bg); border-color: var(--jade);
      box-shadow: inset 0 0 0 1px var(--jade);
    }
    .profile-opt b { display: block; font-size: 13.5px; margin-bottom: 4px; color: var(--ink); }
    .profile-opt small { display: block; font-size: 11.5px; color: var(--ink-soft); line-height: 1.45; }

    .pair-display {
      display: flex; align-items: center; justify-content: space-between;
      background: var(--indigo-bg); border: 1px dashed #b9c9e8;
      border-radius: 12px; padding: 12px 16px; margin-top: 10px;
    }
    .pair-code {
      font-family: ui-monospace, "SF Mono", monospace;
      font-size: 22px; font-weight: 700; letter-spacing: 2px; color: var(--indigo);
    }

    .list { display: flex; flex-direction: column; gap: 8px; max-height: 250px; overflow-y: auto; }
    .row {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 10px 12px; border-radius: 11px;
      background: var(--paper-2); border: 1px solid var(--border);
      font-size: 12.5px;
    }
    .row-main { min-width: 0; }
    .row-main strong { display: block; font-weight: 600; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .row-main span { font-size: 11.5px; color: var(--ink-muted); }

    .field { margin-bottom: 10px; }
    .field label { display: block; font-size: 12px; color: var(--ink-soft); margin-bottom: 4px; }
    .field input {
      width: 100%; padding: 9px 11px; border-radius: 10px;
      border: 1px solid var(--border); background: var(--paper-2); color: var(--ink);
      font-size: 13px; font-family: ui-monospace, monospace;
    }
    .toast {
      position: fixed; bottom: 22px; right: 24px;
      background: var(--ink); color: #fff; padding: 10px 16px;
      border-radius: 11px; font-size: 13px; opacity: 0; pointer-events: none;
      transition: opacity .2s ease; box-shadow: 0 10px 30px rgba(0,0,0,0.2);
    }
    .toast.show { opacity: 1; }
  </style>
</head>
<body>
  <div class="shell">
    <div class="topbar">
      <div class="brand">
        <div class="brand-mark">A</div>
        <div>
          <h1>Gemini Antigravity MCP Hub <small style="font-weight:500;color:var(--ink-muted)">v${version}</small></h1>
          <p>双通道宿主机控制台 · 仅限本机 127.0.0.1:${port} 访问（公网访问自动 404）</p>
        </div>
      </div>
      <div class="badges">
        <span class="pill jade"><span class="dot"></span><span id="status-text">网关在线</span></span>
        <span class="pill indigo" id="tool-count-pill">37 工具</span>
        <button class="btn danger" id="freeze-btn" onclick="toggleFreeze()">暂停全部写入</button>
      </div>
    </div>

    <div class="grid">
      <section class="card span-12" aria-label="macOS 桌面助手">
        <div class="card-hdr" style="margin:0;flex-wrap:wrap">
          <h2>macOS 桌面助手　<span id="turbo-mode" role="status" class="pill">正在连接</span></h2>
          <span id="turbo-detail"></span>
          <button class="btn danger" id="stop-turbo" hidden onclick="stopTurbo()">关闭 Turbo</button>
        </div>
        <p style="margin:12px 0 0;font-size:13px;color:var(--ink-soft)">从菜单栏开启 Turbo 后，本机可写连接可用全部工具。自动确认只跟随绑定的 Gemini 对话。换档或冻结写入会结束 Turbo，已启动的命令继续运行。</p>
      </section>
      <!-- Dual-Route Connection -->
      <div class="card span-7">
        <div class="card-hdr">
          <h2>双路接入配置（方案 A 桌面直连 + 方案 B 网页连接器）</h2>
          <span>本机控制台 · 无第三方 npm 依赖</span>
        </div>
        <div style="font-size:12px;color:var(--ink-soft);margin-bottom:6px">方案 A · macOS Gemini.app「本地 MCP」命令（免公网、零延迟）</div>
        <div class="mono-box">
          <span id="bridge-path">${bridgePath}</span>
          <button class="btn primary" onclick="copyText('bridge-path')">复制命令</button>
        </div>

        <div style="font-size:12px;color:var(--ink-soft);margin:14px 0 6px">方案 B · 网页版 Gemini / Claude「云端连接器」2 分钟一次性配对码</div>
        <div class="pair-display">
          <div>
            <div class="pair-code" id="pair-code">---- ----</div>
            <div style="font-size:11.5px;color:var(--ink-soft);margin-top:2px" id="pair-meta">点击右侧生成一次性配对码，用完即废，告别裸抄长 Token</div>
          </div>
          <button class="btn jade" onclick="genPairCode()">生成 2 分钟配对码</button>
        </div>
      </div>

      <!-- Permission Profiles -->
      <div class="card span-5">
        <div class="card-hdr">
          <h2>本机权限档位</h2>
          <span>无需重启网关</span>
        </div>
        <div class="profiles">
          <button class="profile-opt" id="prof-full" onclick="setProfile('full')">
            <b>全能开发</b>
            <small>完整 37 工具，读写、补丁、回滚、无沙箱终端、本地 MCP 聚合、双脑</small>
          </button>
          <button class="profile-opt" id="prof-standard" onclick="setProfile('standard')">
            <b>标准平衡</b>
            <small>支持代码读写、快照撤回、Git 与双脑审计，关闭任意终端执行</small>
          </button>
          <button class="profile-opt" id="prof-readonly" onclick="setProfile('readonly')">
            <b>只读审计</b>
            <small>仅允许读仓、大纲、搜索与 Git 只读分析，硬拦一切写入操作</small>
          </button>
        </div>
      </div>

      <!-- Checkpoints & 1-Click Rollback -->
      <div class="card span-6">
        <div class="card-hdr">
          <h2>自动代码快照与一键撤回</h2>
          <span id="cp-count">0 份可恢复</span>
        </div>
        <div class="list" id="cp-list">
          <div class="row"><div class="row-main"><strong>暂无修改快照</strong><span>AI 每次写/改文件前都会自动备份，改错随时一键撤回</span></div></div>
        </div>
      </div>

      <!-- Local MCP Hub Auto-Discovery -->
      <div class="card span-6">
        <div class="card-hdr">
          <h2>本机 MCP 自动聚合中心</h2>
          <button class="btn" onclick="refreshAll()">重新扫描本机 IDE</button>
        </div>
        <div class="list" id="hub-list">
          <div class="row"><div class="row-main"><strong>正在扫描...</strong><span>自动发现 Antigravity / Claude / Cursor / Codex / OpenCode MCP</span></div></div>
        </div>
      </div>

      <!-- Live Audit Stream -->
      <div class="card span-7">
        <div class="card-hdr">
          <h2>实时工具调用审计流</h2>
          <span id="audit-count">最近 20 条</span>
        </div>
        <div class="list" id="audit-list">
          <div class="row"><div class="row-main"><strong>等待首条工具调用</strong><span>Gemini 调用任何本地能力都会在此实时留痕</span></div></div>
        </div>
      </div>

      <!-- GPT-Unlimited Dual Brain -->
      <div class="card span-5">
        <div class="card-hdr">
          <h2>GPT 无限 · 双脑算力配置</h2>
          <span class="pill jade" id="gpt-badge">待激活</span>
        </div>
        <div style="font-size:12px;color:var(--ink-soft);margin-bottom:12px;line-height:1.55">
          Gemini 负责长上下文总控，疑难 Bug 与重构一键呼叫 <b>GPT 无限</b>（high / xhigh / max 满血推理）。<br/>
          官方交流与领 Key <b>QQ 群：877852073</b> · 官网 <a href="https://api.tanguangku.com" target="_blank" style="color:var(--indigo)">api.tanguangku.com</a>
        </div>
        <div class="field">
          <label>API Base URL</label>
          <input id="gpt-url" placeholder="https://api.tanguangku.com/v1" />
        </div>
        <div class="field">
          <label>API Key（支持 GPT 无限 / 任意 OpenAI 兼容站）</label>
          <input id="gpt-key" type="password" placeholder="sk-..." />
        </div>
        <div style="display:flex;gap:8px;align-items:center">
          <input id="gpt-model" style="flex:1;padding:8px 10px;border-radius:10px;border:1px solid var(--border);background:var(--paper-2);font-size:12.5px" placeholder="gpt-6.3-astra" />
          <button class="btn jade" onclick="saveGpt()">保存并激活</button>
        </div>
      </div>
    </div>
  </div>
  <div class="toast" id="toast"></div>

  <script>
    function showToast(msg) {
      const t = document.getElementById('toast');
      t.textContent = msg;
      t.classList.add('show');
      setTimeout(() => t.classList.remove('show'), 2200);
    }
    async function copyText(id) {
      const txt = document.getElementById(id).textContent.trim();
      await navigator.clipboard.writeText(txt);
      showToast('已复制到剪贴板');
    }
    async function api(path, opts = {}) {
      const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
      const body = await r.json();
      if (!r.ok) {
        showToast(body.error || '操作失败，请检查本机服务');
        throw new Error('HTTP ' + r.status);
      }
      return body;
    }
    function auditBadge(a) {
      if (!a.ok) return ['danger', '调用失败'];
      const x = a.execution;
      if (!x) return ['jade', 'OK'];
      if (x.state === 'running') return ['indigo', '运行中'];
      if (x.state === 'timeout') return ['danger', '超时'];
      if (x.state === 'signal') return ['danger', '中断 ' + x.signal];
      if (x.state === 'exit') return [x.code === 0 ? 'jade' : 'danger', 'EXIT ' + x.code];
      return ['indigo', '结果待核实'];
    }

    async function stopTurbo() {
      await api('/ui/api/desktop', { method: 'POST', body: JSON.stringify({ action: 'stop' }) });
      await refreshAll();
    }
    let stateCache = {};
    let refreshID = 0;
    async function refreshAll() {
      const id = ++refreshID;
      let data;
      try { data = await api('/ui/api/state'); }
      catch {
        if (id === refreshID) {
          document.getElementById('status-text').textContent = '无法连接';
          document.getElementById('turbo-mode').textContent = '状态未知';
        }
        return;
      }
      if (id !== refreshID) return;
      document.getElementById('status-text').textContent = '网关在线';
      stateCache = data;
      const mode = document.getElementById('turbo-mode');
      const active = data.turbo.enabled;
      mode.textContent = data.writesFrozen ? '写入已冻结' : active ? 'Turbo 已开启' : 'Turbo 已关闭';
      mode.className = 'pill ' + (data.writesFrozen ? 'danger' : active ? 'jade' : 'indigo');
      document.getElementById('turbo-detail').textContent = (active
        ? (data.turbo.remaining == null ? '不限时' : '剩余 ' + data.turbo.remaining + ' 秒') + ' · '
        : '') + '常规档 ' + data.baseProfile + ' · 后台运行 ' + data.running + ' 项';
      document.getElementById('stop-turbo').hidden = !active;
      document.getElementById('tool-count-pill').textContent = data.activeTools + ' / ' + data.totalTools + ' 工具可用';
      ['full', 'standard', 'readonly'].forEach((p) => {
        document.getElementById('prof-' + p).classList.toggle('active', data.profile === p);
      });
      const fb = document.getElementById('freeze-btn');
      fb.classList.toggle('active', data.writesFrozen);
      fb.textContent = data.writesFrozen ? '已冻结写入 (点击恢复)' : '暂停全部写入';

      if (!data.activePairCode) {
        document.getElementById('pair-code').textContent = '---- ----';
        document.getElementById('pair-meta').textContent = '生成后两分钟内有效，限用一次';
      }
      if (data.activePairCode) {
        document.getElementById('pair-code').textContent = data.activePairCode.code;
        document.getElementById('pair-meta').textContent = '剩余有效时间 ' + data.activePairCode.remainingSec + ' 秒（单次授权即焚）';
      }

      const cpList = document.getElementById('cp-list');
      document.getElementById('cp-count').textContent = data.checkpoints.filter(c => !c.rolledBack).length + ' 份可恢复';
      function infoRow(parent, label, detail, action, className, onClick) {
        const row = document.createElement('div');
        row.className = 'row';
        const main = document.createElement('div');
        main.className = 'row-main';
        const name = document.createElement('strong');
        name.textContent = label;
        const extra = document.createElement('span');
        extra.textContent = detail;
        extra.style.overflowWrap = 'anywhere';
        main.append(name, extra);
        row.append(main);
        if (action) {
          const item = document.createElement(onClick ? 'button' : 'span');
          item.className = className;
          item.textContent = action;
          if (onClick) item.addEventListener('click', onClick);
          row.append(item);
        }
        parent.append(row);
      }
      cpList.replaceChildren();
      if (!data.checkpoints.length) infoRow(cpList, '暂无修改快照', '受支持的文件修改会生成快照');
      for (const cp of data.checkpoints) {
        const locked = data.writesFrozen || cp.rolledBack;
        infoRow(cpList, cp.tool + ' · ' + (cp.files[0]?.path || ''), cp.ts.replace('T',' ').slice(0,19),
          cp.rolledBack ? '已撤回' : locked ? '已冻结' : '一键撤回',
          locked ? 'pill' : 'btn', locked ? null : () => rollbackCp(cp.id));
      }
      const hubList = document.getElementById('hub-list');
      hubList.replaceChildren();
      if (!data.discoveredMcps.length) infoRow(hubList, '暂未发现外部 IDE MCP', '支持 Antigravity、Claude、Cursor、Codex 和 OpenCode');
      for (const m of data.discoveredMcps) {
        infoRow(hubList, m.name, '来源 ' + m.source + ' · 命令 ' + m.command,
          m.running ? '运行中' : '按需唤醒', m.running ? 'pill jade' : 'pill');
      }

      const auditList = document.getElementById('audit-list');
      auditList.replaceChildren();
      if (!data.auditLog.length) auditList.textContent = '等待工具调用';
      for (const a of data.auditLog) {
        const row = document.createElement('div');
        row.className = 'row';
        const main = document.createElement('div');
        main.className = 'row-main';
        const title = document.createElement('strong');
        title.textContent = a.tool + ' (调用 ' + a.durationMs + 'ms)';
        const detail = document.createElement('span');
        detail.textContent = a.ts.slice(11,19) + ' UTC · ' + (a.summary || '');
        detail.style.overflowWrap = 'anywhere';
        const badge = document.createElement('span');
        const [tone, label] = auditBadge(a);
        badge.className = 'pill ' + tone;
        badge.textContent = label;
        main.append(title, detail);
        row.append(main, badge);
        auditList.append(row);
      }

      document.getElementById('gpt-url').value = data.gpt.apiBaseUrl || '';
      document.getElementById('gpt-model').value = data.gpt.model || '';
      const gb = document.getElementById('gpt-badge');
      gb.textContent = data.gpt.configured ? '双脑已激活' : '待激活';
      gb.className = 'pill ' + (data.gpt.configured ? 'jade' : 'indigo');
    }
    async function setProfile(profile) {
      await api('/ui/api/profile', { method: 'POST', body: JSON.stringify({ profile }) });
      showToast('权限档位已热切为: ' + profile);
      refreshAll();
    }
    async function toggleFreeze() {
      await api('/ui/api/freeze', { method: 'POST', body: JSON.stringify({ frozen: !stateCache.writesFrozen }) });
      showToast(stateCache.writesFrozen ? '已解除写入冻结' : '已立即冻结所有写入操作 (423)');
      refreshAll();
    }
    async function genPairCode() {
      const res = await api('/ui/api/pair', { method: 'POST', body: '{}' });
      document.getElementById('pair-code').textContent = res.code;
      document.getElementById('pair-meta').textContent = '2 分钟内有效，在网页授权页粘贴即可（用完自动销毁）';
      try { await navigator.clipboard.writeText(res.code); showToast('配对码 ' + res.code + ' 已复制'); } catch { showToast('配对码已生成: ' + res.code); }
    }
    async function rollbackCp(id) {
      const res = await api('/ui/api/rollback', { method: 'POST', body: JSON.stringify({ id }) });
      showToast(res.ok ? '已成功撤回修改！' : ('撤回失败: ' + res.error));
      refreshAll();
    }
    async function saveGpt() {
      const apiBaseUrl = document.getElementById('gpt-url').value.trim();
      const apiKey = document.getElementById('gpt-key').value.trim();
      const model = document.getElementById('gpt-model').value.trim();
      await api('/ui/api/gpt', { method: 'POST', body: JSON.stringify({ apiBaseUrl, apiKey, model }) });
      document.getElementById('gpt-key').value = '';
      showToast('GPT 无限双脑配置已热生效！');
      refreshAll();
    }
    refreshAll();
    setInterval(refreshAll, 5000);
  </script>
</body>
</html>`;
}
