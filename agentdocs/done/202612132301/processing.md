desktop/ShelfCanvas.qml 的 isHovered 和 isDropTarget 先检查 needsVisuals，避免屏幕外卡片监听目标变化。保留 isDraggedSource，以便源卡片离开缓冲区时仍显示。
Qt 6.12.1 offscreen 650×400，2000 本书，三轮各 500 次。依次切换前四张卡片的 hoveredKey 耗时 1907/1798/1956 → 12/26/9 ms。拖第一本到第四张卡片左侧，重复调用 updateDropTarget 耗时 2338/2439/2202 → 10/14/26 ms。只测同步属性更新，不含指针事件传递和渲染。
