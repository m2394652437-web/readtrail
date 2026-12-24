# 阶段 1：Linux 原生应用 EPUB / Markdown / TXT 全原生 Qt Quick 虚拟化阅读器

将 EPUB / Markdown / TXT 阅读器从 `QWebEngineView` 彻底原生化为纯 Qt Quick GPU 虚拟化阅读器（`desktop/text_reader.h` + `desktop/TextCanvas.qml`），彻底移除 `Qt6WebEngineWidgets` / Chromium 依赖与旧 `desktop/reader.h`，实现毫秒级 `Ctrl + 滚轮` 缩放、EPUB 富文本/书内图片/链接/返回栈、完整阅读设置与主题同步、全文搜索、划词笔记与划线、阅读历程月历及导出 Markdown，数据 100% 兼容 Web/Android 端。
