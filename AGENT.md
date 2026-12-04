# 目的
实现一个高性能跨平台的阅读器
可以阅读epub, md, pdf格式

## Assets
提示词库: ./agnetprompts

历史工作档案文件夹: ./agentdocs/
已归档的记录: ./agentdocs/done/
放置正在进行的工作的记录: ./agentdocs/working/

./agentdocs/working/下一个文件夹代表一个工作树
./agentdocs/working/example 是格式示例

## 规范
先用grill-me skill和用户对齐信息

开始一个新任务的时候首先在./agentdocs/working/ 下创建一个文件夹
如果这是./agentdocs/working/ 剩下的唯一一个文件夹, 就叫work_1, 第二个就叫work_2, 以此类推
不要访问其他working/下的内容, 那些是独立的工作
一个任务如果要分阶段，那就预先注册新的工作文件夹

之后具体工作以./agentdocs/working/example/示范:
创建:
./agentdocs/working/example/plan.md
./agentdocs/working/example/processing.md
./agentdocs/working/example/review.md

1. 根据./agnetprompts/PLAN.md编写plan.md
2. 开一个独立的子agent, 让其根据./agnetprompts/PLAN.md开始编写代码, 并且传入当前工作树的名字
3. 等待结果, 如果通过则归档, 归档名字改为年月日小时分钟, 并添加一个任务描述文档,
   不通过则根据工作树下的processing.md和review.md的内容修改计划

