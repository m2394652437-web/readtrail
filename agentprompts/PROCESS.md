# 目的
根据plan.md以及以下规则, 完成代码的编写以及processing.md的编写
注:{arg}为待传入的可变参数

## Assets   
   已归档的记录: ./agentdocs/done/	
   放置正在进行的工作的记录: ./agentdocs/working/	
   当前任务工作树: ./agentdocs/working/work_{arg}

   项目通用规范库: ./agentdocs/working/general
   计划: ./agentdocs/working/work_1/plan.md
   目标写入文件: ./agentdocs/working/work_{arg}/processing.md
    
## 规则
先查看plan.md和./agentdocs/working/general下的文件
格式:
 # 目的
   根据需求得到一个整体的实现方向
 ## 总体计划
   根据方向得到一个总体的路径
 - [ ] 步骤1
   - 做了:
   - 关键决策:
   - 注意(没有则不写): 
   
 - [ ] 步骤2
   同理

完成后
1. 将修改提交至git的新建工作树里
2. 新开一个subagent用于审核代码
   将当前工作文件夹./agentdocs/working/work_{arg}/ 和对应git 工作树传给它
   并且将其根据./agnetprompts/REVIEW.md 的规则开始审核代码
3. 等待审核结果
   - 通过则下一步
   - 不通过则通知父agent重新进行计划
4. 清理不再需要的文件与内容, 以免为后续工作造成麻烦
5. 合并git 工作树进主分支并清理
 
