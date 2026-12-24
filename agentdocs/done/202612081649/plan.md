# 目的

给本地书架加入手动、按名称和最近阅读三种排序模式。

## Assets

- 网页书架 `src/bookshelf.ts` 与 `index.html`
- Android 本地书架 `android/src/app/readtrail/MainActivity.java` 与 `android/src/app/readtrail/Shelf.java`

## 总体计划

### 步骤一

在各端书架提供持久化的本地排序偏好。自动模式只对当前目录的呈现顺序生效，不写入手动顺序。保留移入文件夹操作，自动模式下不提交同级重排。

### 步骤二

以名称自然顺序及已有阅读记录中的时间排序。无阅读时间的书排在后面，文件夹按名称排列。验证切换和已有测试。
