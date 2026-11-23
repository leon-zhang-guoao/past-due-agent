# OMA 架构动态演示 POC

45 秒、1920×1080、60fps、无旁白的可编辑 HyperFrames + GSAP + SVG 项目。

标题：**One request. A complete Agent execution story.**

本版将原 30 秒编排延长至 45 秒。所有镜头、请求/响应流与转场使用原速度的 2/3，阅读与全景停留时间增加 50%。结尾聚焦一次请求的执行过程，采用 **One request. From input to execution to insight.**，副标题为 **Durable sessions · Pluggable harnesses · Isolated sandbox · Live observability**。

画面中的部署边界命名为 **OMA Platform**，右上角为 **ON-PREMISE Managed Agents**。部署依据是本仓库的 `apps/main-node`；源代码证据保留真实路径。

## 预览与输出

- 交互预览：http://127.0.0.1:3042/preview.html
- 成片：`output/oma-architecture-45s-1080p60.mp4`
- 英文旁白版：`output/oma-architecture-45s-1080p60-english-narration.mp4`
- 旁白稿与时间标记：`narration.json`；可复用的合成命令：`npm run render:narrated`
- 关键帧：`output/keyframes/`
- 自动检查：`output/review.json`、`output/hyperframes-check.json`

## 重新制作

在本目录运行：

```sh
npm ci --workspaces=false
npm run build
npm run serve
```

保持预览服务运行，在第二个终端执行：

```sh
npm run review
npm run check
npm run render
```

英文旁白版在静音成片生成后，通过 `npm run render:narrated` 单独导出。原视频文件保持不变。旁白使用分段时间标记与六个镜头对齐；合成后的 MP4 含 AAC 音轨。

需要 Chromium。`browser.mjs` 自动寻找 macOS 上的 Playwright headless shell 或 Google Chrome；其他环境设置 `HYPERFRAMES_BROWSER_PATH` 为 Chromium 可执行文件的绝对路径。FFmpeg 和 FFprobe 随 npm 依赖安装。渲染脚本关闭 HyperFrames 遥测。

## 编辑入口

| 文件 | 内容 |
|---|---|
| `architecture.json` | 节点、部署边界、真实依赖、SVG 连接路径、代码证据 |
| `storyboard.json` | 六段叙事、标题、时间窗、镜头和焦点 |
| `sequence.json` | 每次请求、响应、事件动画的时间与语义 |
| `design-tokens.json` | 品牌色、流向色和字体 |
| `build.mjs` | 复用组件和单一可暂停 GSAP 时间线 |
| `index.html` | 生成的 HyperFrames composition |
| `preview.html` | 播放、暂停、拖动时间轴 |
| `review.mjs` | 布局、连接端点、运行错误和 seek 确定性检查 |

修改 JSON 或 `build.mjs` 后重新 build，再刷新预览。直接修改 `index.html` 会被下次 build 覆盖。

## 叙事

| 时间 | 内容 |
|---|---|
| 0–6 秒 | 建立“一次请求”的主题 |
| 6–15 秒 | API 保存输入，Session worker 获取输入；冻结配置绑定 |
| 15–24 秒 | Harness 发起模型调用并处理响应 |
| 24–34.5 秒 | 命令入队，经 worker API 交付给 sandbox-worker；结果返回 Harness，进入下一次模型调用 |
| 34.5–41.25 秒 | 聚焦持久事件发布与临时 token 流的区别 |
| 27.5–45 秒 | 回到完整架构，保留可读全景 |

## 架构范围与限制

默认已创建 Session、已准备隔离沙箱，展示 DefaultHarness、external 模式下运行于 main-node 内的 Session Execution Worker、通过独立 sandbox-worker 执行工具的部署配置。事件存储为 SQLite 或 PostgreSQL。sandbox-worker 通过受认证的 worker API 获取工作并提交结果，不直接连接 SQL。

Agent 是冻结配置，Harness 才是运行执行逻辑。持久事件先写入 SQL，再向 EventStreamHub 发布；临时模型流直接进入 Hub。事件在整个执行过程中发生，最后的可观测性镜头是讲解聚焦。

动画时间为叙事编排，不是线上耗时测量。模型端点的位置取决于配置。不包括资源准备、Vault、Memory、MCP、委派、Temporal、评估和恢复；这也不是 LocalSubprocess 配置。连接证据见 `architecture.json`。

## 检查说明

`review.mjs` 检查 102 个时间点，生成 10 张关键帧，检查卡片文字、标签重叠、焦点裁切、SVG 连接端点和代码证据，并比较不同 seek 顺序回到同一时间时的像素。

HyperFrames 的 HTML 连接检查器不将纯 SVG 节点识别为可连接锚点，会报告 `connector_detached` 警告；项目另以 SVG 本地坐标直接验证所有连接端点。原始诊断保留在输出目录。这些检查不代替真实 OMA 请求的端到端验证。

字体为本地 Inter，许可见 `assets/fonts/OFL.txt`。
