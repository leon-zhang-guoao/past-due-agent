# 01: 探索并试用 Workspace 现有能力

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

Workspace 成员从 Explore 按任务类别查找当前可用的 Agent，了解相关 Skills、Connectors 和 Environment，编辑 Starter prompt 后直接创建 Session。具备权限的用户可以从现有 Agent 进入可编辑的复用流程。

## Acceptance criteria

- [ ] 侧边栏将 Dashboard 显示为 Explore，根路由和已有深链接保持可用。
- [ ] 成员可以按预定义任务类别和搜索查看可发现的 Agent，并看到推荐依据及适用条件。
- [ ] Agent 建议展示相关 Skill、Connector/MCP tool、Custom Tool 和 Environment 信息，且不把目录可见误称为已配置或可连接。
- [ ] Starter prompt 可编辑，提交后通过现有授权创建 Agent Session。
- [ ] 用户只有在具备现有权限时才能从 Agent 复用流程开始草稿。
- [ ] 无匹配或缺少条件时页面给出可理解的说明和下一步。

## Verification

通过 Console 用户路径和 on-premise Node HTTP 边界验证类别浏览、检索、授权、Session 创建和 Agent 复用。复用现有 Agent/Builder 页面及 Session 创建测试模式。

## Comments
基于 `.scratch/workspace-capability-explorer/spec.md`。
