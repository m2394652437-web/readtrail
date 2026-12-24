# 目的
避免 EPUB 大图以原始分辨率常驻，保持比例与高分屏清晰度。
## Assets
agentdocs/working/work_1/，desktop/TextCanvas.qml
## 总体计划
### 步骤1
独立图片存储，按请求宽度用 QImageReader 缩小解码。
### 步骤2
接入分档宽度，测试尺寸、回退、切书、内存和耗时。
