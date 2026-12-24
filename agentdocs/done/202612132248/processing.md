
## 长文档搜索
- desktop/text_search.h 对多字符普通查询复用 QStringMatcher 跳转表，段落内部及相邻拼接区使用相同查找逻辑。单个 UTF-16 单元及含代理项的查询保留原路径。对照发现 Qt 6.12.1 的 QStringMatcher 搜索 𐐨ABC 会漏掉 𐐀abc。
- test/desktop-text.cpp 增加中文连续匹配、混合大小写、跨段及补充平面大小写回归。c++ -O2 -Wall -Wextra -std=c++20 -fPIC 编译运行通过。
- 对照在同一进程交替执行旧版和新版 searchTextBlocks 三轮。62500 段，每段为 QString("一个晴朗的日子里，The quick brown fox jumps over the lazy dog. ").repeated(8)。steady_clock 计函数耗时，以下均为全文无命中查询中位数，未测 UI 和加载。
  - 北方 118.34 → 111.55 ms
  - 风和日丽 116.38 → 55.43 ms
  - 测试段落关键词 113.54 → 33.52 ms
  - Zebra 111.90 → 48.83 ms

## 书架单项选择
500 本书，Qt offscreen，连续切换第 334 本的选中状态 100 次并核验卡片状态，原先每次发出完整列表变更，新版发出单项变更。Date.now() 三轮计时从 749、735、764 ms 降至 1、0、1 ms。仅测 QML 信号响应，毫秒精度，不含 C++ 处理、绘制或输入延迟。
