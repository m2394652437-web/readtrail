# Linux 原生书架 GPU 场景图（Qt Quick / QML）动效与性能升级

将 Linux 桌面原生书架画布从 CPU `QPainter` 升级为 GPU 硬件加速的 `Qt Quick (QML + Scene Graph)`（`desktop/shelf_bridge.h` + `desktop/ShelfCanvas.qml`），精确复刻网页版错峰摊开/逆序收拢、文件夹悬停扇形展开、FLIP 排序重排滑动与封面 `120ms` 淡入动效，同时完整保留单窗口 WebEngine 阅读器、主题同步、排序、批量管理、拖拽整理、文件夹树、双端封面缓存与 `--benchmark` 基准能力。
