# Linux 原生 GPU + PDFium 双层零白屏 PDF 阅读器

基于 `Qt6Pdf`（PDFium）+ `Qt6Quick`（GPU 场景图）实现原生 PDF 阅读器（`desktop/pdf_reader.h` + `desktop/PdfCanvas.qml`），采用底层基础纹理 + 顶层高清纹理双层 LRU 渲染管线，实现大 PDF 秒开、`Ctrl + 滚轮` 120Hz 实时光标锚点缩放绝不白屏与停滚异步高清无缝覆盖，内置目录、页码跳转、旋转、全文搜索高亮、密码解锁、浅/深色主题同步与阅读进度/会话同步，在 `desktop/shelf.cpp` 中自动按 `pdf-` 前缀分流。
