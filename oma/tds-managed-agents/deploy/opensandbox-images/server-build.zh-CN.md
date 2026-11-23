# 服务器构建与 worker.env 配置

当前用户选择跳过提供 SSH 信息，因此没有连接 VM、实际构建镜像、创建 OMA Environment 或启动 worker。本文和脚本用于在服务器执行下一步，配置模板不含真实凭证。

## 构建和记录

在有 Linux Docker engine 的 OpenSandbox VM 上运行；Docker engine/context 应与 OpenSandbox Server 实际使用的 engine 一致，否则本地 tag 不能保证被 Server 找到。需要 Python 3.9+、Docker CLI 和拉取/构建网络。

```bash
python3 deploy/opensandbox-images/build-engineering-images.py --dry-run
python3 deploy/opensandbox-images/build-engineering-images.py
```

默认构建 Node、Python、Rust、Clojure、multilang 五个工程镜像，使用独立的时间戳候选 tag，不重用已配置的 `0.1`。按需选择：

```bash
python3 deploy/opensandbox-images/build-engineering-images.py --profiles python rust
```

脚本只复制 Dockerfile 与 common 构建材料到临时 build context，不上传整个 checkout、worker.env 或 SSH 文件。构建顺序执行，避免同时编译所有工具链。不会安装 worker、发布镜像、修改现有 Environment 或启动服务。

输出目录默认为 `deploy/opensandbox-images/reports/<tag>/`，包括：

- `<profile>.build.log` 与 `<profile>.smoke.log`。
- `images.json`：逐镜像真实状态；成功时包含本地 image ID、OS/architecture 和 Docker image size bytes。
- Docker smoke 成功镜像对应的 `workers/oma-engineering-<profile>/worker.env.example`，image tag 已匹配实际构建。dry-run 也会生成示例，但状态仅为 dry-run，没有 image ID 或构建成功结论。

某镜像失败会保留日志并继续尝试其余镜像，最终退出码为 1。仅 build 成功但 smoke 失败的镜像不会生成本轮通过验收的配置示例。脚本拒绝覆盖已有输出目录。

Docker smoke 使用 image 的非 root 用户，明确执行已有工程 smoke 入口；Node/Python/Rust 测试禁用网络，Clojure/multilang 测试允许 Docker 默认网络用于首次 Maven 解析。没有业务凭证挂入容器。Docker smoke 不等于 OpenSandbox/OMA Session 验收；之后仍需实际 SDK 创建、文件写入、命令、取消和业务测试验证。

最终发布前固定各 source image digest、保存构建记录，推送仓库后优先配置 registry digest。报告中的本地 image ID 不是可在另一台机器拉取的 RepoDigest。

## 每个镜像的 worker 配置

源码中有六份模板：五份 `workers/oma-engineering-{node,python,rust,clojure,multilang}/worker.env.example` 和 `workers/oma-verification/worker.env.example`。构建脚本处理五个工程镜像；浏览器镜像单独构建。每份使用正确的 provider/work types 和 `/sandbox`，但端点、Environment ID 和凭证需要真实配置。

| 配置 | 意义 | 是否可共享 |
|---|---|---|
| OMA_BASE_URL | OMA control plane 的可达地址 | 同一部署可共享 |
| OMA_ENVIRONMENT_ID / OMA_ENVIRONMENT_KEY | 该 worker 服务的 Environment 与 scoped key | 每个镜像的 Environment 单独对应；不要拿 AIO key 当新 Environment key |
| OMA_WORKER_NAME | 稳定实例标签 | 各实例不同 |
| OMA_SANDBOX_PROVIDER / OMA_WORKER_RUNNER | 两者均为 opensandbox | 五份一致 |
| OPENSANDBOX_URL / OPENSANDBOX_API_KEY | OpenSandbox Server 地址/认证 | 同一服务可共享；与 OMA worker key 不同 |
| OPENSANDBOX_IMAGE | 本 worker 创建 sandbox 使用的镜像 | 各 profile 对应自己的实际 tag/digest |
| OMA_IMAGE_CAPABILITIES_JSON | 对应镜像的声明能力清单；由 worker 随轮询上报 | 各 profile 不同；不含密钥，需与构建镜像同步更新 |
| OPENSANDBOX_WORKDIR / OPENSANDBOX_HOME_DIR | 执行目录、能力声明目录 | 均为 /sandbox |
| OPENSANDBOX_USE_SERVER_PROXY | SDK exec/file 通过 Server proxy | 当前 true；不是 SSH 凭证代理或网络白名单 |
| OMA_WORK_TYPES | 六种 sandbox 生命周期、exec 和文件操作 | 含 sandbox.write_files；不接收 harness turn 等其他队列类型 |
| OMA_WORK_CONCURRENCY | worker 同时处理的队列 work slots | 默认 2；不等于 active sandbox 数、测试并发或 CPU/memory 限额 |

一个 worker 进程配置一个 Environment 和一个镜像。同一 Environment 的副本要保持一致的镜像/能力；不能通过五份不同镜像 worker 配置混在同一个 Environment 中来实现语言自动路由。

真实配置复制到服务器受控目录，例如 `/etc/oma/sandbox-worker/oma-engineering-python.env`，权限 600，不提交 Git。不把 control-plane 租户 API key 或模型 key 填成 Environment worker key。尚未提供真实 IDs/keys，所以当前模板不可直接用于业务。

已有 standalone worker artifact 的部署可使用仓库原有 unit：

```bash
# 确认输出目录中该镜像状态 docker-smoke-passed，再复制并填写真实值。
sudo install -m 600 /path/to/reports/workers/oma-engineering-python/worker.env.example /etc/oma/sandbox-worker/oma-engineering-python.env
# 完成配置和 OpenSandbox/OMA 验收后，按已有部署流程启动相应实例。
# sudo systemctl start sandbox-worker-standalone@oma-engineering-python
```

本次没有改造或重启已有 worker binary；应使用与 OMA Server 协议兼容的已部署版本。已有源码启动方式与 standalone 布局见 `apps/sandbox-worker/STANDALONE.md`。

## Rust 补充范围

Rust 与复合镜像构建定义已加入 12 项通用 crates 的共享 Cargo.toml/Cargo.lock。构建以非 root 用户下载源码、离线编译并验收，然后清理 target；Docker smoke 复制模板再次离线测试。构建脚本的最小 context 明确包含这三个基线源文件，不包含 target 或 worker.env。依赖列表、features 与验证边界见 [Rust 依赖说明](rust-dependencies-review.zh-CN.md)。用户已选择跳过 VM 访问，尚无实际 Linux Docker build/OMA Session 结果。
