# 阶段 2：原生 EPUB / Markdown / TXT 阅读器流式 AI 对话与 AI 设置面板

在全原生 Qt Quick 虚拟化文本阅读器（`desktop/text_reader.h` + `desktop/TextCanvas.qml`）中补齐原生流式 AI 对话（询问 / 翻译 / 多轮追问 / 停止生成 / 一键存为笔记同步 `/api/records/<id>` / 结束对话）与阅读设置内可折叠「AI 设置」面板（支持模型 API、OpenRouter 免费模型一键填充、Codex 模型与推理强度、ChatGPT 设备授权系统浏览器打开、询问/翻译消息模板编辑），全程零 `Qt6WebEngine` 依赖。
