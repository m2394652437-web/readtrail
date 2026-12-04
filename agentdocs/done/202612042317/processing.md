# 目的
让代码好改。新的 src 文件不用再手工登记；书架文件夹规则和拖动落点判断搬出 `src/main.ts`，放进纯逻辑的 `src/shelf.ts`，有测试。界面和行为不变。

## 总体计划
先去掉手工登记，再抽书架规则，再抽拖动落点判断，最后用测试、类型检查和两版并排的浏览器回归确认行为没变。

- [x] 步骤1 src 文件不再手工登记
  - 做了:
    - `serve.mjs`：删掉八条 `/x.js` 登记。`/名字.js`（名字只许 `[a-z0-9-]`）对应 `src/名字.ts`，文件不存在回 404。`/`、`/style.css`、`/sw.js` 仍在 `routes` 里。
    - `sw.js`：离线清单不再手写。`serve.mjs` 提供 `/sw.js` 时，在文件前加一行 `const scripts = [...]`，内容按 `src/*.ts` 生成；`sw.js` 用 `['/', '/style.css', ...scripts]`。
    - `android/src/app/readtrail/SharedReaderActivity.java`：它也手写了一份模块名单，新加的 `shelf.js` 不在里面，APK 里阅读页会加载失败。改成同样的规则：`/[a-z0-9-]+\.js` 都按脚本从 `assets/reader/` 取，取不到就走原来的 `unavailable()`。
  - 关键决策:
    - 名字的正则同时挡住路径穿越、大小写变体和带查询串的地址（带 `?` 的地址原来也是 404）。
    - 清单在服务端生成，而不是让 sw 运行时去猜：sw 安装时要一次缓存全部脚本，只有服务端知道 `src/` 里有什么。
    - `android/package-reader.mjs` 本来就复制全部 `src/*.ts`，不用改；实际跑过，产物里有 `shelf.js`。
  - 注意:
    - 页面加载时那个 404 是浏览器自动请求的 `/favicon.ico`。主分支同样有，跟脚本登记无关，没修。要消掉可以在 `index.html` 加 `<link rel="icon" href="data:,">`，但这会改页面，留给以后决定。
    - Java 改动没编译：本机 JDK 在 ~/.local/share/jdk/jdk-21.0.13.1+2/bin，不在 PATH。审核时用它编译通过。

- [x] 步骤2 书架规则抽成 `src/shelf.ts`
  - 做了:
    - 新建 `src/shelf.ts`：类型 `ShelfBook`、`ShelfGroup`；`groupPath`（防环）、`insideGroup`（自己和子孙）、`nameTaken`（同层重名）、`addGroup`、`renameGroup`、`moveGroup`、`removeGroup`、`moveBooks`、`orderTiles`。只收数据、返回新数据或一句错误，不碰 DOM 和存储。
    - `src/main.ts`：删掉 `shelfGroupPath`、`orderShelfTiles`、两个类型和各处内联的规则。`moveShelfDocuments` 改成 `saveLibrary(updated)`：先 `saveLocal`，成功才改内存。`promptShelfGroupName` 只剩弹框取名，检查交给 `addGroup`/`renameGroup`。
  - 关键决策:
    - 改动函数返回 `ShelfGroup[] | string`，字符串就是原来的提示文字，一字未改。没变化时原样返回同一个数组，`main.ts` 用 `===` 判断，免得无谓保存和重画（重命名成同名、移到原位置，原来也是什么都不做）。
    - `removeGroup` 返回 `{ groups, books }`；顶层文件夹里的书原来就不改 `groupId`（死 id 显示在根书架），照旧。
    - 保存顺序照旧：先存书，失败就提示并停；再存文件夹，失败时把书恢复成 `previous`。

- [x] 步骤3 拖动落点判断并进 `src/shelf.ts`
  - 做了:
    - `shelfDrop(dragged, target, x)`：`dragged` 是被拖格子的序号，`target` 是指针下的格子 `{ index, folder, left, width }`，返回 `'into' | 'before' | 'after' | undefined`。
    - `enableShelfDrag` 里的 `dropFolder`、`insertAfter` 删掉，换成 `dropAt(pointer)`：找格子、量矩形、调 `shelfDrop`。指针事件、动画、高亮、保存都留在 `main.ts`。
  - 关键决策:
    - 规则照旧：文件夹宽度 25%–75%（含端点）算放进去；文件夹两边按指针在中线哪边排前后；书本格子按被拖格子在它前还是后决定（原来用 `compareDocumentPosition`，同在 `#books` 下，换成序号等价）；已挨着就返回 `undefined`。
    - 只传序号和一个矩形，不传整张格子表：判断只用得到这些。
  - 注意:
    - “文件夹不能进自己或子孙”没放进 `shelfDrop`：网格里能落到的只有同层的其他格子，被拖的格子自己已在找目标时排除，不可能落进子孙。真正的检查在 `moveGroup`（拖放和对话框共用），测试覆盖了。

- [x] 步骤4 验证
  - 做了:
    - 新增 `test/shelf.test.mjs`，18 个测试，覆盖路径防环、子孙、同层重名、新建/重命名/移动/删除文件夹（含 “(2)”“(3)” 后缀和书上移）、移动书、混排顺序、拖放落点（中间、两边、挨着不动、书上方、无目标）和每条错误文字。
    - `node --test test/`：52 个全过。
    - 类型检查：错误数和种类与主分支相同（main.ts 8 条、sync.ts 4 条），只是行号因删行上移；`shelf.ts` 无错误。
    - Chromium 回归（scratchpad 里的 `regress.mjs`）：主分支 3b99e07 起在 4175，work_1 起在 4174，同一套操作各跑一遍，逐步打印格子顺序、提示文字、文件夹树和存储里的 `library`/`shelfGroups`/`shelfRootOrder`/`shelfFolderOrders`，两份输出 `diff` 完全相同。覆盖：导入 3 本书、新建文件夹（含重名、空名）、拖书到文件夹左边缘/右边缘/中间、书拖到书上、拖文件夹到文件夹边缘和中间、重命名（含同名、空名）、进子文件夹新建、文件夹树展开收起、对话框移动文件夹（含重名冲突、选项排除自身和子孙）、选择模式批量移动、删除文件夹（子文件夹重名加后缀、书上移）、移回书架、Alt+方向键排序、刷新后顺序保留。两边都没有记录到出错的请求或页面异常。
    - 离线：sw 缓存了 `/`、`/style.css` 和 9 个脚本（含 `shelf.js`），断网刷新后书架能打开。
  - 注意:
    - `android/test.sh` 没跑（JDK 不在 PATH）。
    - 只用鼠标拖动；触摸长按拖动走的是同一个 `follow`/`finish`，没单独测。
