# 02: 从 Explore 使用 Ask OMA 查找能力

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 01
Spec: ../spec.md

## What to build

Workspace 成员从 Explore 用自然语言描述任务，Ask OMA 根据当前用户可发现且可使用的 Agents 和支持资源给出可操作建议，并能继续试用或进入资源页面。

## Acceptance criteria

- [ ] Ask OMA 可从 Explore 发起并保留现有个人 Activities 历史。
- [ ] 回答仅基于当前用户可发现的 Agent、连接目录/绑定状态、Environment 信息和已发布可引用内容。
- [ ] 回答说明推荐线索和缺少条件，并提供可操作的 Agent 或资源入口。
- [ ] 无匹配时明确说明，不凭名称或未经证实的能力作确定承诺。
- [ ] Ask OMA 访问失败时不阻断手动浏览与搜索。

## Verification

在 Console 入口验证自然语言查找和继续试用，通过 on-premise Node 路由验证授权资源范围和空结果行为。若增加 REST API，同步 TypeScript SDK 并验证 SDK 经真实 Node HTTP 路由。

## Comments
基于 `.scratch/workspace-capability-explorer/spec.md`。
