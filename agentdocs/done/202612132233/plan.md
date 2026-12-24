# 目的
减少 PDF 同一可见窗口每帧跨语言纹理检查。
## Assets
agentdocs/working/work_1，desktop/PdfCanvas.qml，test/tst_pdfscroll.qml
## 总体计划
### 步骤1
仅在所有基础纹理命中时记住 pageList 引用。任意基础纹理写入、旋转、换书时失效。保留缺页重试。
### 步骤2
模拟多次滚动计数并验证淘汰、重试、恢复与窗口变化，离屏回归。保留未跟踪源码状态。
