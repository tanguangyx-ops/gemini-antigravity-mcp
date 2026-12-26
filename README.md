<div align="center">

<img src="./assets/hero-banner.png" width="100%" alt="Gemini Antigravity MCP Hub Hero Banner" />

<br />

# Gemini Antigravity MCP Hub

**一行命令、零第三方依赖，让 macOS `Gemini.app` 与网页端 `gemini.google.com` 同时长出满血 Antigravity IDE 手脚 + GPT 无限双脑协同引擎**

_零 npm / Python 依赖 · 37 项免弹窗满血工具 · 本机 `/ui` 可视化控制台 · 2 分钟一次性配对码 · 自动快照一键撤回 · 本机 MCP 自动聚合_

<p>
  <strong>简体中文</strong> ·
  <a href="./README.en.md">English</a> ·
  <a href="#二30-秒一键安装双通道支持">30 秒一键安装</a> ·
  <a href="#三本机控制台-ui-与-37-项满血能力清单">核心能力</a> ·
  <a href="#四进阶王炸gemini--gpt-无限双脑协同架构">GPT 无限双脑</a> ·
  <a href="#五交流社区与常用运维命令">QQ 交流群</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Version-v1.2.0-2d6a4f?style=flat-square" alt="v1.2.0" />
  <img src="https://img.shields.io/badge/macOS-14%2B%20%2F%2015%2B-1e293b?style=flat-square" alt="macOS" />
  <img src="https://img.shields.io/badge/Node.js-18%2B%20Zero%20Deps-3b5998?style=flat-square" alt="Node 18+ Zero Deps" />
  <img src="https://img.shields.io/badge/MCP-37%20Tools%20%2B%20Local%20Hub-2d6a4f?style=flat-square" alt="37 Tools" />
  <img src="https://img.shields.io/badge/Dual--Brain-GPT%20%E6%97%A0%E9%99%90%20%2F%20Codex-475569?style=flat-square" alt="GPT Unlimited" />
  <img src="https://img.shields.io/badge/QQ%E7%BE%A4-877852073-2d6a4f?style=flat-square" alt="QQ Group 877852073" />
  <img src="https://img.shields.io/badge/License-MIT-1e293b?style=flat-square" alt="MIT" />
</p>

</div>

---

## 动态演示（30 秒看懂双通道直连 + `/ui` 控制台 + 一键快照撤回）

<div align="center">
  <img src="./assets/demo.gif" width="100%" alt="Gemini Antigravity MCP Hub v1.2.0 Demo" />
</div>

---

## 一、架构原理：一次性根治 `Gemini.app` 与网页端四大痛点

<div align="center">
  <img src="./assets/architecture-flow.png" width="100%" alt="Dual-Channel Architecture Flow" />
</div>

直接把社区 MCP 塞进官方 `/Applications/Gemini.app` 或网页端连接器，90% 都会撞墙。**Gemini Antigravity MCP Hub** 从底层彻底打通：

| 常见痛点 | 根因 | 本项目怎么彻底解决 |
| :--- | :--- | :--- |
| **1. `RegisterDevice code=13` 拒绝加载** | Google 严苛校验 Schema（禁 `$schema` / `additionalProperties` / `anyOf` / 二维数组 / 超 50KB） | **37 项核心工具严格压缩至 ~24KB 纯净 Schema**，100% 通过校验，免去重复确认弹窗 |
| **2. `sandbox-exec` 锁死外网与钥匙串** | `Gemini.app` 沙箱拦截 `(deny network-outbound)`，`curl` / `git push` / `ssh` / `gh` 全挂 | **宿主机常驻守护 + `HTTP / 文件系统 IPC` 双通道自动穿透**：沙箱断网照样以真实宿主机权限满血执行 |
| **3. 云端连接器误拦带 URL 的参数** | 云端网关扫描工具参数中的外部 URL 容易误触发拦截 | 写入、编辑、补丁、终端、抓取全系支持 **`*_b64` 编码传参** 与 **`host+path` 拆分传参** |
| **4. 怕 AI 改烂代码 & 裸抄长 Token** | 传统桥接没撤回能力，且公网连接要手动复制 64 位密钥 | 写改前**自动生成文件快照**，支持对话与 `/ui` **一键撤回**；公网 OAuth 2.1 内置 **2 分钟 8 位配对码 (`XXXX-XXXX`)** 用完即废 |

