# 目的
阶段 1：将 Linux 桌面原生应用升级为「混合架构单窗口」（Qt 原生书架 + 持久化可预热的 `QWebEngineView` 复用 Web 端完整阅读器），并实现原生的返回/关闭保存、外部链接系统浏览器打开、Markdown 原生导出、隐藏浏览器默认右键菜单以及浅色/深色/跟随系统主题同步（需求 A）。

## 总体计划
保留高性能 Qt 原生书架与 `--benchmark` 能力，用 `QStackedWidget` 实现单窗口书架/阅读页切换；用 `QWebEngineView` 替换旧的 `QTextBrowser`/`QPdfView` 实现，通过轻量 JS 桥接层复用 Web 端全部阅读能力，并在书架首屏后静默预热以实现快速开书；将 Web 端外观主题实时同步到原生书架。

- [x] 步骤1：更新桌面端构建脚本依赖
  - 做了:
    - 修改 `desktop/start.sh`，将 `pkg-config` 模块由 `Qt6Widgets Qt6Network Qt6Pdf Qt6PdfWidgets` 替换为 `Qt6Widgets Qt6Network Qt6WebEngineWidgets`。
    - 确认构建缓存检测已覆盖 `desktop/shelf.cpp`、`desktop/reader.h` 和 `desktop/start.sh`。
  - 关键决策:
    - 继续保持单文件编译方式（无 `moc` / `Q_OBJECT` 依赖），编译耗时短且无需额外构建工具。

- [x] 步骤2：Web 端桌面壳桥接与复用切书支持
  - 做了:
    - 修改 `src/reader-platform.ts`：新增 `DesktopReaderBridge` 类型与 `createReaderPlatform()` 工厂，检测宿主注入的 `window.ReadtrailDesktop`，暴露 `desktop`、`desktopClose()`、`desktopLeft()`、`desktopSetTheme(mode)`、`desktopReady()`、`desktopTitle(title)`，同时保持 `android` 与 `onComputer` 原有语义完全不变。
    - 修改 `src/reader-controls.ts`：在 `theme.onchange` 与 `applyPreferences()` 中同步调用 `readerPlatform.desktopSetTheme(theme.value)`，实时通知桌面宿主更新主题。
    - 修改 `src/main.ts`：
      - 支持 `/?desktop=1` 空预热模式与 `/?desktop=1&book=<id>` 直接开书模式，不自动展开 Web 书架、不自动打开上次书籍，就绪后调用 `readerPlatform.desktopReady()`。
      - 在桌面壳模式下将 `#library` 按钮调整为返回原生书架（点击时先 `endSession()` + 取消防抖并立即同步 record 与 lastBook，再通知 `readerPlatform.desktopClose()`），并拦截 `reader:open-library` 事件。
      - 暴露 `window.__readtrailDesktopOpenBook(bookId)` 与 `window.__readtrailDesktopLeave()` 供宿主在同一预热页面内切书与关窗前优雅保存。
      - 在 `openBook()` 成功打开书籍后通过 `readerPlatform.desktopTitle(...)` 同步标题给宿主。
  - 关键决策:
    - 在 `openDesktopBook(bookId)` 中，若目标书籍已是当前打开的书籍，直接同步标题并后台拉取最新记录，避免不必要的 DOM 重绘；切换书籍前先 flush 旧会话与记录。
    - 仅用 Node 24 `stripTypeScriptTypes` 支持的可擦除 TypeScript 语法。

