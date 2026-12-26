---
name: antigravity-dual-brain
description: >-
  Full Antigravity host engineering workflow (code_outline, search_text, atomic edit_file/apply_patch,
  unsandboxed exec_command) combined with GPT-Unlimited (gpt_unlimited_ask / codex_dispatch) dual-brain
  code review and parallel execution.
---

# Antigravity Host Tools + GPT 无限双脑协同流

1. **先看结构再切片精读**：读大文件前优先调用 `code_outline` 与 `search_text` 定位行号，再用 `read_file(start_line, end_line)` 或 `read_files_batch` 读取关键区间。
2. **原子化改动**：单/多处精确替换用 `edit_file`；跨文件结构化修改用 `apply_patch`（支持 V4A `*** Begin Patch` 与标准 unified diff）。
3. **无沙箱宿主机验证**：所有测试、构建、联网请求（`curl` / `npm` / `pytest` / `git` / `gh` / `ssh`）统一通过 `exec_command` 在宿主机真实环境闭环验证。
4. **GPT 无限双脑交叉审计**：遇到高复杂度并发 Bug、核心架构方案重构或安全边界审查时，主动调用 `gpt_unlimited_ask`（或 `codex_dispatch`）征求 GPT 高思考档位的独立第二意见。
