# 06: 收敛 Explore 任务发现与资源浏览流

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build
根据部署后的桌面端反馈，收敛 Explore 的入口、布局、Agent 卡片与使用统计呈现。

## Acceptance criteria
- [x] Ask OMA 是唯一任务推荐入口；活动历史从 Explore 右侧抽屉访问，Advanced sidebar 不再重复提供入口。
- [x] 分类筛选与 Agent 卡片紧随 Task Discovery；页头不再显示第二个能力搜索入口，Agent 搜索归入 Available to try。
- [x] Agent 以简洁卡片呈现，配置详情可展开，默认最多显示六个并可显示更多。
- [x] 管理员 Resource Usage 使用横向排行，显示计量单位和样本说明，Skill 仍明确标为绑定数。
- [x] Activities drawer 可通过键盘关闭；原 `/ask-oma` 路由继续可直接访问。

## Verification
运行 Explore 与 Settings 相关 Console 测试、Console typecheck、diff check。浏览器视觉检查需在 OMA 部署环境进行；本次先确认组件交互和语义结构。

## Comments

- Impact matrix: Console only. Ask OMA history/read APIs are reused without contract changes. SDK, persisted Session data, platform-owned Agents, document extraction, scheduled work, integrations, Builder MCP, evaluations, delegation, and local runtime contracts are unaffected.
- Builder MCP: no tool change; this is a Console navigation and presentation refinement.
- Verification: `pnpm --filter managed-agents-console exec vitest run src/pages/Dashboard.test.tsx src/pages/WorkspaceSettingsHome.test.tsx` passed (10 tests); Console typecheck and `git diff --check` passed. The drawer test verifies open, refresh affordance, omission of the separate Ask form, and Escape-to-close behavior. No API or SDK contract changed.
