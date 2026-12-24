# 目的
让 Linux 原生书架直接完成导入、创建文件夹、移动、重命名文件夹和删除，通过现有数据服务与其他客户端共享书库。

## Assets
- 工作记录在 agentdocs/working/work_1。
- 复用 library.mjs、src/shelf-sync.ts 和 desktop/shelf.cpp。

## 总体计划
1. 通过现有协议实现布局编辑和删除，保持同步版本规则。
2. 支持 PDF、EPUB、Markdown 和纯文本导入，复用现有入库格式和去重规则。
3. 以原生操作替换网页管理入口，验证已有书库及转场性能。
