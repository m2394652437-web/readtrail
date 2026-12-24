# 目的

让 Android 原生书架的多选书堆拖动与电脑端一致。

## Assets

- Android 书架 android/src/app/readtrail/{MainActivity,Shelf,ShelfLayout}.java
- 电脑书堆 src/bookshelf.ts 与 style.css

## 总体计划

### 步骤 1

增加手机多选入口、选中样式、最多六张代表封面的书堆，以及长按拖入文件夹。无效释放保留选择和排序，成功移动完整选集并一次保存。

### 步骤 2

审核行为和减弱动画设置，运行测试并编译签名 APK。
