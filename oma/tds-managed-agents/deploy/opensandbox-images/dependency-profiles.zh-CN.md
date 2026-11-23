# 工程沙箱默认依赖与 SSH/SFTP 分工

日期：2026-10-13。此文件区分已加入构建定义的能力与候选依赖；Python 业务集、Babashka、Leiningen 及 12 项 Rust 通用 crates 的锁定缓存已加入构建定义，其他候选库仍处于设计阶段。

## SSH/SFTP 的四层职责

| 层 | 所需能力 | 当前状态 |
|---|---|---|
| 镜像工具 | OpenSSH client：ssh/sftp/scp/ssh-keygen 等；rsync 用于增量同步 | 共用工程安装脚本及浏览器 Dockerfile 已加入；未启动 SSH server，也未实际建立连接 |
| 网络策略 | sandbox 到目标 SSH 主机/跳板机的 TCP 连通、DNS、实际端口白名单（通常 22）、必要的远端/VM 防火墙放行 | 需在实际 Server/runtime 部署验证；当前 OMA worker 创建路径未显式传 networkPolicy |
| 认证与信任 | 远端账户、受控 SSH 身份/短期证书或连接代理、可信 known_hosts/host CA | 尚未实现通用 OMA SSH 凭证代理；不能把 HTTP header 注入机制视为已有 SSH 支持 |
| 远端授权与任务策略 | 是否允许 shell、文件读写、目录范围、部署与 sudo；SFTP-only 账户与部署账户可以不同 | 按业务/运维任务配置，网络放行不授予远端权限 |

SFTP 是基于 SSH 的文件传输；不同于 FTP/FTPS。从 sandbox 访问远端只需客户端，镜像中不需要额外开放入站 22 或运行 sshd。rsync over SSH 还要求远端安装 rsync。

自动化 SSH 应配置 BatchMode、连接超时、明确的 host key 验证。不要为方便把 StrictHostKeyChecking 关闭；ssh-keyscan 本身只能收集公钥，不能证明该公钥可信。SSH 密钥/密码/真实主机账户不能写入 image。若必须保持 OMA“凭证不进入 sandbox”的约束，可设计 SSH/SFTP broker 或对应 MCP/custom tool，由受控服务持有身份并执行连接；此设计尚未实现，不应声称普通 HTTP outbound proxy 自动完成 SSH 握手。

## 依赖分层

1. **运行时与工程工具**：语言、包管理器、编译依赖、lint/test CLI、SSH/归档工具；可默认安装。
2. **小型通用依赖集**：支持临时脚本/起步项目；Python 可以安装到默认 venv，Rust/Clojure 提供 manifest 与可验证的缓存。模板不会自动影响所有仓库。
3. **业务/框架依赖集**：API、数据文件、数据库、AI 等按场景构建变体或挂载锁定依赖，避免每个任务承担全部依赖。

所有项目仍以 pyproject/uv.lock、Cargo.toml/Cargo.lock、deps.edn 和相应版本/仓库策略为准。镜像预装、缓存或模板不能代替项目依赖声明。Python 另建的项目 venv 默认不会继承镜像默认 venv 的库。

## 通用依赖集与实现状态

| 语言 | 建议通用工具 | 建议通用库 | 提供方式 |
|---|---|---|---|
| Python | uv、pytest、pytest-cov、ruff；mypy 按静态类型需求加入 | httpx、requests（已有脚本兼容）、pydantic、PyYAML、tenacity、rich | 默认 `/opt/venv`，使用 python/python3/pip；项目可另建自己的 venv 与锁定依赖 |
| Rust | 已有 rustfmt/clippy；cargo-nextest 作为测试增强；cargo-audit/deny 按安全策略选装 | serde/serde_json、tokio、reqwest、anyhow/thiserror、clap、tracing/tracing-subscriber、csv、tempfile、regex（已加入） | 版本化 Cargo 模板；构建时按锁定 manifest fetch 源码，按目标平台/feature 有选择预编译。cargo install 用于提供二进制的工具，不是全局安装普通 library crate |
| Clojure | Babashka、Leiningen 已加入；clj-kondo、cljfmt 为候选 | core.async、Cheshire、clj-http、Malli、tools.logging、test.check；clojure.test 为核心运行时自带 | 版本化 deps.edn/alias 模板；预热对应 Maven artifacts。缓存 JAR 不自动把库加入项目 classpath；依赖仍由项目声明 |

