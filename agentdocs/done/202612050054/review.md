## 审查：shelf-folder-pile（6958126..2534f10）

我读了整份 diff、spec、plan 和 ledger。又读了 src/main.ts 里拖动、命中、封面加载、重绘的代码。`node --test test/` 63 个全过。这次 diff 没有新增 `border-radius`。

### 做得好的
- `folderPile`（src/shelf.ts:92-121）是纯函数。排序复用 `orderTiles`。它拼的键和网格一致：先子文件夹，后书，再按存下的顺序。网格那边是 src/main.ts:1096-1099 和 `shelfTileKey`。
- 防环用一个共享的 `seen`。数据是一个父亲一棵树，几棵子树不重叠，所以三层共用一个 `seen` 也不会误伤。
- 书格原来建封面的几行，抽成了 `shelfCover`（src/main.ts:945-956）。行为原样保留。
- 选择器收得准。书格的悬停、选中、拖起、聚焦都改成 `button > .shelf-cover`（style.css:484-490）。摞里的封面不再吃到这些样式。微信读书的书格（index.html:374）封面也是按钮的直接子元素，不受影响。
- 层叠没问题。每层封面都有 transform，各自成一个层叠上下文，`.shelf-tape` 的 `z-index: 1` 只在本层里生效。拖动手柄 `z-index: 1`，压在三层上面。
- 照 plan 做齐了，没有偏离。ledger 里多加的 `.shelf-folder { transition: transform .2s }` 合理。

### 五个重点逐条看
1. 成环：`seen` 先放进 `group.id`。测试 `folderPile stops at a folder loop` 走的就是 top→y→top 这条路。没问题。
2. 空子文件夹，或子文件夹里只有空文件夹：返回 `{ bundle: true }`。`shelfCover(undefined)` 画空白封面，再加上布带。有测试。没问题。
3. 只有一本书：补到三层，空白层排在底下。`reverse()` 之后第一个子元素是最底层，那本书在最上面。没问题。
4. 悬停叠加：见上面「选择器收得准」。`.shelf-folder > .shelf-cover` 的权重是 (0,2,0)，比 `.shelf-cover` 的 (0,1,0) 高，所以 position、margin、transition 都由书摞的规则决定。没问题。
5. 触屏拖动手柄：`addShelfDragHandle(icon)` 在三层之后调用（src/main.ts:995）。选择器带着 `.shelf-cover` 这个类，手柄就算是 `nth-of-type` 意义上的第 1 个 span（空文件夹时），也不会被选中。没问题。只是没在真机上看过，ledger 写明了。

### 问题

#### Critical
没有。

#### Important
没有。

#### Minor
1. **封面读取的开销，比 spec 估的大**：src/main.ts:264-268 和 src/main.ts:952-953。
   - 每画一个 EPUB 层，就调一次 `loadBook(id)`，从 IndexedDB 把整本 StoredBook 读出来。这些读取一次全发出去，不排队，也不等进入视口才读。PDF 有 `pdfCoverQueue` 和 IntersectionObserver，EPUB 没有。最底下几乎被挡住的层，花的力气和最上层一样。
   - 场景：书架根上有 15 个文件夹，书都是大 EPUB。src/main.ts 里有 17 处调 `paintLibrary`，导入、改名、移动、放下、删除都会触发。每次都要多读 45 本整书，读完只为几张封面。改动之前，书都归进文件夹以后，根上一本也不用读。
   - spec 的风险一节写的是「打开书架会慢一些」，其实每次重绘都要读一遍。
   - 建议：加一个模块级的 `Map<string, Promise<Blob | undefined>>`，按 id 缓存封面 Blob。几行就够，书格也能沾光。不急，可以等有人觉得慢再做。
2. **PDF 首次渲染会排在可见书格前面**：src/main.ts:1018（`folders` 先建）和 src/main.ts:223-246。
   - 文件夹先 observe，所以先进 `pdfCoverQueue`。
   - 场景：根上有很多文件夹，里面装着还没生成封面的 PDF。第一次打开书架，根上的 PDF 书格要等这些摞里的封面一张张渲染完才出图。渲染结果会存下来，所以只疼第一次。
