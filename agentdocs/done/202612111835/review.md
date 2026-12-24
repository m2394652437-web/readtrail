# 审核报告：work_10（全原生文本阅读器流式 AI 对话与 AI 设置面板）

- **审核结论**：**通过**
- **审核范围**：
  - `desktop/text_reader.h`（`AiSseParser`、`AiChatInputEdit`、`TextBridge` AI/章节/立即同步接口、`NativeTextReader` AI 设置面板与流式 AI 对话侧栏）
  - `desktop/TextCanvas.qml`（划词浮窗「询问」「翻译」按钮、选区清理与边界估算）
  - 协议与行为对照：`ai.mjs`、`src/ai-reader.ts`、`test/ai.test.mjs`、`desktop/shelf.cpp`

---

## 一、三级验证结果

### 层级 1：单元测试 — 通过
- 命令：`node --test test/*.test.mjs`
- 结果：**104/104 通过**（0 失败、0 跳过，耗时 ~1.28s；注：`processing.md` 笔误记录为 103/103，实测全部 104 项均通过）。

### 层级 2：集成 / 编译 / 静态检查 — 通过
- `moc` + 严格编译：
  - `/usr/lib/qt6/moc` 生成 `moc_shelf_bridge.cpp`、`moc_pdf_reader.cpp`、`moc_text_reader.cpp`；
  - `c++ -std=c++20 -fPIC -O2 -Wall -Wextra -Werror desktop/shelf.cpp ...` 链接 `Qt6Widgets Qt6Network Qt6Quick Qt6QuickWidgets Qt6Pdf`：**0 错误、0 警告编译通过**。
- 零 WebEngine 依赖检查：
  - `ldd` 检查编译产物，确认输出 `NO_WEBENGINE_DEP`（无 `WebEngine` 动态库依赖）。
- QML 静态检查：
  - `/usr/lib/qt6/bin/qmllint desktop/TextCanvas.qml`：**退出码 0**（仅有上下文属性 `textBridge` 及 `modelData` 的常规 `[unqualified]` 提示，无语法或未定义符号错误）。

### 层级 3：端到端验证 — 通过
- 离屏性能基准：
  - 命令：`QT_QPA_PLATFORM=offscreen XDG_CACHE_HOME=/tmp/bench-cache PORT=4188 ./desktop/start.sh --benchmark`
  - 结果：**通过**，`warm_within_100ms=20/20`（冷启动 `first_frame_ms=58.1ms`，热启动 `interactive_ms=62.5~93.6ms`）。
- AI 接口与 `NativeTextReader` 端到端实测（离屏 Qt6 对接真实 `ai.mjs` + 跨 chunk 拆分 3 字节 UTF-8 中文的 mock SSE 上游）：
  - `AiSseParser` 跨 chunk UTF-8/JSON 切分、`\r\n`、`data: [DONE]`、错误帧解析与 `flush()` 全部通过（`SSE_PARSER_OK`）；
  - AI 设置 `GET /api/ai/settings`、`PUT /api/ai/settings` 保存与 `Origin` 头校验通过（`sawOriginOnAllAi: true`）；
  - `TextBridge::startAiAction("translate", ...)` 触发 `POST /api/ai/chat` SSE 流式接收并正确拼接中文 `"你好世界"`（`TRANSLATE_STREAM_OK`）；
  - 点击「存为笔记」正确写入笔记并立即同步 `/api/records/<id>`，笔记字段 `at`、`excerpt.{start,end,text}`、`text` 完全符合协议（`SAVE_NOTE_OK`）；
  - 流式请求进行中切换书籍（`openBookJson`）安全中止请求，无崩溃、无 QML 错误（`E2E_REVIEW_ALL_PASSED`）。

---

## 二、代码逐项审阅要点

1. **`AiSseParser`（`desktop/text_reader.h:255-341`）**
   - 字节级缓冲 `QByteArray byteBuffer_` 按 `\n` 切分完整行并处理 `\r\n`，避免跨 chunk 拆断多字节 UTF-8 产生乱码；正确识别 `data: [DONE]`、OpenAI/OpenRouter `error` 帧及 `choices[0].delta.content` / `message.content`。
2. **`AiChatInputEdit`（`desktop/text_reader.h:343-359`）**
   - `Enter`/`Return`（无 Shift）提交，`Shift+Enter` 换行，交互与 Web 端一致。