---

## 二、30 秒一键安装（双通道支持）

> **环境要求**：macOS + Node.js 18+（零第三方 npm 包、零 Python/uv 依赖；哪怕全新 Mac 没装 `git` 也能自动走压缩包安装）。

### 第 1 步：终端运行一行安装命令

```bash
curl -fsSL https://raw.githubusercontent.com/tanguangyx-ops/gemini-antigravity-mcp/main/install.sh | bash
```
*(也支持 `git clone` 后执行 `bash install.sh` 或 `npx gemini-antigravity-mcp install`。)*

3 秒内自动完成：
1. 注册并启动宿主机开机常驻服务（`com.gemini.antigravity-mcp`）；
2. 启动仅限本机访问的可视化控制台 **`http://127.0.0.1:28795/ui`**（走任何公网代理自动返回 `404`）；
3. 同步写入原生插件到 `~/.gemini/config/plugins/gemini-antigravity-mcp`；
4. **自动把桥接路径复制到 macOS 剪贴板**。

---

### 第 2 步：按需接入（方案 A 桌面直连 / 方案 B 网页连接器二选一或全开）

#### 方案 A：macOS `/Applications/Gemini.app` 原生「本地 MCP」（零延迟、免公网，最推荐）
1. 打开 `Gemini.app` → 左侧 **自定义 → 关联应用（连接器）→ 自定义 → 本地 MCP**；
2. 填入：
   - **名称**：`antigravity-hub`
   - **说明**：`本机满血 Antigravity 工具箱（37 工具/自动快照回滚/本地 MCP 聚合/GPT 无限双脑）`
   - **命令**：直接按 **`⌘V` 粘贴**（自动填入 `/Users/<你的用户名>/.local/share/gemini-agy-hub/agy-bridge.sh`）
3. 勾选 **✅ 授予完整文件访问权限** → **关联**，立即生效！

#### 方案 B：网页版 `gemini.google.com` / Claude Web / 手机端远程操控本机
1. 终端执行一行开启公网加密隧道：
   ```bash
   ~/.local/bin/gemini-agy-hub tunnel
   ```
2. 把生成的 `https://xxx.trycloudflare.com/mcp`（或只读安全入口 `/mcp/ro`）填进网页端 **自定义连接器**；
3. 打开本机控制台 `http://127.0.0.1:28795/ui` 点 **「生成 2 分钟配对码」**（或终端跑 `gemini-agy-hub pair`），把 `XXXX-XXXX` 粘进网页授权框，用完自动失效！

---

## 三、本机控制台 `/ui` 与 37 项满血能力清单

