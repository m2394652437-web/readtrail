# 执行记录

- 将正文渲染、挂载与局部重绘、虚拟段落、PDF 视图、EPUB 导航、搜索与返回、滚动条归入 `src/reader-viewport.ts`。
- `src/reader-controls.ts` 持有设置、侧栏控件及工具栏调整。主入口提供文档工作线程、书籍、笔记标记及阅读活动回调。
- 主入口保留开书生命周期、记录提交、同步后位置恢复决定及 Android 返回优先级。
- 91 项测试通过。按诊断内容比较 TypeScript 输出，与原有警告一致，设置相关诊断移入 `src/reader-controls.ts`。
- Chromium 新旧对照通过，覆盖 Markdown 搜索命中与返回、字号调整、EPUB 目录跳转与返回、PDF 翻页、由 PDF 返回 EPUB。
