# 目的

按 `agentdocs/general/reading-core.md` 拆分共用阅读内核与平台外壳，让 Web 与离线 APK 使用同一份 EPUB、Markdown 阅读实现。

## Assets

- 规范：`agentdocs/general/reading-core.md`
- 任务：`agentdocs/working/work_1/`
- 提示词：`agentprompts/`

## 总体计划

### 步骤1

梳理 Web 阅读与平台接口、Android 本地数据和构建环境。确认 Android 目前未提交的源码与 Web 工作区改动如何保留。

### 步骤2

按实际边界提取可供两端加载的共用阅读入口，保留 Web 现有功能。Android 外壳将现有书籍及记录交给内核，支持离线阅读并写回进度与笔记。按可运行、可验证的切片推进。

### 步骤3

验收两个平台的正常入口、数据兼容及离线行为。按规则独立审核、合并及归档。
