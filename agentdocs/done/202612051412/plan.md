# 目的

提取 AI 回复的流式解码，便于独立验证分包、结束和出错行为。

## Assets

工作树为 `.reader-worktrees/refactor-ai-reply-stream`，记录位于 `agentdocs/working/work_1`。

## 总体计划

### 步骤1

提取解码函数到 `src/ai-reply-stream.ts`。保留 UTF-8 解码、逐行处理、结束标记、错误前已收到内容，以及按分包刷新的时机。

### 步骤2

在 `src/main.ts` 连接解码入口。对话状态、取消和渲染由现有调用方管理。

### 步骤3

运行协议回归用例和全量测试，检查类型诊断及打包模块。
