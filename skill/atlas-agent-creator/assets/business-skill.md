---
name: example-business-analysis
description: Replace with the business questions or actions this Skill handles and when the agent should load it.
---

# {{业务 Skill 名称}}

1. **确定要回答的问题。** 写清实际支持的意图、默认范围以及需要消歧的身份。把实体、时间、粒度、筛选、单位/分母和输出范围固定成可检验的查询计划。
2. **查询并读取事实。** 为每种主要意图链接实际 `.eql` 样例以及该模式使用的字段和参数契约。给出适用于此图的内联或 retained 读取路径，以及分页和部分结果处理。记录实际请求和响应之间的关联。
3. **解释并交付。** 链接对应指标解释与输出格式。核对返回事实与已确认范围、身份和时间的对应关系，并逐一处理用户需要的数据项与具体缺口。将工具拒绝、不可验证数据和真实空结果按业务语义处理。
