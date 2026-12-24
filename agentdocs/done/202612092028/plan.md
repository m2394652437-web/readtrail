# 目的
阶段 1：将 Linux 桌面原生应用升级为「混合架构单窗口」（Qt 原生书架 + 持久化可预热的 `QWebEngineView` 复用 Web 端完整阅读器），并实现原生的返回/关闭保存、外部链接系统浏览器打开、Markdown 原生导出、隐藏浏览器默认右键菜单以及浅色/深色/跟随系统主题同步（需求 A）。

## Assets
- 历史工作档案文件夹: `./agentdocs/`
- 已归档的记录: `./agentdocs/done/`
- 放置正在进行的工作的记录: `./agentdocs/working/`
- 当前任务工作树: `./agentdocs/working/work_3`

## 总体计划
保留高性能 Qt 原生书架与 `--benchmark` 能力，用 `QStackedWidget` 实现单窗口书架/阅读页切换；用 `QWebEngineView` 替换旧的 `QTextBrowser`/`QPdfView` 实现，通过轻量 JS 桥接层复用 Web 端全部阅读能力（排版、主题、侧边笔记/自由便签、AI 对话、EPUB/PDF），并在书架首屏后静默预热以实现快速开书；将 Web 端外观主题实时同步到原生书架。

### 步骤1：更新桌面端构建脚本依赖
- 修改 `desktop/start.sh`：将 `pkg-config` 模块替换为 `Qt6Widgets Qt6Network Qt6WebEngineWidgets`（移除 `Qt6Pdf` 和 `Qt6PdfWidgets`）。
- 确保 `desktop/start.sh` 的编译缓存检测覆盖所有桌面端头文件/源文件。

### 步骤2：Web 端桌面壳桥接与复用切书支持
- 修改 `src/reader-platform.ts`：
  - 新增 `desktop` 平台能力检测（检测宿主注入的 `window.ReadtrailDesktop`），提供 `close()`、`left()`、`setTheme(mode)`、`ready()`、`setTitle(title)` 等方法，且保持 `onComputer` 语义不变（保留桌面端 AI、本地同步、Markdown 导出、本机字体等全部能力）。
- 修改 `src/main.ts`：
  - 支持 `/?desktop=1`（空预热模式：加载阅读器框架但不自动展开 Web 书架、也不自动打开上次书籍）与 `/?desktop=1&book=<id>`。
  - 在桌面壳模式下：
    - 点击 `#library`（阅迹/书架）按钮时，不展开 Web 书架，而是调用 `endSession()` + flush 同步当前书籍记录，然后通知 `readerPlatform.desktopClose()` 返回原生书架。
    - 暴露 `window.__readtrailDesktopOpenBook(bookId)`：在同一个预热页面内直接切换书籍（先结束旧会话并同步，再确保书库元数据存在后调用 `openBook(bookId)`）。
    - 暴露 `window.__readtrailDesktopLeave()`：供宿主关窗或返回前调用，完成会话结束与记录同步后回调 `readerPlatform.desktopLeft()`。
    - 打开书籍成功后同步书名给宿主（`readerPlatform.desktopTitle(title)`）。
- 修改 `src/reader-controls.ts`：
  - 应用和切换外观主题（`''` 跟随系统 / `'light'` / `'dark'`）时，同步调用 `readerPlatform.desktopSetTheme(theme)`。

### 步骤3：用 `QWebEngineView` 重写 `desktop/reader.h`
- 移除旧的 `QTextBrowser` / `QPdfView` 实现，构建 `WebReaderWidget`（继承 `QWidget`，无需 `Q_OBJECT` / `moc`）。
- 持久化 `QWebEngineProfile`：存储路径设为 `$XDG_DATA_HOME/readtrail/webengine`（默认 `~/.local/share/readtrail/webengine`），启用持久化本地存储、Cookie 与缓存，保证阅读偏好、IndexedDB 和 AI 设置跨重启保留。
- 通过 `QWebEngineScript`（`DocumentCreation`）注入 `window.ReadtrailDesktop` 桥接对象，通过带固定前缀的结构化消息由自定义 `QWebEnginePage::javaScriptConsoleMessage`（严格校验 `sourceID` 为本地 `origin`）接收并派发回调。
- 原生体验集成：
  - 外部链接（`acceptNavigationRequest` 与 `createWindow` 中非本地 `origin` 的 `http`/`https` URL）调用 `QDesktopServices::openUrl` 用系统浏览器打开。
  - 下载请求（`QWebEngineProfile::downloadRequested`，如导出 Markdown）弹出原生 `QFileDialog::getSaveFileName` 保存文件。
  - 禁用 Chromium 默认右键菜单：在自定义 `QWebEngineView::contextMenuEvent` 中拦截默认浏览器菜单（不阻断 Web 页面自身 JS `contextmenu` 划词浮窗；若在可编辑输入框中右键则提供最小化的复制/粘贴/剪切/全选原生菜单）。
  - 提供 `prewarm()`、`openBook(id, title)`、`leave(callback)` 接口。

### 步骤4：改造 `desktop/shelf.cpp` 为单窗口栈式切换 + 主题同步（需求 A）
- 在 `Window` 中使用 `QStackedWidget`：第 0 页为原生书架页面，第 1 页为 `WebReaderWidget`。
- 启动秒开原生书架；非 `--benchmark` 模式下，书架首次加载完成后延迟静默调用 `reader->prewarm()`。
- 点击书籍切换到第 1 页并调用 `reader->openBook(tile.id, tile.title)`，更新窗口标题；收到阅读器 `close` 通知后切回第 0 页，恢复窗口标题为「阅迹」并刷新书架。
- 重写 `Window::closeEvent`：若当前正在阅读页，先调用 `reader->leave(...)`（配 1.5s 超时兜底）优雅保存进度和会话后再关闭窗口。
- 实现主题同步（需求 A）：
  - 用 `QSettings("readtrail", "desktop")` 持久化主题设置（`""` / `"light"` / `"dark"`）。
  - 监听 `QGuiApplication::styleHints()->colorSchemeChanged` 与阅读器传来的主题变更，精确对齐 `style.css` 的浅色和深色色值（`--bg`, `--paper`, `--surface`, `--surface-2`, `--line`, `--line-strong`, `--ink`, `--ink-2`, `--ink-3`, `--accent`, `--accent-ink`, `--on-accent`），同时更新主窗口样式表与 `ShelfView` 自绘配色。
- 保持 `--benchmark` 模式行为与性能不受影响（基准模式下不创建/不预热 WebEngine）。

### 步骤5：测试与验收
- 层级 1（单元测试）：运行 `node --test test/*.test.mjs`，补充桌面桥接相关单元测试。
- 层级 2（集成测试）：执行 `./desktop/start.sh` 编译检查（`-Wall -Wextra` 无错误），验证 `serve.mjs` 返回的 JS 语法和接口正常。
- 层级 3（端到端测试）：运行 `./desktop/start.sh --benchmark` 确认原生书架性能正常；验证桌面应用启动、预热、开书、返回、主题持久化配置完整链路。
