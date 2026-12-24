# 独立审核

结论：静态审核通过，未发现阻断性问题；构建和运行验证由实施代理记录。

审核范围：desktop/web_button.h、shelf.cpp、text_reader.h、pdf_reader.h、TextCanvas.qml、desktop/start.sh；对照 style.css 与 vendor/pdfjs/6.5.438/web/viewer.css。未访问其他 working 工作目录。

- 普通按钮以网页 15px 根字号、1.35 行高、横向 11.25px / 纵向 6.75px 内边距计算，整数高度 36px；顶部按钮使用 10.5px / 6px 内边距，整数高度 35px。四角线长度 6.75px、直角、主题色、hover、checked、disabled 均覆盖。
- WebButton 保留 QPushButton 行为与已有信号连接；自绘路径不调用旧按钮绘制，避免原全框边框与四角线叠加。局部样式色块、日历及 PDF.js 风格工具条保留原绘制路径。
- PDF 主工具栏已核验为 32px 高、上下 2px 内边距、28px 按钮、2px 圆角，对应 vendor PDF.js 样式；hover 无框线，checked 使用中性底色。
- 品牌按钮已补 1.56px 字距，对应网页 19.5px 字号的 .08em。
- start.sh 已将新头文件纳入重新构建判断。
- TextCanvas 选择工具条已采用网页暗色背景、50px 按钮高、52.5px 最小按钮宽、12px 标签、19px 图标（网页18.75px取整）、1.5px 间距，按钮动作仍保留原有处理。
- 已通过 Context7 核对 Qt 官方自绘按钮与样式表资料：https://doc.qt.io/qt-6/stylesheet-reference.html ，https://doc.qt.io/qt-6/qstyleoption.html 。

非阻断差异：品牌文字采用 20px 整数像素（网页 19.5px）；焦点框在组件内部绘制（网页外扩），属于实现限制。以上不影响按钮主要尺寸、配色与四角外观对齐。

本审核未独立执行 GUI 像素对照或交互测试，不将静态检查视为运行验收。

补核结果：上述最终改动静态审核通过。实施代理报告选区工具条离屏 QQuickWidget Ready 探针失败且未生成截图，因此选区浮层运行视觉验证未完成，不声称运行通过。

主代理运行复核：修复6处小数字号造成的QML加载错误后，完整离屏探针退出0，QML status=1（Ready）；已查看selection.png，划词工具栏正常显示。此前未完成的选区运行验证现已通过。
