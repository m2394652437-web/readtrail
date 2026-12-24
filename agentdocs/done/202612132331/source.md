# 源卡片拖动状态
desktop/ShelfCanvas.qml 仅给当前源卡片绑定 isDraggedSource，按 dragIndex、modelRows、itemKey 定位。无须让所有卡片监听 dragging 和 dragKey。绑定只依赖外层 Repeater 的卡片与键，未读取 needsVisuals，不会形成循环。拖动退出缓冲后源卡片继续加载，取消时恢复透明度并按需释放内部视觉内容。

Qt 6.12.1 offscreen，模拟桥接，2000 本书，650×400 窗口，三轮每轮 100 次设置 dragging、dragKey、dragIndex 后 cancelDrag，核对源卡片透明度 0.28 和 1，Date.now 计时 1003/926/856 → 4/3/2 ms。另断言滚到末尾后源卡仍加载且透明度为 0.28，取消后卸载并恢复为 1。只计同步属性更新，不含渲染和真实手势。test/tst_shelf.qml 的 13 项测试通过。