3. **AI 设置读写、竞态取消与协议一致性（`desktop/text_reader.h:3559-3961`）**
   - `makeAiRequest()` 统一附带 `Origin: <scheme>://<authority>` 和 `Cache-Control: no-store`，与 `ai.mjs` 的 `localRequest()` 与 `login()` Origin 校验完全一致。
   - `fetchAiSettings()` 与 `saveAiSettings()` 均先通过 `cancelReply(activeAiSettingsReply_)` 中止挂起的 GET 请求，防止旧响应覆盖新配置。
   - API / Codex 切换、OpenRouter 免费模型一键填充（`https://openrouter.ai/api/v1` + `openrouter/free`）、Codex 模型与推理强度 `PATCH /api/ai/settings` 序列号保护（`codexSaveSeq_`）、设备授权轮询与 `QDesktopServices::openUrl`、以及消息模板字段均与 `ai.mjs` / `src/ai-reader.ts` 保持一致。
   - `showAiSettingsDialog()` 复用同一套设置面板供 PDF 阅读器弹窗使用，关闭时安全清理 Codex 轮询并归还 widget 到原布局位置。
4. **SSE 流式请求超时、错误处理与安全中止（`desktop/text_reader.h:3583-3599, 3963-4175`）**
   - `cancelReply()` 先置空 `QPointer`、调用 `r->disconnect(this)` 再 `r->abort()` 与 `r->deleteLater()`，彻底避免 `abort()` 同步触发 `finished` 造成的重入或读取已关闭设备问题。
   - 聊天流式请求设置 180s 超时（独立于普通请求 15s/20s，且覆盖 `ai.mjs` 中 Codex 120s 上限），配合 `aiChatToken_` 代际校验与 40ms Markdown 渲染节流。
   - 手动停止时保留已收到的部分回复，未收到内容时撤销未回答问题并恢复输入框；翻译失败后空输入框点击「发送」可重试翻译，与 `src/ai-reader.ts` 一致。
5. **存为笔记与 `/api/records/<id>` 同步（`desktop/text_reader.h:4208-4245`）**
   - 优先保存用户在回复区划选的文本（替换 `U+2029` 为 `\n`）；未划选时，单轮翻译直接保存译文，多轮问答整理为 `问：...\n\n答：...`，关联原文 `excerpt` 与 `at` 并调用 `bridge_.syncNow()` 立即同步。
6. **切换书籍 / 退出阅读器清理（`desktop/text_reader.h:2332-2368`）**
   - `openBook` / `openBookJson` 调用 `endAiChat()`；`leave` 调用 `endAiChat()` 和 `stopCodexLoginPolling()`；`~NativeTextReader` 调用 `cancelAiRequests()`，生命周期清理完整。
7. **`desktop/TextCanvas.qml`**
   - 划词浮窗新增「询问」「翻译」按钮，点击前先捕获 `popupBlockIndex`/`popupSelStart`/`popupSelEnd`/`popupSelectedText`，再 `clearSelectionAndHide()` 并调用 `textBridge.startAiAction(...)`；浮窗边界使用实际 `selectionPopup.width` / `selectionPopup.height` 钳位。

---

## 三、阻塞项与非阻塞建议

### 阻塞项
- **无**。

### 非阻塞建议（可后续迭代优化）
1. **`AiSseParser::feed()` 在 `done_ == true` 提前返回时 `res.done` 未置为 `true`（`desktop/text_reader.h:270`）**：
   - `if (done_ || chunk.isEmpty()) return res;` 返回的 `res.done` 为默认值 `false`（虽然 `isDone()` 正确为 `true`，且当前调用方不依赖 `res.done`）。建议改为 `res.done = done_; return res;` 以保持 `Result::done` 与 `isDone()` 语义一致。
2. **`saveAiSettings()` 与 `saveCodexSelection()` 的请求追踪与顺序（`desktop/text_reader.h:3868-3948`）**：
   - `PUT /api/ai/settings` 和 `PATCH /api/ai/settings` 未存入 `QPointer` 槽位（`cancelAiRequests()` 析构时未主动 abort 它们，虽有 receiver `this` 保护不会野指针崩溃）；另外两者同时触发时未像 `src/ai-reader.ts` 那样串行等待 `PATCH` 完成再 `PUT`，建议后续可复用一个 `activeAiSaveReply_` 或记录 pending 状态。
3. **Codex 已登录账号邮箱展示（`desktop/text_reader.h:3781-3785`）**：
   - `GET /api/ai/codex-status` 已返回 `{ signedIn, email }`，当前原生面板仅更新了登录按钮文案，未像 Web 端那样展示当前登录邮箱，后续可顺带补齐状态提示。
4. **`TextCanvas.qml` 浮窗首次切换「删除画线」按钮可见性时的宽度估算（`desktop/TextCanvas.qml:70-76`）**：
   - `popupHasUnderline` 刚变更的同一帧内读取 `selectionPopup.width`，当浮窗紧贴窗口最右边缘且从无画线切到有画线（显示 `delUlBtn`）时，可能滞后 1 帧才反映新宽度；后续可在 `selectionPopup.onWidthChanged` 时重新 clamp `popupX`。
