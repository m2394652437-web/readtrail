# 目的
加快桌面原生正文和连续 PDF 的鼠标滚轮，并提供短暂减速。

## Assets

- 当前任务工作树为 agentdocs/working/work_3
- 阅读视口位于 desktop/TextCanvas.qml 和 desktop/PdfCanvas.qml

## 总体计划

### 步骤 1
复用 QML 动画实现可累积、可中断的滚轮位移，触控板继续使用像素输入。

### 步骤 2
接入正文和连续 PDF，独立验证提速、反向输入、边界和取消行为。
