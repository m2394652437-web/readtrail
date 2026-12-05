# 目的

完整拆出阅读器 AI 功能，集中管理配置、登录、对话状态、流式请求和界面事件。

## Assets

工作树 .reader-worktrees/refactor-ai-feature，记录 agentdocs/working/work_1。复用 ai-markdown.ts 和 ai-reply-stream.ts。

## 总体计划

### 步骤1

在独立工作树创建 AI 功能模块，将状态和事件一同迁出。主入口提供当前书籍和选区上下文，协调对话关闭。

### 步骤2

核对原有请求、设置、快捷入口和取消行为。运行全量测试，比较类型诊断和浏览器行为，并验证资源打包。
