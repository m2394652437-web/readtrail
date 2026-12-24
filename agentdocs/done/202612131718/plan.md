# 目的
加速密集 Markdown 行内排版，降低选区映射内存。
## Assets
agentdocs/working/work_1/，desktop/text_block_model.h
## 总体计划
### 步骤1
有序非重叠行内标记改为单向扫描，选区使用稀疏映射。
### 步骤2
逐字符核对偏移、HTML 与性能，执行回归测试。