| 模块分类 | 核心工具与特性 | 实战价值 |
| :--- | :--- | :--- |
| **可视化控制台 `/ui`** | `127.0.0.1` 独占访问、公网代理 `404`、0ms 热切权限、**一键暂停全部写入 (`423`)**、实时审计流 | 彻底告别手改配置文件，随时在网页上点两下切 `全能 / 标准 / 只读` 或紧急冻结写入 |
| **全景摸仓与极速检索** | `workspace_overview`、`batch_search` (8 路并发)、`code_outline`、`search_text`、`list_files`、`list_dir`、`stat_path`、`hash_files` | 1 轮摸清目录树 + Git 状态 + 本机端口；8 路并发 ripgrep 毫秒定位，大幅省上下文 |
| **原子修改与自动撤回** | `read_file`、`read_files_batch`、`write_file`、`edit_file`、`apply_patch`、`read_binary_base64`、`write_binary_base64`、**`checkpoints_manage`** | 每次写入/改代码/打补丁前**自动留快照**，补丁中途失败自动回滚，对话里随时一键撤回 |
| **无沙箱宿主机终端** | `exec_command`、`read_output`、`write_stdin`、`kill_command` | 真实宿主机 `zsh` 权限：`npm` / `pytest` / `cargo` / 外网 `curl` / `git push` / `gh` / `ssh` + 后台交互会话 |
| **本机 MCP 聚合中心** | **`mcp_hub`** (`list_servers` / `list_tools` / `call_tool`) | 自动扫描本机 Antigravity / Claude / Cursor / Codex / OpenCode 已装的 stdio MCP，单目录路由 + 48KB 截断不撑爆上下文 |
| **Git / 视觉 / 桌面** | `git_status`、`git_diff`、`git_log`、`git_show`、`git_blame`、`view_image`、`fetch_url`、`clipboard_read`、`clipboard_write` | 直看本地 UI 截图、读写剪贴板、查代码逐行归属、`host+path` 免拦抓接口 |
| **🧠 GPT 无限双脑** | `gpt_unlimited_ask`、`gpt_unlimited_status`、`codex_dispatch` | 原生 `/responses` 接口支持 `high / xhigh / max` 深度推理与 Codex CLI 并行改仓 |

---

## 四、进阶王炸：Gemini × GPT 无限（双脑协同架构）

<div align="center">
  <img src="./assets/dual-brain-banner.png" width="100%" alt="Gemini x GPT-Unlimited Dual-Brain Showcase" />
</div>

> **官方推荐高并发算力底座：[GPT 无限 (api.tanguangku.com)](https://api.tanguangku.com)** · **官方交流与领卡 QQ 群：`877852073`**

单模型硬刚复杂工程容易踩坑，重度开发者都在用的 **双脑分工流**：
- **左脑 Gemini（1M 超长上下文总控）**：秒读整仓结构、看本地 UI 截图、主导多文件开发与迭代；
- **右脑 GPT 无限（`gpt-6.3-astra` / GPT-5.4 / Codex `high`~`max` 满血推理）**：遇到疑难并发死锁、协议逆向、核心架构重构或上线前安全审计，Gemini 直接调内置的 `gpt_unlimited_ask` 或 `codex_dispatch` 呼叫 GPT 无限把关！

### 10 秒激活双脑协同
1. 加入官方交流群 **QQ：`877852073`** 或前往 **[api.tanguangku.com](https://api.tanguangku.com)** 获取专属无限畅享 Key（同一 Key 同步通吃 **Codex CLI / Cursor / OpenCode / Claude Code / Gemini 双脑**）。
2. 在 `/ui` 控制台右下角填入保存，或终端执行一行热生效（无需重启 `Gemini.app`）：
   ```bash
   ~/.local/bin/gemini-agy-hub set-gpt --key sk-你的专属KEY
   ```

---

## 五、交流社区与常用运维命令

- **官方插件答疑 / GPT 无限领卡 QQ 群**：**`877852073`**
- **GPT 无限官网**：[https://api.tanguangku.com](https://api.tanguangku.com)

```bash
~/.local/bin/gemini-agy-hub ui          # 打开本机可视化控制台 (http://127.0.0.1:28795/ui)
~/.local/bin/gemini-agy-hub pair        # 生成 2 分钟一次性 8 位配对码 (XXXX-XXXX)
~/.local/bin/gemini-agy-hub tunnel      # 启动 Cloudflare 公网 HTTPS 隧道接入网页端 Gemini
~/.local/bin/gemini-agy-hub doctor      # 一键环境体检
~/.local/bin/gemini-agy-hub uninstall   # 干净卸载
```

## License

[MIT](./LICENSE) © tanguangyx-ops
