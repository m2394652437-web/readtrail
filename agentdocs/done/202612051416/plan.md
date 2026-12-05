# 目的

将历史与笔记共用的列表选择交互提取到独立 DOM 模块，减少拖动时的整表查找。

## Assets

`.reader-worktrees/refactor-sidebar-choices` 和 `agentdocs/working/work_1`。

## 总体计划

### 步骤1

提取 paintChoices 到 sidebar-choices.ts。渲染时登记选择按钮的索引，替换拖动中的逐行查找，实现同一索引命中规则。

### 步骤2

保留历史和笔记调用，检查空列表、键盘切换、点击、拖动、取消及删除按钮状态。运行测试并验证浏览器行为。
