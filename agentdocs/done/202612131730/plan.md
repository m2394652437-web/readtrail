# 目的
减少阅读日历的网络请求、记录写入及界面重绘。
## Assets
agentdocs/working/work_1/，desktop/text_reader.h，library.mjs
## 总体计划
### 步骤1
新增只读 GET /api/calendar 返回书名及会话起止时间。
### 步骤2
Qt 端一次刷新、预解析其他书的时间，保留在读书实时统计，测试只读和跨月统计。
