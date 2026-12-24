desktop/test.sh 通过。test_bufferAcrossResizeAndSort 覆盖窗口变化、反向排序、清空。Qt offscreen 650×400，3000本书，连续滚动100行三次耗时中位数初测1317→181ms，最终复测1165→194ms，仅同步逻辑，未测显示帧率。
