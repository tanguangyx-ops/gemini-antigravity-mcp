---
name: antigravity-dual-brain
description: Use Gemini Hub to inspect a local project, edit files, verify tests and optionally request an authorized second review.
---

# Gemini Hub 项目协作

1. 用 workspace_overview 核对项目和 Git 状态，按需阅读相关文件。
2. 用 edit_file 或 apply_patch 做小范围改动，核对 Git 差异和可用快照。
3. 在用户指定的目录运行测试。后台命令保留编号，用 read_output 查看退出码和实际通过数。
4. 用户要求外部复核且允许共享相关内容时，再用已配置的 gpt_unlimited_ask 或 codex_dispatch。只发送必要的项目片段。
