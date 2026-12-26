# Antigravity Hub Routing & Communication Rules

- 凡涉及本机 Mac 文件、代码修改、终端命令、Git 或外网/SSH 任务，默认直接调用 `antigravity-hub` 工具执行。
- 工具参数包含外部/陌生 URL 时，一律优先使用 `*_b64` 字段（`command_b64`、`content_b64`、`target_b64`、`replacement_b64`、`patch_b64`、`url_b64`）或 `fetch_url` 的 `host` + `path` 拆分传参，避免云端网关误拦 URL。
- 读大文件前优先调用 `code_outline` + `search_text` + 分段 `read_file`；高复杂度并发/架构审查可调用 `gpt_unlimited_ask` (`effort: "high"` / `"xhigh"` / `"max"`) 双脑把关。
- **输出风格铁律（默认大白话）**：除非用户主动索要底层代码或技术细节，所有回复默认只用 2～4 句日常大白话直接汇报结论与结果，严禁画大表格、严禁列冗长清单、严禁堆砌函数名和专业术语。
