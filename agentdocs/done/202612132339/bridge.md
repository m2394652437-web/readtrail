# 滚动期间的 C++ 桥接检查

- desktop/shelf_bridge.h 的 setScrollY 仅限幅并保存 double，不发信号。desktop/shelf.cpp 不监听位置变化，也不逐帧写偏好。
- desktop/ShelfCanvas.qml 只有缓冲范围变化时才重新检查滚动封面，已有 URL 的条目跳过 requestCover。C++ 在磁盘查询前会跳过正在处理和已知缺失的 ID。
- 缓存命中的异步回调仍有重复请求的理论可能，条件是 QML 没有 URL、文件已在磁盘上、处理回调前再次请求同一本书。未确认它在常规滚动中有可测收益，保留现状。
- 本次为静态路径检查，不修改 C++。
