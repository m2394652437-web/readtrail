# 目的

让 Android 手机能从电脑书库下载 PDF、离线阅读，并通过现有协议同步页码。

## Assets

- 工作记录位于 agentdocs/working/work_1。
- 复用 android/src/app/readtrail/SharedReaderActivity.java 和 src/pdf.ts。

## 总体计划

### 下载与存储

开放电脑书库里的 PDF，下载时把 PDF 原始字节和书籍元数据分别保存。

### 阅读与同步

打包已有 PDF.js，通过共享阅读器加载本地 PDF，沿用现有页码与同步逻辑。

### 验证

运行仓库测试，构建 APK 并验证其中包含 PDF 阅读器。
