# 目的

电脑网页版和 Android 原生书架双向同步文件夹树、书本归属和每层顺序。首次合并现有布局，书本保持手动下载。

## Assets

- src/bookshelf.ts、src/reader-sync.ts、library.mjs
- android/src/app/readtrail/

## 总体计划

1. 实现共享布局协议与服务端合并。
2. 接入网页书架与同步。
3. 实现 Android 文件夹浏览、整理、同步。
4. 验证冲突规则、同步和下载后的书本位置。
