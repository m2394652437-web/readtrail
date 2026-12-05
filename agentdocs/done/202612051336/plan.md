# 目的

把 AI 回复的 Markdown 渲染移出 `src/main.ts`，集中维护块级和行内规则。保留回复的 HTML 结构、流式显示和链接限制。

## Assets

任务记录为 `agentdocs/working/work_1`，代码工作树为 `.reader-worktrees/refactor-ai-markdown`，基线为 `136af39`。

## 总体计划

### 步骤1

提取 `src/ai-markdown.ts`，只导出 `renderMarkdown`。复用现有规则，列表连续空行一次跳过，避免为每个空行复制后续行并反复扫描。保持安全文本节点、http/https 链接限制和已有 DOM 结构。

### 步骤2

让 `src/main.ts` 通过新模块渲染流式回复，保持对话 UI、请求和保存行为。

### 步骤3

运行完整测试、类型诊断对照及 Chromium 新旧渲染对比，覆盖流式片段、正文、列表连续空行、嵌套列表、表格、引用、代码、链接及原始 HTML 文本。确认新模块进入 Android 网页资源和 Service Worker 文件清单。