这不是流行度排行榜，是依据 OMA 编码、API 验证、文件处理和测试工作负载提出的候选清单。Babashka、Leiningen 和 Rust 的 12 项锁定源码缓存已加入构建定义；其他新增通用工具及 JVM 库仍未安装/预热；Python 业务集状态见下文。Babashka 内置库不等于 JVM 项目 classpath 已有相同 JAR。

## 场景依赖集候选

| 场景 | Python | Rust | Clojure |
|---|---|---|---|
| 业务文件与对账 | numpy、pandas、openpyxl；按格式加入 pyarrow/Polars | csv、calamine、按需求加入 Polars/Arrow | data.csv、data.json；Excel 按需求加入 Docjure/POI |
| API/backend | FastAPI、uvicorn、SQLAlchemy、相应 DB 驱动 | axum、tower、sqlx 或目标 DB driver | Ring、Reitit、next.jdbc、相应 JDBC driver |
| ML/大规模计算 | PyTorch/TensorFlow/JAX 及科学计算依赖按任务明确选择 | 对应推理/计算栈按任务选择 | 对应 JVM 数据/计算栈按任务选择 |

用户已同意加入 Python 业务集：numpy/pandas/openpyxl 已加入 `oma-engineering-python` 和 `oma-engineering-multilang` 构建定义，使用默认 `/opt/venv`，通过标准 `python`、`python3`、`pip` 使用；安装脚本只在 docker build 时执行。完整版本与哈希保存在 `common/python-business.lock`，业务 smoke 检查订单汇总和 Excel round-trip。它不自动进入项目自己的 venv，也未加入其他单语言/浏览器镜像。除 Rust 基线已包含的 csv 外，Rust/Clojure 的其他业务库仍为候选，装配方式遵循各自包管理机制。

复合镜像默认组合小型通用依赖集，业务 profile 按任务选；不把三种语言全部 web/data/ML 生态并入。版本、传递依赖和制品 hash 需要生成并保存锁定记录，接着通过 image build 与 OMA smoke test 验证。Python 业务集已有完整哈希锁文件；Rust 通用集已有完整 Cargo.lock；其他候选依赖还没有完整锁文件。当前没有 VM 镜像大小测量和构建/Session 验收；不能把候选表或本地库测试当作部署完成。

## 一手依据

- [OpenSSH ssh 手册](https://man.openbsd.org/ssh)、[sftp 手册](https://man.openbsd.org/sftp)。
- [Python Packaging：隔离环境与依赖安装](https://packaging.python.org/en/latest/guides/installing-using-pip-and-virtual-environments/)。
- [Cargo install：只安装提供 executable 的包](https://doc.rust-lang.org/cargo/commands/cargo-install.html)、[Serde](https://serde.rs/)、[Tokio](https://tokio.rs/)。
- [Clojure deps.edn reference](https://clojure.org/reference/deps_edn)、[core.async](https://github.com/clojure/core.async)、[clj-kondo](https://github.com/clj-kondo/clj-kondo)。
- [pandas](https://pandas.pydata.org/docs/)、[pytest](https://docs.pytest.org/en/stable/)、[HTTPX](https://www.python-httpx.org/)、[Pydantic](https://docs.pydantic.dev/latest/)。
- OMA 本地 credential contract：`packages/api-types/src/types.ts` 的 cap_cli 注释与 worker create 路径。仅确认其 HTTP/HTTPS 注入职责，不据此推断 SSH broker 已实现。

用户提供的 Clojure 依赖列表逐项复核见 [Clojure 依赖复核](clojure-dependencies-review.zh-CN.md)。
