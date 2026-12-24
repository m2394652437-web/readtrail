# 目的

Android 书架显示与已下载书本有关的电脑文件夹，手机本地文件夹照常回传。

## Assets

- 当前工作目录 agentdocs/working/work_1
- Android 源码 android/src/app/readtrail
- 历史任务 agentdocs/done/202612072138

## 总体计划

### 步骤 1

保存 Android 本地创建的文件夹标记，根据本地书本与文件夹投影决定书架和移动菜单的可见范围。保留同步布局和排序数据。

### 步骤 2

运行布局回归测试，重新生成并校验签名 APK，归档审核结果。
