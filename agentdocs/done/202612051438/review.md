# 审核

- 对比源代码，核对 AI 初始化位置、选区传入、切书和删除当前书时的对话关闭。
- Chromium 使用模拟 API，对比设置保存请求、分段响应、中途解析错误和结束对话，输出逐行一致。
- 91 项测试通过。对比 TypeScript 诊断，核对 Android Web 打包包含 ai-reader.js；Service Worker 从 src 发现模块。
