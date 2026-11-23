# 进程停止了，Session 没有消失。

时长：75 秒

| 时间 | 画面 | 旁白 / 屏幕文案 |
| --- | --- | --- |
| 0–05 | Console：订单风险 Agent 正在运行，突出显示待完成的 Open Atlas 查询。次要区域展示 main-node 终端。 | `Agent 正在调查哪些订单可能无法按时交付。` |
| 05–10 | 进程停止。Console 从 running 变为 interrupted；Slack 中的原始请求仍然可见。 | `随后，进程在结果交付前停止了。` |
| 10–17 | 停留在 Session Event Log，展示中断前已经提交的工作。 | `Session 没有消失。已提交的消息、工具调用和结果都留在事件轨迹中。` |
| 17–28 | 重启 main-node，展示恢复扫描和 Session 变为 idle。若剪掉等待时间，显示 `录制速度 4×`。 | `重启后，OMA 会找到未完成的 turn，并把它整理成一致的 Session。` |
| 28–38 | Console Event Log：中断事件或占位结果，随后是 idle 状态。放大状态区域。 | `它不会假装之前的模型请求已经完成。团队能准确看到运行停止的位置。` |
| 38–48 | 操作人员在同一个 Session 中点击 Continue，并提交简短追问。 | `现在，操作人员选择在同一个 Session 中继续，已有历史完整保留。` |
| 48–61 | Agent 查询 Open Atlas，形成订单风险结果。 | `Agent 使用这些历史继续调查，并把答案连接到证据。` |
| 61–68 | Slack 线程收到最终回复。 | `业务团队得到答案，技术团队保留完整运行记录。` |
| 68–75 | 回到简洁的 OMA Control Surface 和 CTA。 | `Run agents where your systems live。体验恢复故事。` |
