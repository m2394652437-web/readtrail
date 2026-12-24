# 目的

允许在「导入文档」中一次选择多个文件。

## Assets

- 导入入口在 `index.html`。
- 导入逻辑在 `src/bookshelf.ts`。
- 工作记录在 `agentdocs/working/work_1`，完成后归档到 `agentdocs/done`。

## 总体计划

### 步骤一

启用文件选择器多选。多选复用文件夹的批处理逻辑，单选沿用原流程。

### 步骤二

检查混合成功、失败和重复文件的行为，运行现有测试。
