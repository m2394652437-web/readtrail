# 目的
根据需求, 设计实际的实现路径并且要求写入plan.md
注:{arg}为待传入的可变参数

## Assets
    历史工作档案文件夹: ./agentdocs/
    已归档的记录: ./agentdocs/done/
    放置正在进行的工作的记录: ./agentdocs/working/
    当前任务工作树: ./agentdocs/working/work_{arg}

    任务执行记录: ./agentdocs/working/work_{arg}/processing.md
    代码审核记录: ./agentdocs/working/work_{arg}/review.md
    
    目标写入文件: ./agentdocs/working/work_{arg}/plan.md
    
    
## 规则
plan.md的编写应当符合以下格式与规则:
 # 目的
   根据需求得到一个整体的实现方向
 ## Assets
    历史工作档案文件夹: ./agentdocs/
    已归档的记录: ./agentdocs/done/
    放置正在进行的工作的记录: ./agentdocs/working/
    当前任务工作树: ./agentdocs/working/work_{arg}
    
 ## 总体计划
   根据方向得到一个总体的路径
 ### 步骤1
   将路径拆分为独立的工作
 ### 步骤2
 ...
