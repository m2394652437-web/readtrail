# 代码审核报告（work_3 — 阶段 1：混合架构单窗口 WebEngine 阅读器 + 原生集成 + 主题同步）

## 审核结论

**通过**

本次改动完整满足 `./agentdocs/working/work_3/plan.md` 步骤 1–5 的全部目标与验收要求，Web 端与 Android 端原有行为未被破坏，层级 1 / 2 / 3 验证全部通过。文末列出 3 条非阻塞的边界健壮性改进建议，供后续迭代参考。

---

## 审核范围

- `desktop/start.sh`
- `desktop/reader.h`
- `desktop/shelf.cpp`
- `src/reader-platform.ts`
- `src/reader-controls.ts`
- `src/main.ts`
- `README.md`
- `test/desktop-bridge.test.mjs`

---

## 分项审查结果

### 1. 构建脚本与依赖（`desktop/start.sh`）
- `pkg-config` 模块已更新为 `Qt6Widgets Qt6Network Qt6WebEngineWidgets`，旧的 `Qt6Pdf`/`Qt6PdfWidgets` 已移除。
- 编译缓存检测覆盖 `desktop/shelf.cpp`、`desktop/reader.h` 和 `desktop/start.sh`，使用 `-std=c++20 -fPIC -O2 -Wall -Wextra` 单文件编译，无 `moc`/`Q_OBJECT` 依赖。

### 2. Web 端桌面壳桥接与兼容性（`src/reader-platform.ts`、`src/reader-controls.ts`、`src/main.ts`）
- `createReaderPlatform()` 正确检测宿主注入的 `window.ReadtrailDesktop`，暴露 `desktop` 及 `desktopClose()` / `desktopLeft()` / `desktopSetTheme(mode)` / `desktopReady()` / `desktopTitle(title)`，非桌面环境下均为安全 no-op。
- `android` 桥接逻辑与 `onComputer` 语义保持不变，Web 浏览器与 Android 端原有功能未受破坏。
- `src/reader-controls.ts` 在 `theme.onchange` 与 `applyPreferences()` 中均同步调用 `readerPlatform.desktopSetTheme(theme.value)`。
- `src/main.ts` 完整支持 `/?desktop=1` 空预热模式与 `/?desktop=1&book=<id>` 直开模式；桌面壳模式下点击 `#library` 或触发 `reader:open-library` 时先 `endSession()` + 取消防抖并同步 record/lastBook，再通知 `readerPlatform.desktopClose()`；正确暴露 `window.__readtrailDesktopOpenBook(bookId)` 与 `window.__readtrailDesktopLeave()` 并在 `openBook()` 后同步标题。

### 3. `QWebEngineView` 封装与原生集成（`desktop/reader.h`）
- **持久化路径**：`webEngineStorageRoot()` 优先读取 `$XDG_DATA_HOME`，缺省回退至 `QStandardPaths::GenericDataLocation` 与 `~/.local/share`，在 `<root>/readtrail/webengine/{storage,cache}` 下启用 `DiskHttpCache`、`ForcePersistentCookies` 与 `LocalStorageEnabled`。
- **析构顺序**：`~WebReaderWidget()` 先 `leaveTimer.stop()`、`view->setPage(nullptr)`、`delete page`，随后由 Qt 父子对象树销毁 `view` 与 `profile`，避免退出时 `QWebEngineProfile` 析构早于 `QWebEnginePage` 的警告或崩溃。
- **桥接安全校验**：通过 `QWebEngineScript`（`DocumentCreation` / `MainWorld` / `runsOnSubFrames(false)`）仅在本地 `origin` 注入 `Object.freeze` 后的 `window.ReadtrailDesktop`，并携带进程级随机 UUID nonce 前缀；`DesktopWebPage::javaScriptConsoleMessage` 同时校验前缀、当前主页面 `isSameOrigin(url(), origin)` 与 `sourceID`，且拦截所有带前缀的消息不向控制台泄露。
- **外部链接与下载**：`acceptNavigationRequest` 与 `createWindow` 对非同源 `http`/`https` 链接调用 `QDesktopServices::openUrl`；`downloadRequested` 弹出原生 `QFileDialog::getSaveFileName` 保存文件（如 Markdown 导出）。
- **右键菜单**：`DesktopWebView::contextMenuEvent` 屏蔽 Chromium 默认右键菜单而不阻断网页 JS 划词浮窗，并对可编辑输入框提供剪切/复制/粘贴/全选原生菜单。
- **生命周期与竞态**：`prewarm()` / `openBook()` / `leave()` 处理了预热前直开、预热中排队（`pendingBookId`）、预热后复用切书及 1.5s 超时兜底。

