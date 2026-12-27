# Gemini Hub v1.3.0

让 Gemini.app 在 Mac 上查看工程、修改文件、运行测试，再把改动和退出码带回对话。一次连接可以使用 37 项本机 MCP 工具。菜单栏助手可以冻结写入，提醒你核对信息共享请求。

[下载 Mac 版](https://github.com/tanguangyx-ops/gemini-antigravity-mcp/releases/download/v1.3.0/Gemini-Hub-v1.3.0-macOS-arm64.zip) · [版本与校验文件](https://github.com/tanguangyx-ops/gemini-antigravity-mcp/releases/latest) · [安装与权限](desktop/README.md) · [English](README.en.md)

## 在 Gemini 里试一次

> 只读检查这个项目。列出我未提交的改动，找出受影响的测试，把建议运行的命令给我。

确认范围后，再让 Gemini 跑测试。命令转到后台时，用原任务编号查看输出。测试失败或超时，结果会保留退出状态。

## 安装和升级

1. 在 Apple 芯片的 Mac 上安装 Node.js 18 或更新版本，解压应用包，打开 **Gemini Hub.app**。菜单栏选择「复制本机 MCP 路径」。应用面向 macOS 13 及以上，采用本机临时签名，未经 Apple 公证。
2. 在 Gemini.app 的自定义应用中添加本地 MCP，名称填 `antigravity-hub`，命令粘贴刚复制的完整路径，参数留空。根据项目需要选择访问范围。
3. 已有同名连接时，检查命令路径，必要时编辑原连接。新版桌面路径以 `gemini-hub-1.3/agy-bridge.sh` 结尾。保留原连接可减少重复设置。

Gemini 会在需要时启动本机连接。是否调用 MCP 由 Gemini 决定。新装默认关闭自动确认。

## 常用功能

| 想做的事 | 工具 | 如何检查结果 |
| --- | --- | --- |
| 读代码、定位定义 | `workspace_overview`、`search_text`、`read_file` | 核对文件路径和行号 |
| 修改并检查 | `edit_file`、`apply_patch`、`git_diff` | 查看差异，需要时通过 `checkpoints_manage` 恢复支持的文件快照 |
| 跑测试、查后台输出 | `exec_command`、`read_output` | 核对退出码、通过和失败数量 |
| 了解其他本机服务 | `mcp_hub` | 先列出可用服务，再明确要调用的工具 |

[查看全部工具名称](desktop/GeminiLocal/tools.json) · [查看工具声明](src/server.mjs)

## 两种确认卡

**普通工具授权**有「允许一次」和「始终允许」。如自行开启桌面 Turbo 并授予辅助功能访问，助手可对匹配的本机 Hub 工具选择「始终允许」，包括写入、命令和删除。关闭 Turbo 不会撤销已保存的权限。

**信息共享**只有「不允许」和「允许」。构建 133 会提示你在 Gemini 核对。即使没打开菜单栏主程序，启用 Turbo 的后台助手也会在遇到待核对的共享卡时显示「Hub · 待确认」。点击可回到 Gemini。系统授权和其他服务仍由你处理。

**临时测试文本自动确认**是单独的可选项，默认关闭。启用后，助手可以在 Turbo 下为符合条件的本机测试文本写入选择一次「允许」。Gemini 可能省略正文，启用前请阅读[适用范围](desktop/README.md)。

## 可选的网关和开发方式

只使用桌面本机连接时，可跳过网关安装。已有命令行网关的用户可从本项目目录运行 `bash install.sh` 升级。默认控制台为 `http://127.0.0.1:28795/ui`。安装会更新本机服务和插件目录。桌面助手使用独立的 28796 端口。

远程客户端需自行配置可访问的 HTTPS 地址，用控制台生成有效期两分钟的一次性配对码。只需读取时选 `/mcp/ro`。桌面 Turbo 的工具授权限于本机 Gemini 界面。旧版文件队列已移除，命令行桥接需要能连到本机网关。

可选的 GPT 无限服务和 Codex 协作需要另行配置。使用前核对将发送的材料与服务地址。[项目服务](https://api.tanguangku.com) · 交流 QQ 群 877852073

运行 `npm test` 检查网关，运行 `npm run test:desktop` 检查 Swift 模块，通过 `npm run build:desktop` 构建应用。构建需要 Swift 5.9 以上及 macOS SDK。

## 许可

[MIT](LICENSE) · 部分桌面组件改编自 [AutoGemini](https://github.com/Alvin-AIChip/AutoGemini)，保留其 [MIT 声明](desktop/LICENSE)。这是独立开源项目。
