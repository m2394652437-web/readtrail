# 目的
阶段 2（`work_10`）：在全原生 EPUB / Markdown / TXT 阅读器（`desktop/text_reader.h` + `desktop/TextCanvas.qml`）中补齐原生流式 **AI 对话（询问 / 翻译）与 AI 设置面板**，直接对接本地服务端 `ai.mjs`（`/api/ai/settings`、`/api/ai/chat` SSE 流式回复、`/api/ai/codex-*`），全程零 WebEngine 依赖。

## 总体计划
扩展 `desktop/TextCanvas.qml` 划词浮窗增加「询问」「翻译」按钮，在 `desktop/text_reader.h` 中实现原生 UTF-8 安全 SSE 流式解析器与多轮 AI 对话侧栏（支持 Markdown 增量渲染、多轮追问、一键存为笔记、结束对话、切换书籍/退出安全中止）以及阅读设置底部可折叠「AI 设置」区域（支持 API / Codex 接入方式、OpenRouter 免费模型一键填充、Codex 模型/推理强度与 ChatGPT 授权系统浏览器打开、可折叠消息模板编辑与保存）。

- [x] 步骤1：划词浮窗接入「询问」「翻译」与顶栏「AI 对话」按钮
  - 做了:
    - 在 `desktop/TextCanvas.qml` 选区操作浮窗中新增「询问」「翻译」按钮，点击后调用 `textBridge.startAiAction("ask" | "translate", blockIndex, startOffset, endOffset, selectedText)` 并清除选区、关闭浮窗；同步更新浮窗边界估算宽度（`estW`）。
    - 在 `TextBridge` 新增 `startAiAction`、`aiActionRequested` 信号、`origin()`、`chapterTitleForBlock(int)`（EPUB 返回章节标题、Markdown 返回最近标题、TXT 为空）及 `syncNow()`。
    - 在 `NativeTextReader` 顶栏右侧新增「AI 对话」切换按钮（`aiChatToggle_`，默认隐藏，活跃对话时显示，结束对话时隐藏）与侧栏第 5 页 `PageAiChat`。
  - 关键决策:
    - 与 Web 端保持一致：未配置 AI 时点击「询问」「翻译」自动打开阅读设置并展开「AI 设置」折叠区，提示「先填好 AI 地址和模型名。」并聚焦待填项。

- [x] 步骤2：实现原生 AI 对话侧栏与 SSE 流式解析（`desktop/text_reader.h`）
  - 做了:
    - 实现 `AiSseParser`（字节级缓冲按 `\n` 切分完整行并兼容 `\r\n`，天然避免跨 chunk 拆分多字节 UTF-8 字符产生乱码；支持 `data: [DONE]`、OpenAI/OpenRouter 错误帧、以及流结束 `flush()`）。
    - 实现 `AiChatInputEdit`（继承 `QPlainTextEdit`，`Enter` 发送、`Shift+Enter` 换行）。
    - 实现 `NativeTextReader::buildAiChatPanel()` 与流式请求逻辑：对接 `POST /api/ai/chat`（携带 `Origin` 头和 `{ action, book, chapter, excerpt, messages }`），使用独立 `QNetworkAccessManager aiNetwork_`（Chat 请求 180s 超时，避免长回复被普通请求的 20s 超时打断），增量接收 `readyRead` 并以 40ms 节流调用 `QTextBrowser::setMarkdown` 渲染回复且自动滚动跟随。
    - 支持多轮追问、`发送`/`停止`（中止时保留已收到的部分回复，未收到内容时撤销未回答问题并还原输入框）、`存为笔记`（优先存选中的回复片段，否则整理整段对话并关联原文 `excerpt` 与 `at`，写入笔记并调用 `bridge_.syncNow()` 同步 `/api/records/<id>`）、`结束对话`。
    - 在 `openBook`、`openBookJson`、`leave` 及 `~NativeTextReader` 中均安全中止进行中的 AI 请求（封装 `cancelReply()` 先 `disconnect(this)` 再 `abort()` + `deleteLater()`，避免 `abort()` 同步触发 `finished` 槽造成重入或读取已关闭设备）。
  - 关键决策:
    - 使用单个 `QTextBrowser` 统一渲染对话 Markdown，既零 WebEngine 依赖、滚动平滑，又支持用户自由划选任意回复文本存为笔记。
  - 注意:
    - 离屏端到端测试初期暴露了 `QNetworkReply::abort()` 同步触发 `finished` 槽的隐患，已通过 `cancelReply()`（先 `disconnect(this)` 再 `abort()`）和所有 `finished` 槽对 `OperationCanceledError` 的提前返回彻底修复。

- [x] 步骤3：在阅读设置面板接入「AI 设置」（`desktop/text_reader.h`）
  - 做了:
    - 在 `buildSettingsPanel()` 底部新增可折叠「AI 设置」区域，对接 `GET /api/ai/settings`、`PUT /api/ai/settings`、`PATCH /api/ai/settings`、`GET /api/ai/codex-models`、`GET /api/ai/codex-status`、`POST/GET /api/ai/codex-login`（所有请求统一通过 `makeAiRequest()` 携带 `Origin` 头与 `Cache-Control: no-store`）。
    - 支持接入方式切换：`模型 API`（地址、一键「用 OpenRouter 免费模型」填入 `https://openrouter.ai/api/v1` + `openrouter/free`、密钥密码框留空不改、模型名）与 `Codex（ChatGPT 账号）`（Codex 模型下拉框、推理强度下拉框、登录状态检测、「登录 ChatGPT」设备授权轮询并用 `QDesktopServices::openUrl` 打开授权链接）。
    - 新增可折叠「消息模板」区，支持编辑询问/翻译的系统提示词与用户消息模板并一并保存。
    - 保存设置时先中止挂起的 `GET /api/ai/settings` 请求，避免竞态覆盖刚保存的值。
  - 关键决策:
    - 所有请求路径、JSON 字段、`Origin` 头、OpenRouter 预设文案与 `ai.mjs` / `src/ai-reader.ts` 保持 100% 一致。

- [x] 步骤4：测试、编译与独立代码审核
  - 做了:
    - 层级 1：`node --test test/*.test.mjs` 103/103 全部通过。
    - 层级 2：`/usr/lib/qt6/moc` + `c++ -std=c++20 -fPIC -O2 -Wall -Wextra -Werror` 0 错误 0 警告编译通过；`ldd` 确认无 `WebEngine` 依赖；`/usr/lib/qt6/bin/qmllint desktop/TextCanvas.qml` 退出码 0。
    - 层级 3：`QT_QPA_PLATFORM=offscreen PORT=4189 ./desktop/start.sh --benchmark` 通过（`warm_within_100ms=20/20`）；离屏端到端测试对接真实 `ai.mjs` 与跨 chunk 拆分 UTF-8/SSE 行的上游 mock 服务，验证 AI 设置读写、OpenRouter 预设、Codex 模型/状态/登录、`POST /api/ai/chat` 翻译与多轮追问 SSE 流式拼接、存为笔记同步 `/api/records/<id>` 与结束对话，全部通过（`E2E_AI_ALL_PASSED`），0 QML 错误、0 崩溃。
    - 下一步：启动独立 `self` 审核子 agent 按 `./agentprompts/REVIEW.md` 审核并输出 `./agentdocs/working/work_10/review.md`。
