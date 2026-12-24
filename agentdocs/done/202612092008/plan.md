# 目的
手机通过系统相机扫描电脑端二维码，连接阅迹书库。
## Assets
- `src/reader-sync.ts`、`serve.mjs` 和 Android 客户端现有同步流程。
## 总体计划
1. 电脑端为每个可访问的局域网地址生成二维码，链接形如 `http://IP:PORT/pair.html#code=CODE`。
2. 手机打开配对页，可在浏览器连接，或点击打开 Android 阅迹。原生链接形如 `readtrail://pair?server=IP%3APORT&code=CODE`。
3. 沿用既有同步凭据与手动配对路径，验证服务端授权、二维码和 Android 构建。
