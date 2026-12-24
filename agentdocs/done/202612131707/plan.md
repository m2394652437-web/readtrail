# 目的
降低 Qt PDF 连续滚动重复开销。
## Assets
agentdocs/working/work_1/，desktop/PdfCanvas.qml
## 总体计划
### 步骤1
合并连续布局的可见页计算，范围不变时复用页面列表，保留纹理重试。
### 步骤2
模拟滚动对比页面集合和请求，检查 QML。
