# Rust 工程环境的常用依赖与工具建议

日期：2026-10-13。当前 Rust/复合镜像已提供 rustc、Cargo、rustup、rustfmt、clippy、C/C++ linker、pkg-config/OpenSSL 开发库和通用工程工具。12 项通用 crates 已加入两个镜像的构建定义，共用锁定模板与源码缓存；额外工具和大型业务依赖仍为候选。

## 已加入的通用库基线

| 能力 | crates | OMA 场景 |
|---|---|---|
| 序列化 | serde、serde_json | API、结构化文件、报告与交接数据 |
| 异步与 HTTP | tokio、reqwest | REST 验证、并发任务、业务接口访问 |
| 错误处理 | anyhow、thiserror | 应用上下文错误和库的类型化错误 |
| 日志 | tracing、tracing-subscriber | 结构化日志与排障 |
| 命令行 | clap | 任务 CLI 的参数校验与帮助 |
| 数据文件 | csv | CSV 导入、导出和对账 |
| 临时文件 | tempfile | 批处理暂存与清理 |
| 文本匹配 | regex | 内容验证与提取 |

这是按任务覆盖提出的成熟生态选择，不是下载量排名；12 个 crates 已组成通用 profile，不打开全部 features。reqwest/tokio 的功能和 TLS backend 需要按项目、企业 CA/代理需求选择；HTTP 库存在不代表网络授权或凭证注入已完成。

按需要增加：时间/业务标识选 chrono 或 time、uuid；文件遍历选 walkdir/globset；Web/backend 选 axum/tower、数据库选 sqlx 或具体 driver、gRPC 选 tonic；数据分析选 Polars/Arrow。zip/tar 等归档 crates 本身不等于受限安全解压 helper。大型 Web/DB/data 栈不默认全部捆入每个工程镜像。

## 工具与 library 不同

Cargo nextest 适合作为测试增强工具；cargo-llvm-cov 可提供 coverage，但需额外匹配的 LLVM tooling。cargo-audit/deny 可以用于依赖政策检查，相关 advisory/政策数据和网络要求需单独维护。这些工具也尚未加入镜像，不能把存在 clippy 当作已经完成安全扫描。

普通 library crates 通过 Cargo.toml 声明；cargo install 安装的是提供 executable 的工具，不是全局 library 环境。预热可采用：

```bash
# 对已经包含实际版本与完整 Cargo.lock 的 profile/project 执行。
cargo fetch --locked --manifest-path /path/to/profile/Cargo.toml
cargo test --locked --offline --manifest-path /path/to/profile/Cargo.toml
```

fetch 下载源码/registry index，不代表所有项目都可直接 use，也不代表完成所有 targets/features 编译。运行离线构建还要求匹配 lock、toolchain、target、features 和 build script 所需的额外资源。缓存不会覆盖项目的 manifest/lock。

共享文件为 `common/rust-baseline/Cargo.toml`、`Cargo.lock`、`src/lib.rs`，镜像内路径 `/opt/oma-rust-baseline`。构建以非 root 用户 fetch 到 `/home/oma/.cargo`，执行锁定离线测试并在同一层清除 target。运行验收复制模板到可写临时目录再编译，验证 cache 足以支持这组 features；不保留跨项目通用编译产物。

模板 reqwest 关闭 default features，启用 rustls 和 JSON；Tokio 启用 macros、rt-multi-thread、time。TLS 使用系统证书验证，企业 CA/代理仍需项目或环境配置。缓存下载不指定 target，包含锁文件各平台依赖；不额外安装其他编译目标。这里的“加入”是 manifest + 锁文件 + 构建时源码缓存，不是 Cargo 全局 library 安装。

新项目可复制模板，现有项目仍由自己的 manifest/lock 决定。标准命令：

```bash
cp -R /opt/oma-rust-baseline /sandbox/my-rust-project
cd /sandbox/my-rust-project
cargo test --locked --offline
```

维护时修改模板后执行 `cargo generate-lockfile`、`cargo fetch --locked` 和 `cargo test --locked --offline`，审阅完整锁文件。不要对已有项目盲目覆盖 Cargo.toml/Cargo.lock。

锁定直接依赖版本：

| crate | 版本 |
|---|---|
| serde | 1.0.229 |
| serde_json | 1.0.154 |
| tokio | 1.53.2 |
| reqwest | 0.13.5 |
| anyhow | 1.0.104 |
| thiserror | 2.0.21 |
| tracing | 0.1.44 |
| tracing-subscriber | 0.3.23 |
| clap | 4.6.7 |
| csv | 1.4.0 |
| tempfile | 3.27.0 |
| regex | 1.13.1 |

包含 192 个 registry packages（含跨平台/可选依赖），均记录 registry checksum；源码缓存体积大于这 12 个直接库，不能按直接库数量推算镜像大小。

## 本轮验证

开发机使用临时目录中的官方 Rust 1.99.0（macOS arm64），验证 `cargo fetch` 和 `cargo test --locked --offline`：2 项测试全部通过，覆盖 CLI/JSON/CSV/临时文件、错误上下文、日志、异步任务及 loopback HTTP JSON 请求。测试服务不访问外部系统。构建脚本 dry-run、最小 context 文件检查及 Shell/Python 语法检查通过。

用户选择跳过 VM 连接，因此尚未执行 Linux Docker build、测量最终镜像大小或做 OpenSandbox/OMA Session 验收。构建定义会在目标 Linux 平台再次编译和测试；本地测试不代替该验收。

## 一手依据

- [Cargo dependencies](https://doc.rust-lang.org/cargo/guide/dependencies.html)、[cargo fetch 与 offline/locked 语义](https://doc.rust-lang.org/cargo/commands/cargo-fetch.html)。
- [Serde](https://serde.rs/)、[Tokio](https://tokio.rs/)、[Reqwest](https://docs.rs/reqwest/latest/reqwest/)、[Clap](https://docs.rs/clap/latest/clap/)。
- [Anyhow](https://docs.rs/anyhow/latest/anyhow/)、[Thiserror](https://docs.rs/thiserror/latest/thiserror/)、[Tracing](https://docs.rs/tracing/latest/tracing/)、[CSV](https://docs.rs/csv/latest/csv/)。
- [Nextest](https://github.com/nextest-rs/nextest)、[RustSec tooling](https://github.com/RustSec/rustsec)。
