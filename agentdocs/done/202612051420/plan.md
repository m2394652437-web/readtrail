# 目的

提取阅读侧栏的尺寸调整交互，集中维护指针、键盘、预览与提交逻辑。

## Assets

工作树 `.reader-worktrees/refactor-panel-resize`，记录 `agentdocs/working/work_1`。

## 总体计划

### 步骤1

将 enablePanelResize 提取到独立模块，通过显式读写回调连接浏览器偏好设置。保留共享宽度和独立高度的样式作用域及存储键。

### 步骤2

对照原版验证尺寸恢复、键盘方向、拖动提交、取消及尺寸上限。运行完整测试并核对模块打包。