- [x] 步骤3：用 `QWebEngineView` 重写 `desktop/reader.h`
  - 做了:
    - 移除旧的 `QTextBrowser` / `QPdfView` 实现，构建无 `Q_OBJECT` / `moc` 依赖的 `readtrail::WebReaderWidget`。
    - 持久化 `QWebEngineProfile` 存储于 `$XDG_DATA_HOME/readtrail/webengine`（默认 `~/.local/share/readtrail/webengine`）下的 `storage/` 与 `cache/`，启用 `DiskHttpCache`、`ForcePersistentCookies` 与 `LocalStorageEnabled`。
    - 通过 `QWebEngineScript`（`DocumentCreation` / `MainWorld`）在本地 `origin` 下注入冻结的 `window.ReadtrailDesktop` 对象，结合进程级随机 nonce 前缀通过 `DesktopWebPage::javaScriptConsoleMessage` 校验本地页面与 `sourceID` 后派发回调。
    - 拦截外部 `http`/`https` 链接（`acceptNavigationRequest` 与 `createWindow`），调用 `QDesktopServices::openUrl` 用系统浏览器打开。
    - 监听 `QWebEngineProfile::downloadRequested`，使用原生 `QFileDialog::getSaveFileName` 保存导出的 Markdown 等文件。
    - 重写 `DesktopWebView::contextMenuEvent`，屏蔽 Chromium 默认右键菜单，同时不阻断 Web 划词浮窗，并对可编辑输入框提供最小化中文编辑菜单（剪切/复制/粘贴/全选）。
    - 提供 `prewarm()`、`openBook(id, title)`、`leave(callback)`（含 1.5s 超时兜底）和 `setBackgroundColor(color)`。
  - 关键决策:
    - 在 `~WebReaderWidget()` 中先解除 `view->setPage(nullptr)` 并 `delete page`，再销毁 `profile`，避免 Qt WebEngine 退出时的 profile 生命周期警告。
    - `javaScriptConsoleMessage` 同时校验当前页面 `url()` 为本地 `origin`、校验 `sourceID`（允许同源 URL、空字符串或注入脚本名 `readtrail-desktop-bridge`）及随机 nonce 前缀，兼顾安全性与不同 Qt 6 版本下注入脚本的 `sourceID` 行为。

- [x] 步骤4：改造 `desktop/shelf.cpp` 为单窗口栈式切换 + 主题同步（需求 A）
  - 做了:
    - 在 `Window` 中引入 `QStackedWidget`：第 0 页为原生书架页 `shelfPage`，第 1 页为 `WebReaderWidget`（仅非 `--benchmark` 模式创建）。
    - 书架首次加载完成后延迟 300ms 静默调用 `reader->prewarm()`；点击书籍切到阅读页并更新窗口标题，收到 `onCloseRequested` 后切回书架页、恢复标题为「阅迹」并刷新书架。
    - 重写 `Window::closeEvent`：当前处于阅读页时先调用 `reader->leave(...)`（1.5s 超时兜底）优雅保存后再关闭窗口。
    - 将书架返回快捷键 `Esc` 改为绑定在 `shelfPage` 上的 `QShortcut`（`Qt::WidgetWithChildrenShortcut`），避免与阅读页快捷键冲突。
    - 实现 `ThemePalette` 与主题同步：通过 `QSettings("readtrail", "desktop")` 持久化 `""`/`"light"`/`"dark"`，监听 `QGuiApplication::styleHints()->colorSchemeChanged` 与 `reader->onThemeChanged`，精确对齐 `style.css` 浅色/深色色值，同步更新主窗口 QSS、`ShelfView` 自绘元素与 WebEngine 背景色。
    - 更新 `README.md` 中的 Linux 原生应用依赖与单窗口阅读器说明。
  - 关键决策:
    - `--benchmark` 模式下不实例化也不预热 `WebReaderWidget`，保持原生书架基准性能完全不受影响。

- [x] 步骤5：测试与验收
  - 做了:
    - 新增 `test/desktop-bridge.test.mjs`，运行 `node --test test/*.test.mjs`（101/101 通过）。
    - 验证 `src/reader-platform.ts`、`src/reader-controls.ts`、`src/main.ts` 经 `stripTypeScriptTypes` 后的 ESM 语法无误。
    - 使用 `-std=c++20 -fPIC -O2 -Wall -Wextra` 编译 `desktop/shelf.cpp`，零错误零警告。
    - 在临时端口运行 `QT_QPA_PLATFORM=offscreen PORT=14173 ./desktop/start.sh --benchmark` 验证脚本编译、服务拉起与书架基准性能。
  - 注意:
    - 后续需由独立审核子 agent 按 `REVIEW.md` 复核并写入 `review.md`。