### 4. 单窗口书架与主题同步（`desktop/shelf.cpp`、`README.md`）
- `Window` 使用 `QStackedWidget` 管理 `shelfPage`（第 0 页）与 `WebReaderWidget`（第 1 页），启动秒开原生书架，首次加载后延迟 300ms 静默 `prewarm()`。
- `--benchmark` 模式下不创建也不预热 `WebReaderWidget`，基准性能未受影响。
- `Window::closeEvent` 在当前处于阅读页时先拦截关窗事件，调用 `reader->leave(...)`（含 1.5s 兜底）完成保存后再关闭窗口。
- `Esc` 返回快捷键绑定在 `shelfPage` 且使用 `Qt::WidgetWithChildrenShortcut` 并校验当前页，与阅读页快捷键隔离。
- 主题同步使用 `QSettings("readtrail", "desktop")` 持久化 `""`/`"light"`/`"dark"`，监听 `QStyleHints::colorSchemeChanged` 与 `reader->onThemeChanged`，`ThemePalette` 浅色/深色 12 项核心色值与 `style.css` 逐一完全对齐，并同步更新主窗口 QSS、`ShelfView` 自绘配色及 WebEngine 背景色。
- `README.md` 已同步更新 Linux 原生应用依赖与单窗口阅读器说明。

---

## 实际验证结果

| 验证层级 | 验证命令 / 项目 | 结果 |
| --- | --- | --- |
| 层级 1（单元测试） | `node --test test/*.test.mjs` | 通过（101/101，含 `test/desktop-bridge.test.mjs` 新增 2 项） |
| 层级 2（TS 语法检查） | `stripTypeScriptTypes` 检查 `src/reader-platform.ts`、`src/reader-controls.ts`、`src/main.ts` | 通过 |
| 层级 2（C++ 编译链接） | `c++ -std=c++20 -fPIC -O2 -Wall -Wextra desktop/shelf.cpp ... $(pkg-config --cflags --libs Qt6Widgets Qt6Network Qt6WebEngineWidgets)` | 通过（0 错误，0 警告） |
| 层级 2（服务接口与 JS 语法） | 临时端口启动 `serve.mjs`，校验 `GET /api/shelf`、`GET /api/library`、`OPTIONS /api/import`、`GET /?desktop=1` 及 `/reader-platform.js`、`/reader-controls.js`、`/main.js` 的 `node --check` | 通过（全部 200/204 且语法无误） |
| 层级 3（端到端基准） | `QT_QPA_PLATFORM=offscreen PORT=14175 ./desktop/start.sh --benchmark` | 通过（`cold 0 first_frame_ms=8.17ms`, `interactive_ms=79.18ms`, `warm_within_100ms=20/20`） |

---

## 非阻塞改进建议

1. **首本直开失败时的 `desktopReady` 兜底（中/低）**：`src/main.ts` 第 605–609 行中，若 `/?desktop=1&book=<id>` 直开路径下 `openDesktopBook(requestedBook)` 抛错，`readerPlatform.desktopReady()` 不会被调用；用户返回书架再点开其他书籍时，宿主端 `WebReaderWidget` 因 `started == true && !pageReady` 会将后续 `bookId` 停留在 `pendingBookId` 中。建议改为 `try { if (requestedBook) await openDesktopBook(requestedBook) } finally { readerPlatform.desktopReady() }`。
2. **`createWindow` 拦截时机（低）**：`desktop/reader.h` 第 81–93 行通过 `popup` 的 `urlChanged` 拦截 `target="_blank"` 外部链接并交由系统浏览器打开；后续可改为在临时子页面重写 `acceptNavigationRequest`，在发起网络请求前直接拦截。
3. **默认端口下的 `expectedOrigin` 规范化（低）**：`desktop/reader.h` 第 223 行使用 `origin.scheme() + "://" + origin.authority()` 对比 `location.origin`，在非常用端口（如默认 4173）下完全一致；若显式传入 `PORT=80`，`QUrl::authority()` 可能包含 `:80` 而浏览器省略默认端口，后续可按标准端口规范化。
