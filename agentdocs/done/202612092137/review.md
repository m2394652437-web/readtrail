# work_6 独立代码审核报告

## 审核结论
**通过**（初审发现的 2 项功能缺陷与 2 项可选加固均已修复并通过复审与复测）

---

## 审核范围
- 计划文档：`./agentdocs/working/work_6/plan.md`
- 执行记录：`./agentdocs/working/work_6/processing.md`
- 变更文件：
  1. `desktop/start.sh`
  2. `README.md`
  3. `desktop/pdf_reader.h`（新增）
  4. `desktop/PdfCanvas.qml`（新增）
  5. `desktop/shelf.cpp`

---

## 逐项检查结果

### 1. 构建脚本与文档（`desktop/start.sh`、`README.md`）
- **通过**：`pkg-config` 依赖准确扩展为 `Qt6Widgets Qt6Network Qt6WebEngineWidgets Qt6Quick Qt6QuickWidgets Qt6Pdf`（未引入 `Qt6PdfWidgets`）。
- **通过**：分别对 `desktop/shelf_bridge.h` 与 `desktop/pdf_reader.h` 调用 Qt6 `moc` 生成对应 `.cpp` 并参与编译，缓存失效检测覆盖 `desktop/pdf_reader.h`，导出 `READTRAIL_PDF_QML`。
- **通过**：`README.md` 同步补充 `Qt 6 Pdf` 开发包依赖与原生 PDF 阅读器能力说明。

### 2. 线程安全与内存/析构安全（`desktop/pdf_reader.h`）
- **通过（线程安全）**：`PdfTextureStore` 对 `base_` / `hiRes_` 两套独立 LRU 缓存的所有读写均受 `QMutexLocker` 保护；`PdfImageProvider` 与 `PdfBridge` 通过 `std::shared_ptr<PdfTextureStore>` 共享生命周期；`QPdfPageRenderer` 使用 `MultiThreaded` 模式异步渲染并回到 GUI 线程更新缓存。
- **通过（内存上限）**：`base` 单边封顶 1200px（64MB / 64 页），`hiRes` 单边封顶 3200px（192MB / 48 页）。
- **通过（析构加固）**：`~NativePdfReader()` 已在 `bridge_.closeDocument()` 前增加 `if (quick_) quick_->setSource(QUrl());`，先卸载 QML 场景再关闭文档并析构 `bridge_`，隔离了析构期绑定求值风险。

### 3. 零白屏双层缩放与大文档渲染（`desktop/PdfCanvas.qml`、`desktop/pdf_reader.h`）
- **通过（缩放主路径）**：缩放期间不清空 `textures_`、`baseRevMap` 与 `hiRevMap`，`visibleModel` 差量维护存活页 delegate，旧纹理 GPU 实时拉伸保持可见，停滚/停缩 100ms 后异步高清渲染完成即通过 RAM 同步替换，杜绝白屏。
- **通过（初审问题 #1 已修复）**：`PdfBridge` 新增 `Q_INVOKABLE bool hasBaseTexture(int page) const`，`desktop/PdfCanvas.qml` 的 `requestBaseForRange()` 已更新为 `if (baseRevMap[p] > 0 && pdf.hasBaseTexture(p)) continue`，超 64 页 PDF 经 LRU 淘汰后翻回会自动回填底层纹理。

### 4. 搜索交互与旋转高亮（`desktop/pdf_reader.h`、`desktop/PdfCanvas.qml`）
- **通过（高亮坐标变换）**：0°/90°/180°/270° 旋转下的归一化高亮矩形变换公式正确。
- **通过（初审问题 #2 已修复）**：`PdfBridge::setSearchQuery()` 开头已增加 `if (query == searchModel_.searchString()) return;`，搜索框内连续按 `Enter` 可正常顺次跳转第 2、3… 处命中。

### 5. 阅读记录、会话同步与书架接入（`desktop/pdf_reader.h`、`desktop/shelf.cpp`）
- **通过**：
  - `Window::openBook` 按 `tile.id.startsWith("pdf-")` 准确分流，EPUB/MD/TXT 保持走 `WebReaderWidget`。
  - 主题切换、窗口标题、`closeEvent` 退出前 `leave()` 保存与返回书架刷新链路与 `WebReaderWidget` 一致。
  - 阅读记录协议与 `library.mjs` 完全兼容（`POST /api/records/<id>` 恢复 0-based `position.block`、550ms 防抖保存、`PUT /api/last` 更新、满 10 分钟且 2 分钟无活动结束会话）。
  - **竞态加固已落地**：`fetchRecordOnOpen()` 回调在 `userMoved_` 为真时保留本地 `position`/`positionAt` 以及当前活动会话，避免极小概率的本地竞态覆盖。

---

## 独立三级验证结果（含复测）

### 层级 1：单元测试
- 命令：`node --test test/*.test.mjs`
- 结果：**通过（103/103 pass，0 fail）**

### 层级 2：编译与 QML 静态检查
- 命令：`moc`（`shelf_bridge.h` + `pdf_reader.h`）+ `c++ -std=c++20 -fPIC -O2 -Wall -Wextra -Werror`
- 结果：**复测通过（0 错误，0 警告）**
- 命令：`/usr/lib/qt6/bin/qmllint desktop/PdfCanvas.qml`
- 结果：**复测通过（退出码 0，0 语法错误）**

### 层级 3：端到端验证
1. **原生书架基准测试**：
   - 命令：`QT_QPA_PLATFORM=offscreen PORT=4180 ./desktop/start.sh --benchmark`
   - 结果：**通过（退出码 0，`warm_within_100ms=19/20`）**
2. **真实 PDF `NativePdfReader` 端到端测试与复测**：
   - 样本：`data/books/pdf-20b0853e7f19594dd2e21317cb244a81d82ae868462b327854e33e63a42a1e7d.json`（`Recitation-16.pdf`，187,118 字节，4 页）
   - 初测验证加载、异步 base/hiRes 渲染、缩放（1.17x → 2.25x 且 base 未重绘）、旋转 90°、搜索（267 处命中）、`fitWidth()` 及 `leave()` 退出均 **0 QML 错误、0 崩溃**。
   - 复测专项验证：`hasBase0=1`、`search_advance=1->2->3/267`（模拟同关键词连续按 `Enter` 顺次跳转）、`quick_->setSource(QUrl())` 析构路径无报错无崩溃，退出码 0。
