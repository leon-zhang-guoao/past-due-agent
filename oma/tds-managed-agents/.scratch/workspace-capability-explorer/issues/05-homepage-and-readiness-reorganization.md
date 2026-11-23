# 05: 将首页调整为 Explore 并迁移 Readiness

Category: enhancement
Status: ready-for-agent
Execution: in-progress
Blocked by: 01
Spec: ../spec.md

## What to build

Console 首页聚焦能力发现与资源复用。管理员在 Workspace Settings 首页管理 Readiness 和 Preflight，成员仍能通过首页访问学习内容与 Ask OMA 活动。

## Acceptance criteria

- [ ] Dashboard 导航显示为 Explore，首页标题与任务发现目标一致。
- [ ] Workspace Resources 和 Recent Sessions 不再显示在首页。
- [ ] 架构视频和 Showcases 入口保留。
- [ ] Ask OMA Activities 在首页保留当前用户的近期活动摘要和完整历史入口。
- [ ] Workspace Readiness 与 Preflight 可从 Workspace Settings 首页访问并正常工作。
- [ ] Explore 与 Settings 在窄屏、键盘和读屏路径下可用。

## Verification

通过 Console 页面验证导航、路由、模块移动及保留/移除内容。运行 Console 类型检查和相关测试，并在实际浏览器视口检查桌面、平板和窄屏布局。

## Comments

- Impact matrix: Console route/rendering only. Workspace readiness and preflight API contracts remain unchanged; SDK consistency review is not applicable. Platform-owned Agents, document extraction, scheduled/background work, integrations, evaluations, delegation, and local runtimes are unaffected. No persisted configuration or historical Session data changes.
- Builder MCP: no tool change; Settings readiness is an administrator Console task and does not fit Builder MCP configuration/publication responsibilities.
- Evidence: focused Dashboard + Settings home tests 9/9, Console typecheck, and diff check pass. Full Console suite reports 9 unrelated failures across credential update, Agent version selection, Paperless picker, and Session attachments. Browser viewport verification remains unrun.
基于 `.scratch/workspace-capability-explorer/spec.md`。
