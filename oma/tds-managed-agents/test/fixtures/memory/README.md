# Memory Store E2E fixtures

这组文档用于验证 Main-node on-premise 与 self-hosted isolated sandbox 的 Memory Store 集成。默认环境是 `env_opensandbox_allinone`，sandbox 工作目录是 `/sandbox`。Memory 的显示路径不是容器内的固定路径；Agent 必须使用平台注入的 `OMA_MEMORY_<STORE_NAME>` 环境变量。

## 使用方式

每个 case 都是独立的手工 E2E 测试。除非文档明确要求复用同一个 store，否则每次都使用新 store。执行前必须把 store 恢复到该 case 的“初始状态”；不能沿用上一个 case 的文件、内容或版本。每个 case 都明确说明哪些文件由 Console 预先创建、哪些文件由 Session A 创建、哪些文件由 Session B 只读。

```text
Store name: opensandbox-memory-e2e-20260902
Environment variable: OMA_MEMORY_OPENSANDBOX_MEMORY_E2E_20260902
```

推荐顺序：

1. `case-01-basic-empty-file-mount.md`：绑定、目录和空文件。
2. `case-02-attachment-analysis-empty-memory-file.md`：真实附件分析及空文件写入。
3. `case-03-cross-session-persistence.md`：跨 Session 持久化。
4. `case-04-bidirectional-sync-and-versioning.md`：sandbox 写回和版本历史。
5. `case-05-read-only-memory-store.md`：只读权限。
6. `case-06-multiple-stores-and-custom-mount-path.md`：多 store 隔离和 custom mount path。
7. `case-07-zero-byte-create-and-delete-sync.md`：零字节创建、更新和删除同步。
8. `case-08-provisioning-failure-no-retry-storm.md`：失败收敛和无 retry storm。

## 通用 Console 准备

1. 确认 `env_opensandbox_allinone` 可用。
2. 打开 Environment profile，确认 worker 已重新注册；Memory 能力应为 `synchronized`。若仍为 `unsupported`，执行 Reset runtime binding 并重启该环境 worker。
3. 在 Memory Stores 页面创建本 case 要求的 store。
4. 在详情页核对文件路径、大小和 SHA-256；空文件必须显示 `0 B`。
5. New Session 选择分析附件 agent，Environment 选择 `env_opensandbox_allinone`，绑定指定 Memory Store，并按 case 设置权限/mount path。
6. 需要附件时，使用 `test/fixtures/presentation-renderers/echarts-capacity-heatmap.json`。
7. 执行后同时检查 Session、sandbox、Debug/System events、Memory 文件列表和 Version history。

## 通用判定规则

- 成功 mount 必须通过 `OMA_MEMORY_...` 得到实际目录；不可依赖硬编码 `/mnt/memory`。
- self-hosted sandbox 的实际路径可能是 `/sandbox/...` 或 provider 为 Session 准备的其它目录。
- Session idle 后 sandbox 应在正常回收窗口内 exited，不能持续产生 provisioning events。
- 预期失败必须有一次明确的 terminal error，并停止；不能每几秒创建新 attempt。
- 每个 case 记录 Session ID、sandbox ID、store ID、环境变量值、resolved path、文件大小、SHA-256 和关键 event 时间戳。

## 清理

归档测试 Session，确认 sandbox 已 exited，确认同步和版本历史后再删除测试 Memory Store。跨 Session/版本测试在验证完成前不要删除 store。
