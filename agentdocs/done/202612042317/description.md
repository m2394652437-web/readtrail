# 书架规则抽成 shelf.ts，脚本按规则提供

serve.mjs 按 `/名字.js` → `src/名字.ts` 提供脚本，sw.js 离线清单由 serve.mjs 注入，Android 阅读页同规则取脚本。书架文件夹规则和拖动落点搬进纯函数模块 src/shelf.ts，新增 18 项测试。52 项测试、类型检查对比、Chromium 新旧版逐字对比回归和独立审核通过。APK 未在真机验证。
