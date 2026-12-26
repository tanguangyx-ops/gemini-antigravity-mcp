<div align="center">

<img src="./assets/logo.svg" width="76" height="76" alt="Gemini Antigravity MCP Hub" />

# Gemini Antigravity MCP Hub

**一行命令，让 macOS 官方 `Gemini.app` 长出满血 Antigravity IDE 的全套手脚 + GPT 无限双脑协同引擎**

_零第三方 npm 依赖 · 专治 `RegisterDevice code=13` · 双通道穿透 `sandbox-exec` 禁网沙箱 · 免重复确认弹窗_

<p>
  <strong>简体中文</strong> ·
  <a href="./README.en.md">English</a> ·
  <a href="#二30-秒一键安装方案-a本地直连版">30 秒一键安装</a> ·
  <a href="#四进阶王炸gemini--gpt-无限双脑协同架构">GPT 无限双脑</a> ·
  <a href="#五给团队--朋友批量配置的两种最快方式">分享给他人</a>
</p>

<p>
  <img src="https://img.shields.io/badge/macOS-14%2B%20%2F%2015%2B-0f172a?style=flat-square" alt="macOS" />
  <img src="https://img.shields.io/badge/Node.js-18%2B%20Zero%20Deps-2563eb?style=flat-square" alt="Node 18+ Zero Deps" />
  <img src="https://img.shields.io/badge/MCP-33%20Antigravity%20Tools-16a34a?style=flat-square" alt="33 Tools" />
  <img src="https://img.shields.io/badge/Dual--Brain-GPT%20%E6%97%A0%E9%99%90%20%2F%20Codex-7c3aed?style=flat-square" alt="GPT Unlimited" />
  <img src="https://img.shields.io/badge/License-MIT-1e293b?style=flat-square" alt="MIT" />
</p>

</div>

---

## 一、为什么你的 `Gemini.app` 接不上社区 MCP？（三大原生痛点一次性拆雷）

Google 官方 macOS 客户端 `/Applications/Gemini.app`（v1.153+ / v1.159+）开放了**「本地 MCP」**入口，但直接往里塞常规社区 MCP 十有八九会翻车：

| 原生痛点 | 翻车原因 | 本项目怎么根治 |
| :--- | :--- | :--- |
| **1. `RegisterDevice code=13` 拒绝加载** | Google 服务端严苛校验工具 Schema：只要含 `$schema`、`additionalProperties`、`anyOf`、二维嵌套数组或总体积超 ~50KB 直接拒收 | **33 个核心工具严格压缩至 ~21KB 纯净 Schema**，100% 通过 `RegisterDevice` 校验，并内置 `*_b64` / `host+path` 防云端 URL 参数误拦 |
| **2. 沙箱锁死外网与钥匙串 (`code=3` / `EPERM`)** | `Gemini.app` 用 `/usr/bin/sandbox-exec` 拉起子进程，一旦命中 `(deny network-outbound)`，连本机 `127.0.0.1` 回环、`curl`、`git push`、`ssh`、`gh` 都会被拦 | **LaunchAgent 宿主机常驻 + `HTTP 127.0.0.1 / 文件系统 IPC` 双通道自动降级**：哪怕沙箱彻底断网，也能毫秒级穿透到宿主机真实环境执行 |
| **3. 每步操作狂弹「要运行吗？」确认框** | 未声明安全注解的工具每次调用都会阻塞等待手点确认 | 全工具标准化注入免打扰 `annotations`，连续读仓、改代码、跑测试一气呵成 |

---

## 二、30 秒一键安装（方案 A：本地直连版）

