原生阅读器与 PDF 共用 Ui.WORK 的打开、渲染会等待上次退出的网络请求（连接 5 秒，读取 60 秒）。阅读记录网络交换移至 READER_SYNC，本地快照、合并仍在 WORK 串行执行。共享 WebView 的阅读同步也移至同一网络线程。
同步返回时加锁更新最近阅读，补齐 MainActivity 缺少的两个 import。
