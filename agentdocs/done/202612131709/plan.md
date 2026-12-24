# 目的
降低 PDF 缓存访问开销，隔离缓存实现。
## Assets
agentdocs/working/work_1/，desktop/pdf_reader.h
## 总体计划
### 步骤1
提取缓存，使用整数键，复用已有节点。
### 步骤2
测试缓存淘汰、并发与读写性能，重新编译。