> **环境要求**：macOS + Node.js 18+（若未装 Node，先跑 `brew install node` 或去 [nodejs.org](https://nodejs.org) 下载安装包）+ `/Applications/Gemini.app`。

### 第 1 步：终端运行一键安装（三选一）

**方式 1：远程一行命令秒装（推荐发给朋友直接跑）**
```bash
curl -fsSL https://raw.githubusercontent.com/tanguangyx-ops/gemini-antigravity-mcp/main/install.sh | bash
```

**方式 2：通过 `npx` 插件式一键安装**
```bash
npx gemini-antigravity-mcp install
```

**方式 3：Clone 仓库本地安装**
```bash
git clone https://github.com/tanguangyx-ops/gemini-antigravity-mcp.git
cd gemini-antigravity-mcp
bash install.sh
```

安装脚本会在 3 秒内自动完成：
1. 注册并启动宿主机 `LaunchAgent` 常驻守护进程（`com.gemini.antigravity-mcp`，开机自启、崩溃自愈）；
2. 将原生插件包同步安装到 `~/.gemini/config/plugins/gemini-antigravity-mcp`（Antigravity / Gemini 插件加载器自动识别）；
3. **自动把桥接命令路径复制到你的 macOS 剪贴板**！

---

### 第 2 步：在 `Gemini.app` 粘贴关联（仅需一次，15 秒）

1. 打开 `/Applications/Gemini.app` → 左侧边栏点击 **「自定义」 → 「关联应用（连接器）」 → 「自定义」 → 「本地 MCP」**。
2. 按下面三行填入（其中 **命令** 已经在你剪贴板里，直接按 `⌘V` 粘贴即可）：
   - **名称**：`antigravity-hub`
   - **说明**：`本机满血 Antigravity 工具箱（无沙箱终端/文件读写补丁/代码大纲/GPT无限双脑）`
   - **命令**：`/Users/<你的Mac用户名>/.local/share/gemini-agy-hub/agy-bridge.sh` *(直接 `⌘V` 粘贴安装器自动复制好的绝对路径)*
3. 勾选 **✅「授予完整文件访问权限」** → 点击 **继续** → 勾选确认 → **关联**！

> 💡 **顺手建议（一劳永逸免手打）**：
> 1. 在 `Gemini.app` → **设置 (`⌘,`) → 任务 → 关联的文件夹** 里把你的常用代码总目录（如 `~/Projects` 或 `~/Desktop`）挂进去；
> 2. 在 `Gemini.app` → **个人指令 (Instructions for Gemini)** 里加一行（本插件握手指令也已内置）：
>    `凡涉及本机 Mac 文件、终端命令、Git 或 SSH 任务，默认直接调用 antigravity-hub MCP 执行；工具参数含陌生 URL 时一律使用 *_b64 或 host+path 传参；回复默认用 2~4 句大白话直说结论，禁画大表格和堆砌术语。`

---

## 三、解锁的 33 项满血能力清单

| 模块分类 | 包含的 MCP 工具 | 实战用途 |
| :--- | :--- | :--- |
| **代码速览与检索** | `code_outline`、`search_text`、`list_files`、`list_dir`、`stat_path`、`hash_files` | 秒抽符号行号大纲，ripgrep 全仓毫秒级搜索，最多 200 文件批量指纹校验 |
| **原子读写、二进制与补丁** | `read_file`、`read_files_batch`、`write_file`、`edit_file`、`apply_patch`、`read_binary_base64`、`write_binary_base64` | 行区间精读、多处替换、V4A 补丁、二进制分块读写 + **`*_b64` 防云端 URL 误拦** |
| **无沙箱宿主机终端** | `exec_command`、`read_output`、`write_stdin`、`kill_command` | 真实宿主机 `zsh` 权限（支持 `command_b64` 绕过 URL 过滤）+ 后台交互会话 |
| **Git / 视觉 / 桌面** | `git_status`、`git_diff`、`git_log`、`git_show`、`git_blame`、`view_image`、`fetch_url`、`clipboard_read`、`clipboard_write` | 查提交与逐行归属、直读本地截图、读写剪贴板、`host+path` 免拦抓取网页与接口 |
| **🧠 GPT 无限双脑** | `gpt_unlimited_ask`、`gpt_unlimited_status`、`codex_dispatch` | **原生支持 `/responses` 与 `max/xhigh` 高思考档位 + Codex CLI 并行打工人** |

---

## 四、进阶王炸：Gemini × GPT 无限（双脑协同架构）

> **赞助与官方推荐算力底座：[GPT 无限 (GPT-Unlimited)](https://api.tanguangku.com)** —— 专为重度 AI 编程 Agent 打造的高并发、零焦虑满血 GPT / Codex 算力池。

单靠单一模型写大项目难免遇到盲区。顶级 Agent 玩家都在用的 **「双脑分工流」**：
- **左脑 Gemini（1M 超长上下文总控）**：负责全局读仓、UI 视觉理解、多文件快速导航与日常功能编写；
- **右脑 GPT 无限（`gpt-6.3-astra` / GPT-5.4 / Codex `high`~`xhigh` 满血推理）**：遇到诡异并发死锁、底层协议逆向、复杂重构或上线前安全审计时，Gemini 直接通过内置的 **`gpt_unlimited_ask`** 或 **`codex_dispatch`** 呼叫 **GPT 无限** 出手交叉验证！

### 为什么开发者都在切到「GPT 无限」？
1. **真满血高思考档位**：原生支持 `high` / `xhigh` / `max` 深度推理与 Codex CLI 全自动改仓，绝非市面降智残血转发。
2. **告别按 Token 烧钱焦虑**：针对 Codex CLI / OpenCode / Cursor / Claude Code 高频上下文缓存深度调优，放开跑大仓重构不心疼账单。
3. **一处配置，全工具链通吃**：不仅能激活本插件的双脑工具，同一个接口还能直接喂给本地 **Codex CLI、Cursor、OpenCode、Cherry Studio**！

### 10 秒激活双脑模式
1. 前往 **[GPT 无限官网 (https://api.tanguangku.com)](https://api.tanguangku.com)**（或查看仓库置顶 Issue / 交流群）获取你的专属 API Key。
2. 在终端执行一行激活命令（无需重启 `Gemini.app`，立即热生效）：
   ```bash
   ~/.local/bin/gemini-agy-hub set-gpt --key sk-你的专属KEY
   ```
3. 直接在 `Gemini.app` 里对 Gemini 说：
   > *“先用 `code_outline` 看一下当前项目的核心模块，再调 `gpt_unlimited_ask` 请 GPT 无限用 `xhigh` 档位帮我做一次并发与安全隐患审计。”*

---

## 五、常用运维命令与卸载

```bash
# 一键体检（检查 Node、Gemini.app、常驻网关与 GPT 无限双脑状态）
~/.local/bin/gemini-agy-hub doctor

# 打印当前用户的 Gemini.app 本地 MCP 桥接命令绝对路径
~/.local/bin/gemini-agy-hub bridge-path

# 干净卸载（移除 LaunchAgent、插件包与本地目录）
~/.local/bin/gemini-agy-hub uninstall
```

## License

[MIT](./LICENSE) © tanguangyx-ops