3. **扇开的封面伸出了书格**：style.css:431-436。
   - 我按 `transform-origin: 50% 90%` 算了一下。`.drop-target` 时，底层左上角伸到书格左边外大约 26% 格宽，中间层向右伸出大约 22%。格宽 7–9rem，伸出 ≈2rem。列间距是 `clamp(1rem, 2.8vw, 2.5rem)`，窗口窄时会盖到相邻书格上。
   - 后果一：样子上，左边那格被盖住一块。
   - 后果二：`shelfTarget` 用 `elementsFromPoint` + `closest('#books > button')`（src/main.ts:357-361）。指针移到左边那格的右侧，命中的还是这个文件夹，算出来是 `before`，而不是那一格。好在离开中间 50% 时 `into` 就取消了，扇面跟着收回。所以只是一点迟滞，不会放错地方。
   - 悬停时只伸出 ≈12%，影响小。
   - 想收窄，就把 `.drop-target` 的角度减小，或者把 `translateX` 改小。
4. **`.shelf-folder > .shelf-bundle { overflow: visible }` 没用**：style.css:438-441。box-shadow 本来就不受元素自己的 overflow 裁剪，布带又是 `inset: 0`。这行可以删。不删也无害。
5. **`.shelf-folder` 分成了两段规则**：style.css:420 和 style.css:459。`transition` 那行可以并进第一段。
6. **`nth-of-type` 数的是 span**：style.css:428-436。以后谁往 `.shelf-folder` 最前面插一个 span，层号就会错一位。现在没问题。

### 我另外查过、没发现问题的地方
- src/main.ts 里没有别处用到旧的 `.shelf-folder::before/::after`，也没有别处依赖 `.shelf-cover` 的后代选择器。选框命中只看 `button[data-id]`（src/main.ts:648、709）。拖动命中按按钮的矩形算。
- `pdfCoverObserver`：文件夹里的封面也交给同一个 observer。observe 发生在 `disconnect()`（src/main.ts:1002）之后，元素进页面之后才算相交，和书格的做法一样。被挡住的层也算相交，会去加载。这是预期。
- 减少动态效果：`transition: none` 把 transition-property 设成 none。权重更高的 `transition-delay` 留下了，但已经没有过渡可延迟，所以不起作用。
- `.drop-target` 和 `:hover` 两组规则权重相同，都是 (0,5,1)。`.drop-target` 写在后面，所以它赢。拖书时指针在被拖的那格上，目标文件夹不处于 :hover，扇开只靠 `.drop-target`。没有冲突。

### 没有评判的（Declined to judge）
- 安卓上 EPUB 封面不出图：`readerPlatform.loadBook` 只返回正在读的那本（src/reader-platform.ts:40-43）。这是改动之前就有的，spec 也写了不改安卓。
- 每次重绘封面先空白，再补图，会闪一下：书格原来就这样，不是这次引入的。
- 深色模式下布带和书边的颜色是写死的：封面本身的颜色也是写死的，好不好看要人眼看。

### 建议
- 合并前请用户亲手看一遍：悬停扇开、触屏拖动手柄、Chromium。ledger 写明这三样没测，headless 测不了 hover，也没装 Chromium。
- 如果嫌书架慢，先做 Minor 1 的封面缓存。

### 结论
**能合并吗？** 能。

**理由：** 逻辑对，有测试；五个重点都处理了；CSS 的作用范围收得准。剩下的是性能和视觉上的小毛病，还有一项待人手测：悬停、触屏、Chromium。

我没做的：没在真浏览器里装书跑，扇出的距离是按 CSS 算出来的，不是量出来的。用户要知道的风险：大书库在根目录重绘时会多读整本 EPUB。

## 审查之后

审查只覆盖到 2534f10。之后按用户要求加了：封面缓存（Minor 1）、书摞放大到和书一样大、展开压住邻格、拖起的书在最上层、每个文件夹角度不同、打开时全部书从书摞飞出、离开时收回书摞。这些没有再审。
