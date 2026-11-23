# 07: 修复 Activities 抽屉宽度与视觉风格

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build
修复部署截图中 Ask OMA Activities 抽屉过窄的问题，并使历史列表和详情面板使用 OMA Console 的视觉 token。

## Acceptance criteria
- [x] 桌面抽屉覆盖足够宽的可用空间，不再受通用 Dialog 的窄屏最大宽度限制。
- [x] Activity 历史列表、筛选器、选中态、对话详情和错误提示采用 OMA 背景、文字、边框、品牌和错误色彩 token。
- [x] Activity 查看、筛选、归档、详情链接、刷新和键盘关闭行为保持不变。

## Verification
运行 Explore 交互测试和 Console typecheck，使用测试断言确认抽屉宽度约束与 OMA 颜色类，运行 diff check。

## Comments

- Impact matrix: Console presentation only. Ask OMA history APIs, activity filtering, archive/restore behavior, transcript rendering, and direct `/ask-oma` route stay unchanged. No SDK, REST, storage, Session, Builder MCP, or background work changes.
- Builder MCP: no tool change; this is a Console presentation fix.
- Verification: Explore + Workspace Settings tests passed (10/10), Console typecheck and `git diff --check` passed. The Explore drawer interaction test asserts the explicit wide breakpoint maximum and OMA `bg-bg`/`text-fg` styling.
