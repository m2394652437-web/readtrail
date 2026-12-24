书架悬停：文件夹各层共用一次 170 ms OutCubic 动画，取消逐层等待，保留原有悬停和拖入幅度。普通书籍抬起与阴影采用相同的 140 ms OutCubic。qmlformat 解析通过。
开合仅触发当前视口卡片，统一动画进度与完成计时，错峰限制 96ms。新增 test/tst_shelf.qml 并接入 desktop/test.sh。
