# 目的

补齐 Linux 桌面原生阅读器中与网页版对应的阅读设置。

## Assets

- 任务记录位于 `agentdocs/working/work_3/`。
- 网页设置参考 `index.html` 与 `src/reader-controls.ts`。
- 桌面入口位于 `desktop/text_reader.h`、`desktop/pdf_reader.h` 与 `desktop/shelf.cpp`。

## 总体计划

### 步骤一

在 EPUB、Markdown 和 TXT 的阅读设置中加入自选下划线颜色，沿用现有持久化及即时渲染逻辑。添加手机连接入口，调整预设文案并保留现有字号、栏宽和已保存值。

### 步骤二

原生 PDF 的阅读设置提供外观与手机连接。书架与两个阅读器共同使用现有外观设置和配对流程。

### 步骤三

构建桌面端并验证阅读设置入口、颜色保存及重启恢复、主题切换与手机连接。复核原有配置和工作区改动。

补充核对发现，网页版打开 PDF 时仍提供 AI 设置。原生 PDF 菜单增加此入口，并使用文本阅读器的同一个 AI 配置表单与服务端接口。
