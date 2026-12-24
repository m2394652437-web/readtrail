# 目的
降低 PDF 滚动时重复计算和无笔迹重绘。
## Assets
agentdocs/working/work_1，desktop/pdf_reader.h，desktop/pdf_ink_overlay.h
## 总体计划
### 步骤1
复用页面原始尺寸，避免逐帧查询文档。
### 步骤2
保留坐标同步，避免空白批注层重复刷新，验证笔迹移出、进入与撤销。
### 步骤3
测量并运行桌面回归和编译，保留未跟踪源码状态。
