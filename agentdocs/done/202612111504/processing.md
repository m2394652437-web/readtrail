# 实施记录

- 对照 style.css 的 15px 根字号：普通按钮 35.75px 向上取整 36px，阅读器顶部按钮 34.25px 向上取整 35px，四角短线 6.75px。
- 新增 desktop/web_button.h，共享 QPushButton 子类保留原生信号、键盘与无障碍行为，自绘网页四角边框、背景、主题、禁用态、选中态和可见焦点框。阅读器顶部按钮透明无边框，主按钮使用强调色。日历及颜色色块保留专用局部样式。
- shelf.cpp、text_reader.h、pdf_reader.h 的按钮统一使用该组件；更多按钮最小宽42px且不额外绘制菜单箭头；品牌20px（19.5px取整）及1.56px字距；文字阅读顶栏最小49px。
- PDF 工具栏对照 vendor/pdfjs/6.5.438/web/viewer.css：32px栏高、2px上下间距、28px按钮、2px圆角、中性悬停与选中背景。
- TextCanvas.qml 选区操作对齐网页深色工具条：50px按钮、52.5px最小宽、12px文字、约19px图标、1.5px间隔；弹层定位改用实际尺寸。
- desktop/start.sh 新增 web_button.h 变更后的构建失效检查。

# 验证

- 完整原生 -O2 / -Wall / -Wextra 构建通过；最终修改又随完整原生截图探针 -O0 构建通过。
- 临时离屏探针尺寸断言通过：普通36px、顶部35px。
- 生成并检查书架、普通/主/选中/禁用按钮浅深色、文字阅读器设置面板截图，无裁切或视觉阻断：/tmp/readtrail-buttons-build/shelf.png、buttons-light.png、buttons-dark.png、text-reader.png。
- 选区运行探针发现 font.pixelSize: 18.75 导致 int expected，已将6处图标字号取整为19px。重新运行离屏探针退出0，QML Ready断言通过；selection.png已人工查看，图标与文字完整可见。qmllint退出0（存在上下文属性访问警告）。
- 主代理基础回归 node --test test/*.test.mjs：104/104通过。
- git diff --check通过。
- 独立审核已完成，见 review.md。原有未提交改动保留，无提交或独立git工作树操作。
