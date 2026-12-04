# 审核通过

审核工作树 work_1 的提交 b0e2c1d，对比基准 3b99e07。

## 结论

行为没变。没有阻断合并的问题。

## 逐项核对

- `src/shelf.ts` 的函数和 3b99e07 的 `main.ts` 原码逐行对过：
  - `groupPath` 与原 `shelfGroupPath` 相同，遇环即停。
  - `removeGroup` 的重名后缀循环原样搬出，“ (2)”“ (3)”规则不变；顶层文件夹里的书仍留着死 id，与原来一致。
  - `moveGroup` 先查目标存在、不在自己或子孙里，再查原位，再查重名。顺序和原 `moveFolderTo` 一样。`nameTaken` 不传 id 时，和原来不排除自身的写法等价。
  - `renameGroup` 先查空名和重名，再判同名不改。与原来一致。
  - `orderTiles` 与原 `orderShelfTiles` 相同。
  - `shelfDrop`：文件夹 25%–75%（含端点）放进去；文件夹两边按中线排前后；书本格子用序号比前后，与原 `compareDocumentPosition` 等价；“已挨着不动”用序号 ±1 判断，与原 `nextElementSibling`/`previousElementSibling` 等价，因为 `#books` 的子元素全是格子。
- 错误文字：`请输入文件夹名称。`、`已存在同名文件夹。`、`无法移到该文件夹。`、`目标文件夹已有同名文件夹。`，一字未改。
- 保存失败：`src/main.ts:825` 先存书，失败即停；`src/main.ts:829` 存文件夹失败时把书恢复成 `previous`。`saveLibrary` 只在保存成功后改内存。与原来一致，浏览器里注入写入失败也验证过（见下）。
- `src/shelf.ts` 只有一个 `import type`，不碰 DOM 和 localStorage。
- 整个改动没有 `border-radius`。`git diff --check` 通过。
- `serve.mjs:18` 的名字规则只放过 `[a-z0-9-]`，挡住 `..`、`%2e`、`%2f`、`%00`、大写、查询串。文件不存在回 404，不再让进程崩掉。
- Android：`SharedReaderActivity.java:85` 用 `String.matches`，要整串匹配，不会穿越。资产不存在时 `getAssets().open` 抛 `FileNotFoundException`，被 `catch (IOException …)` 接住，回 `unavailable()`。`/sw.js` 也会匹配这条规则，但包里没有 sw.js，结果同样是 `unavailable()`，和原来一样。这条改动是必须的：`main.js` 现在引入 `shelf.js`，旧名单里没有它，APK 的阅读页会加载失败。

## 验证

- 层级 1：工作树 `node --test test/`，52 个全过（原有 34 个，新增 18 个）。
- 层级 2：
  - 类型检查：工作树和主仓库各 12 条错误，去掉行号后完全相同（`main.ts` 8 条，`sync.ts` 4 条），`shelf.ts` 无错误。
  - 服务：工作树起在 4176，3b99e07 起在 4177，用 curl 对比 27 个路径。只有 `/shelf.js`（新文件，200）、`/main.js`、`/sw.js` 不同，其余状态码、类型、长度相同。`/..%2fserve.js`、`/%2e%2e/serve.js`、`/../serve.js`、`//main.js`、`/main.js%00`、`/Main.js`、`/main.js?v=1`、`/src/main.ts`、`/.js` 两边都是 404。
  - HEAD、POST、PUT、DELETE、OPTIONS 对 `/main.js`、`/sw.js`、`/`、`/nope.js` 的结果两边相同。
  - `/sw.js` 开头注入的清单是 9 个脚本，含 `/shelf.js`。
  - Java：本机其实有 JDK，在 `~/.local/share/jdk/jdk-21.0.13.1+2`。用它和 `android-35/android.jar` 按 `build.sh` 的参数编译全部 Java，工作树和基准都通过，警告数相同（14 条）。`package-reader.mjs` 产物里有 `shelf.js`，各模块的引用都在产物里。
- 层级 3（Chromium）：
  - 自写脚本，两版同一套操作，输出 `diff` 完全相同：书拖到文件夹 90%、80%、76%、74%、50%、26%、24%、10% 处（74%、50%、26% 放进去并高亮，其余排旁边）；书拖到已挨着的文件夹右边缘不动；文件夹拖进文件夹；删除含子文件夹的顶层文件夹，子文件夹“乙”“乙 (2)”改成“乙 (2)”“乙 (2) (2)”；删除嵌套文件夹，书上移一层；存文件夹失败、存书失败时状态和存储都不变；拖进文件夹时存书失败；新建时存储失败；刷新后保留。
  - 重跑实现者的 `regress.mjs`，两版输出相同，没有出错请求和页面异常。
  - Service worker 升级：同一个浏览器资料先开 3b99e07，缓存 `readtrail-v1` 里 10 项；换成新版后刷新，新 sw 激活，缓存多了 `/shelf.js`；断网刷新，书架能打开。旧缓存名不用改。

## 小问题（不阻断）

1. `sw.js:4` 用的 `scripts` 由 `serve.mjs:232` 注入。sw.js 单独拿出来不能运行，换别的静态服务提供时 sw 安装会报 `ReferenceError`。现在只有 `serve.mjs` 提供它，Android 不注册 sw，所以没有影响。`sw.js:3` 的注释已写明。
2. `processing.md` 说本机没有 JDK，不对。JDK 在 `~/.local/share/jdk/jdk-21.0.13.1+2`，只是不在 PATH。编译已补做；APK 没装到真机或模拟器上跑过（`adb devices` 为空），`agentdocs/general/reading-core.md` 要求的 APK 验证仍欠着，下次有设备时补。

## 备注

- 测试服务把导入的样书写进了工作树的 `data/`，该目录被 git 忽略。
