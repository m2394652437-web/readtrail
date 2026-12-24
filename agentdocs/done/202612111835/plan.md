# 目的
阶段 2（`work_10`）：在全原生 EPUB / Markdown / TXT 阅读器（`desktop/text_reader.h` + `desktop/TextCanvas.qml`）中补齐原生流式 **AI 对话（询问 / 翻译）与 AI 设置面板**，直接对接本地服务端 `ai.mjs`（`/api/ai/settings`、`/api/ai/chat` SSE 流式回复、`/api/ai/codex-*`），复原 Web 端 AI 阅读体验，全程零 WebEngine 依赖。

## Assets
- 历史工作档案文件夹: `./agentdocs/`
- 已归档的记录: `./agentdocs/done/`
- 放置正在进行的工作的记录: `./agentdocs/working/`
- 当前任务工作树: `./agentdocs/working/work_10`

## 总体计划
扩展 `desktop/TextCanvas.qml` 划词浮窗增加「询问」「翻译」按钮，在 `desktop/text_reader.h` 中实现原生 SSE 流式解析与多轮 AI 对话侧栏（支持 Markdown 回复渲染、多轮追问、一键存为笔记、结束对话）以及阅读设置内的「AI 设置」折叠区（支持 API / Codex 接入方式、OpenRouter 免费模型一键填充、Codex 账号授权用系统浏览器打开、消息模板编辑与保存）。

### 步骤1：划词浮窗接入「询问」「翻译」与顶栏「AI 对话」按钮
- 在 `desktop/TextCanvas.qml` 的选区操作浮窗中新增「询问」「翻译」按钮（点击时发出信号/调用 `textBridge.startAiAction("ask" | "translate", blockIndex, startOffset, endOffset, selectedText)` 并关闭浮窗）。
- 在 `NativeTextReader` 顶栏右侧新增「AI 对话」面板切换按钮（有活跃对话时自动显示，或在点击「询问」/「翻译」后自动展开右侧 AI 对话面板）。

### 步骤2：实现原生 AI 对话侧栏与 SSE 流式解析（`desktop/text_reader.h`）
- 对接 `POST /api/ai/chat`（携带 `Origin: <origin>` 头与 JSON 请求体 `{ action, book, chapter, excerpt, messages }`，完全对齐 `src/ai-reader.ts` 和 `ai.mjs`）。
- 增量解析 `QNetworkReply::readyRead` 的 UTF-8 SSE 数据流（处理跨 chunk 拆行、`data: [DONE]` 与错误帧），实时将回复增量渲染到对话区（使用 `QTextBrowser::setMarkdown` 或轻量化 Markdown 渲染展示助手回复，保持滚动跟随）。
- 支持多轮追问输入框（`Enter` 发送、`Shift+Enter` 换行）、`发送`、`存为笔记`（将选区摘录与 AI 对话整理写入当前书笔记并同步 `/api/records/<id>`）、`结束对话`（中止进行中的网络请求并清空对话）、状态提示。
- 切换书籍或退出阅读器时自动中止未完成的 AI 请求并重置对话。

### 步骤3：在阅读设置面板接入「AI 设置」（`desktop/text_reader.h`）
- 在阅读设置侧栏底部新增可折叠「AI 设置」区域，打开时从 `GET /api/ai/settings` 拉取配置（同时支持 `GET /api/ai/codex-models`、`GET /api/ai/codex-status`）：
  - 接入方式下拉框：`模型 API` / `Codex（ChatGPT 账号）`；
  - API 字段：地址、一键「用 OpenRouter 免费模型」、密钥（密码框，留空不改）、模型名；
  - Codex 字段：Codex 模型下拉框、推理强度（Effort）下拉框、「登录 ChatGPT」按钮（调用 `POST /api/ai/codex-login` 并用 `QDesktopServices::openUrl` 打开授权链接）；
  - 可折叠「消息模板」区（询问/翻译的系统提示词与用户消息模板）；
  - 「保存」按钮（`PUT /api/ai/settings`，携带 `Origin` 头）与状态反馈。

### 步骤4：测试、编译与独立代码审核
- 层级 1：`node --test test/*.test.mjs` 全部通过（103/103）。
- 层级 2：`moc` + `c++ -std=c++20 -fPIC -O2 -Wall -Wextra -Werror` 0 错误 0 警告编译通过；`ldd` 确认仍无 `WebEngine` 依赖；`qmllint desktop/TextCanvas.qml` 退出码 0。
- 层级 3：`QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark` 通过（`warm_within_100ms=20/20`）；用本地 mock/真实 `serve.mjs` 离屏端到端测试 AI 设置读取/保存、划词触发「翻译」/「询问」SSE 流式回复解析、多轮追问与「存为笔记」写入 `/api/records/<id>`，0 QML 错误、0 崩溃。
