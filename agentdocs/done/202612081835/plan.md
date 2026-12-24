# 目的
改善网页版书架文件夹的进出转场和封面展示。

## Assets
- 实现：src/bookshelf.ts、style.css
- 执行记录：agentdocs/working/work_1/processing.md
- 审核记录：agentdocs/working/work_1/review.md

## 总体计划
### 步骤1
进文件夹时书堆整体移到目标网格近处，最多六张卡片散开，其余原位淡入。退出时以相反顺序收拢和移动，其余卡片原位淡出。
### 步骤2
并行加载首屏封面，空缺时显示书名，解码后原位淡入。保留减少动态效果偏好、键盘和浏览历史行为。
### 步骤3
验证连续导航、封面延迟和书架测试。
