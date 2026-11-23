# OMA OpenSandbox 镜像

当前提供五个工程镜像（Node、Python、Rust、Clojure、四语言复合型）及浏览器版 `oma-verification`。OpenSandbox Server、execd、OMA sandbox-worker 与 SDK 继续使用现有接入。这些文件尚未在用户 VM 构建或通过 OMA Session 验收。

## 当前范围

| 镜像 | 实际安装内容 | 适用场景 |
|---|---|---|
| `oma-engineering-node` | Node 22/npm、Git、curl/jq/ripgrep/fd、Shell 工具；Python/make/C/C++ 用于 Node 原生依赖构建；基础归档工具 | Node/JS/TS 编码、review、bug fix、构建、单测、开发集成测试；也可执行无浏览器的 REST/API、NiFi Flow 和文件验证脚本 |
| `oma-engineering-python` | Python 3.12、pip/venv、numpy/pandas/openpyxl 默认 venv、C/C++ 构建工具、libffi/OpenSSL 开发库、通用工程/文件工具 | Python 编码、服务/API、测试、数据/文件处理；不预装科学计算/Notebook 全栈 |
| `oma-engineering-rust` | Rust 1.99.0、Cargo/rustup、rustfmt/clippy、C/C++ linker、OpenSSL/pkg-config、12 项通用 crates 源码缓存、通用工程/文件工具 | Rust 编码、build/test/fmt/clippy、CLI/backend、含 native crate 的项目 |
| `oma-engineering-clojure` | Temurin JDK 21、固定版本 tools.deps Clojure CLI、Babashka（bb）、Leiningen（lein）、rlwrap、通用工程/文件工具 | deps.edn 与 project.clj 项目、REPL、Clojure 服务与测试 |
| `oma-engineering-multilang` | Node 22/npm + Python 3.12/pip/venv（含默认业务依赖）+ Rust 1.99.0/Cargo/rustfmt/clippy（含同一 crates 缓存）+ JDK 21/Clojure CLI/Babashka/Leiningen；共用工程/归档工具 | 跨语言 monorepo、Node+Python/Rust 扩展、JVM 与其他服务协作、跨语言测试 |
| `oma-verification` | 继承现有 OpenSandbox Playwright 镜像，新增固定版本 `@playwright/test`、Agent `@playwright/cli`、各自匹配的 Chromium 与系统依赖，以及文件/归档工具 | Web UI E2E、回归、用户验收、QC；移动 Web/PWA 设备仿真；同一测试套件的 API 前置/后置断言 |

Verification 是验证目的，Playwright 是其中一种执行能力。API-only 或文件验证可复用 Node 镜像；`oma-verification` 在这里专指浏览器镜像，并不覆盖所有验证任务。原生 Android/iOS UI 需要设备/模拟器和相应测试框架，当前镜像均未提供。

TypeScript、项目测试框架、pnpm/yarn 等包管理器版本由项目 manifest/lockfile 决定；当前工程镜像没有全局安装 TypeScript 或预缓存所有包管理器。依赖下载需要相应网络权限；不能将“有 Node”视为“已安装所有项目依赖”。

用户 Verification 与 QC 可共用镜像，由 OMA Agent/Environment 配置区分访问权限、测试数据和证据要求。QC/发布门禁需要版本化断言、退出码、失败报告和 trace。Supervisor/coding/deployment/tester 属于 Agent 与工作流分工；完整闭环还需要仓库交接、部署目标、取消/重试和回滚机制，安装镜像不自动提供这些能力。

## 默认文件能力和安全能力边界

所有工程与浏览器镜像现加入 `openssh-client` 和 `rsync`，提供 SSH/SFTP/SCP 客户端。客户端安装、TCP 网络放行、认证与远端授权是不同层；尚未实现 SSH 凭证代理。三种语言通用库的默认候选、场景依赖集与预缓存方式见 [依赖与 SSH/SFTP 能力清单](dependency-profiles.zh-CN.md)。其中 Python 业务依赖已加入 Python 与复合型 Dockerfile；12 项 Rust 通用 crates 已加入 Rust 与复合型构建定义，其他候选库仍未加入。

`oma-verification` 另在构建阶段安装 `sshpass`，支持当前内网测试 SFTP 的密码认证；运行用户仍为非 root 的 `playwright`。构建 smoke 检查 `sshpass -V` 和 SFTP 客户端存在，真实连接、凭据和远端权限需要单独验收。使用该镜像的 skill 应复用镜像 Playwright/Chromium，不在任务执行时运行 APT 或安装另一套浏览器。`auto-part-email-erp-test` 的 PostgreSQL 配置与固定版本 `psycopg` 初始化仍是前置要求，以支持跨域 PartList UI 不可用时的只读业务验证；该业务驱动由 skill 初始化到用户缓存，不是镜像默认库。

镜像新增工具需要重新构建、更新 worker 的镜像引用及 `OMA_IMAGE_CAPABILITIES_JSON` 后重启。已有 Environment 改变镜像或清单会改变 fingerprint，按 [能力上报说明](capability-reporting.zh-CN.md) 处理 runtime binding。更新托管 skill 后还需发布采用该具体 skill 版本的 Agent，并创建新 Session；已有 Session 的快照不会自动改变。

所有工程与浏览器镜像都安装 `file`、`tar`、`gzip`、`bzip2`、`xz-utils`、`zip`、`unzip`，并提供 SHA-256 等 coreutils 命令。基础解压适用于可信输入；当前没有专门的归档扫描镜像。

**当前尚未实现**共享受限解压 helper、ClamAV 集成、病毒库更新、文件放行检查或批量安全报告。不能把工具存在或 `unzip` 成功当作安全检查通过。

接收不可信压缩文件的流程应调用共用 helper/受控检查入口：拒绝路径穿越、绝对路径、链接和特殊文件；限制文件数、单文件/总展开量、压缩比、嵌套深度、时间和磁盘占用；隔离临时目录并记录逐文件结果。上传和 sandbox 内下载的文件均需按来源进入相应检查，单纯上传入口扫描不能覆盖后续下载。helper 可以随多个镜像分发；仅提供可绕过的 shell 命令不会构成平台强制边界。

是否默认调用恶意软件扫描应按输入来源和风险策略决定。若需要所有环境统一扫描，优先接入共用扫描服务/统一签名来源，而非每个短生命周期 sandbox 运行 `freshclam`。引擎与病毒库也可以分开维护；仅安装 ClamAV 引擎不等于需要在每个镜像内运行更新服务。签名缺失/过期、加密包、未支持格式、跳过文件和超限应报告未完成检查，不能标记为 clean。[ClamAV 扫描说明](https://docs.clamav.net/manual/Usage/Scanning.html)

## Playwright 调用方式

默认确定性测试使用 Playwright Test。临时脚本可以使用 image 中的 `playwright test`，其 PATH 指向 `/opt/oma-verification/node_modules/.bin`，根目录 `/node_modules` 的只读包链接让临时测试源码解析对应依赖。项目自有 `node_modules` 会优先解析：仓库中的 `@playwright/test` 版本必须与镜像版本匹配，建议使用项目自己的 `npm ci` 和 `npx playwright test`。根目录链接只是临时脚本便利，不替代项目 lockfile。

Agent 探索式浏览器操作现加入 `@playwright/cli@0.1.22`，标准命令为 `playwright-cli`，无需启动 MCP 服务，可通过 OMA bash 工具调用。它隔离安装在 `/opt/oma-playwright-cli`，完整 npm 锁文件保存在 `common/playwright-cli/package-lock.json`，构建使用 `npm ci`。只将 `playwright-cli` 链接到 PATH，不覆盖现有 `playwright test` 命令。上游 Python Playwright 和 MCP 包仍存在，但不表示 MCP 服务已启动或已接入 OMA。

浏览器镜像从 `node:22-bookworm-slim` 复制 Node 22 可执行文件（复用现有 npm），满足 CLI 传递依赖 Node >=20 的要求；不能仅依赖上游 Debian 的 Node 版本。CLI 0.1.22 的上游依赖固定为 `playwright`/`playwright-core` 的 `1.64.0-alpha-1790635538000`，并非稳定 Test runner 1.59.1。因此构建单独安装 CLI 匹配的 Chromium，不强制复用旧浏览器或覆盖依赖。CLI 使用完整 Chromium 的 headless 模式，安装加 `--no-shell`，省去另一份 headless-shell。用户 home 的 `~/.playwright/cli.config.json` 默认选择该浏览器可执行文件并使用 headless；项目自己的配置可覆盖。CLI 更新提示关闭，避免启动时额外请求 npm registry。此方案增加浏览器版本与体积，后续精简需一起验证 CLI/Test 的依赖及浏览器兼容性。[官方 CLI](https://github.com/microsoft/playwright-cli)

```bash
playwright-cli --help
playwright-cli -s=order-check open https://your-test-app.example
playwright-cli -s=order-check snapshot
playwright-cli -s=order-check screenshot --filename=order-check.png
playwright-cli -s=order-check close
playwright test
```

不同并行任务使用独立 session 名；浏览器 cookies、页面状态与证据文件按任务管理。镜像不自动安装项目 skills，Agent 可读取 `playwright-cli --help`；如需托管 skill，使用 OMA 的 skill 版本机制。构建以非 root 用户执行 `oma-verification-cli-smoke`，验证 about:blank 上的 DOM 设置、点击、快照与截图，并关闭自己的 session；不需要业务地址或凭证。开发机 macOS 上的锁文件干净安装、CLI help/version 及真实浏览器 smoke 已通过；VM 镜像构建及 OMA Session 验收仍未执行。

这个 Playwright 派生镜像是兼容现有环境的过渡方案，**没有完成体积精简**：继承的 Python/MCP 与旧浏览器层可能仍然占空间。后续可从精简 Node/Debian base 构建仅含一套 runner、Chromium 和所需系统依赖的浏览器镜像，再与当前方案做兼容性和大小对比。[上游 Dockerfile](https://github.com/opensandbox-group/OpenSandbox/blob/main/examples/playwright/Dockerfile) · [Playwright 自定义镜像要求](https://playwright.dev/docs/docker)

## Codex CLI 与现有大镜像

[OpenSandbox Codex CLI 示例](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/examples/codex-cli.md) 使用 Code Interpreter 是因为已预装 Node，再运行时安装 Codex CLI。只有 OMA 选择在 sandbox 内运行 `codex exec`，才需要增加固定版本 CLI；可作为工程镜像的可选变体，不要求新增独立 Environment。现有 Dockerfile 未安装 Codex CLI。CLI 会话、事件、取消、权限与凭证代理兼容性还需集成验证；不应把示例中传入 `OPENAI_API_KEY` 的做法直接当作 OMA Vault 已完成对接。

AIO 和多语言 Code Interpreter 保留按需使用。AIO 服务启动与 readiness 是独立集成要求；用户当前能够正常使用 AIO 是已知事实，不能仅凭这里读到的 SDK 创建代码推断现有环境故障。Codex 自身的沙箱策略与 OpenSandbox 外层运行时也应分别验证；上游示例不建议在默认 runc 下使用 `--yolo`。

## Environment 能力上报

六个自定义镜像各有 `capabilities/*.json` 声明清单，匹配的 `workers/*/worker.env.example` 通过 `OMA_IMAGE_CAPABILITIES_JSON` 交给 sandbox-worker。报告随 worker 轮询自动关联到对应 Environment，Console 详情页显示完整分类，新建 Session 的 Environment 选择器显示运行时与浏览器摘要。SSH/SFTP 显示为客户端能力，网络放行与认证另行配置。实际用法、升级 fingerprint 和验证边界见 [能力上报说明](capability-reporting.zh-CN.md)。清单只有随新 worker 上线后才会出现在 OMA，不会因添加仓库文件自动更新现有 VM。

## 构建与验收

新增 [服务器构建脚本](build-engineering-images.py) 与五份 `workers/oma-engineering-*/worker.env.example`。脚本顺序构建工程镜像、运行 Docker smoke，并记录实际 image ID/size 和匹配候选 tag 的配置示例；不自动启动 worker。用户本轮选择跳过 SSH/VM 访问，因此这里只做了本地 dry-run/配置验证，没有真实服务器构建结果。详细操作与变量含义见 [服务器构建说明](server-build.zh-CN.md)。Rust 通用 crates 的锁定模板和缓存方式见 [Rust 依赖说明](rust-dependencies-review.zh-CN.md)。

在 VM 的仓库根目录构建单个镜像，或一次构建五个工程镜像：

```bash
(
  set -e
  for profile in node python rust clojure multilang; do
    docker build -f "deploy/opensandbox-images/oma-engineering-${profile}.Dockerfile" -t "oma-engineering-${profile}:0.1" .
  done
  docker build -f deploy/opensandbox-images/oma-verification.Dockerfile -t oma-verification:0.1 .
)
```

工程镜像共用 `common/install-engineering-tools.sh`，因此必须以仓库根目录作为 build context。复合型用 multi-stage COPY 合并各官方 runtime 的文件；没有叠加四个完整 OS，也没有 browser/Jupyter/IDE。它仍含 Rust 工具链和 JDK，必然有相应体积与更新成本，不能事先保证具体 GB。默认单语言，实际跨语言任务才选择复合型。

### 工具链、缓存与可复现构建

- Rust 默认源镜像为 `rust:1.99.0-slim-bookworm`，最终单语言镜像是 `debian:bookworm-slim`；构建阶段加入 rustfmt/clippy。Cargo cache 位于 `/home/oma/.cargo`，rustup 工具链目录归运行用户所有。项目 `rust-toolchain.toml` 要求其他版本/targets 时需明确网络与空间策略，不能假设已缓存。
- Python 以 `python:3.12-slim-bookworm` 为基础，推荐项目建立 `.venv`。numpy/pandas/openpyxl 默认安装在 `/opt/venv`，由标准 python/python3/pip 使用；pytest、uv、Poetry、其他科学计算库和数据库驱动按项目锁定并安装。
- Clojure 默认基础为 `clojure:temurin-21-tools-deps-1.12.6.1673-bookworm-slim`。这里固定的是 CLI 版本，项目 Clojure/库版本仍由 `deps.edn` 决定。`clojure -Sdescribe` 不需要解析项目依赖；首次执行代码通常需要 Maven 访问，或者事先准备 `.m2` cache/内部镜像源。Babashka 1.13.226 已加入 Clojure/复合镜像，直接执行 `bb`；Leiningen 2.13.0 已加入，project.clj 项目使用标准 `lein` 命令。
- 复合型从同为 Debian Bookworm 的 Node/Python/Rust source images 复制 runtime，保留 Clojure/JDK base；补齐 Python 标准库的共享库并执行 `ldconfig`。可用 `BASE_IMAGE`、`NODE_IMAGE`、`PYTHON_IMAGE`、`RUST_IMAGE`、`LEIN_IMAGE` build args 分别固定 digest。这些参数应保持同一发行版和 target architecture，不能任意混入 Alpine/其他发行版。
- 五个工程镜像使用同一安装脚本提供通用能力；未引入归档扫描镜像，受限解压/杀毒的实现边界与前文一致。

### Rust 通用依赖

Rust 和复合型镜像共用 `common/rust-baseline/`，包含 `Cargo.toml`、完整 `Cargo.lock` 和验收源码。12 项库为 serde、serde_json、tokio、reqwest、anyhow、thiserror、tracing、tracing-subscriber、clap、csv、tempfile、regex。镜像构建以 `oma` 用户执行 `cargo fetch --locked`，然后离线编译并测试；缓存放在 `/home/oma/.cargo`，模板放在 `/opt/oma-rust-baseline`。编译产物在同一构建层删除，镜像只保留源码缓存。

Agent 继续使用标准 `cargo build`、`cargo test`。新任务可复制模板起步：

```bash
cp -R /opt/oma-rust-baseline /sandbox/my-rust-project
cd /sandbox/my-rust-project
cargo test --locked --offline
```

现有项目仍使用自己的 Cargo.toml/Cargo.lock。模板的 reqwest 开启 rustls TLS 与 JSON，Tokio 开启 macros/rt-multi-thread/time；未打开全部可选 features。缓存覆盖锁定依赖，不保证其他版本、features、targets 或外部 build-script 资源均已缓存。更新 manifest 后需重新解析锁文件并验证。详见 [Rust 依赖说明](rust-dependencies-review.zh-CN.md)。

### Clojure、Babashka 与 Leiningen

Clojure 和复合镜像新增官方 Babashka `1.13.226`，构建脚本按 Linux amd64/arm64 固定 archive 哈希并安装为 `/usr/local/bin/bb`。直接用标准命令：

```bash
bb /sandbox/script.clj
clojure -M /sandbox/script.clj
lein test  # 在含 project.clj 的项目目录执行
```

`bb` 适合快速自动化，已有 JSON/CSV/core.async 等内置命名空间；不等于 JVM 已安装这些 JAR，也不保证任意 JVM 库兼容 bb。完整项目仍使用 JVM Clojure。新增的 Babashka smoke 验证 JSON、CSV、异步通道和文件操作，在 build 和工程 smoke 时执行。

两个镜像从固定 `clojure:temurin-21-lein-2.13.0-bookworm-slim` source stage 仅复制官方 lein launcher 与 standalone JAR，复用最终镜像的 JDK 21，不复制另一套 JRE/OS 或 root Maven cache。`LEIN_IMAGE` 可固定为同版本 digest；若升级工具版本，需同时调整 JAR 路径。构建和工程 smoke 以非 root 用户执行 `lein version`，`.lein` 目录可写。项目库/plugins 首次解析仍需要 Maven/Clojars 或内部仓库，不承诺离线运行全部项目。

用户提供的 29 项依赖逐项选择见 [Clojure 依赖复核](clojure-dependencies-review.zh-CN.md)。JVM 通用库/专项 profile 当前仍为候选，未全局加载或预热；Babashka/Leiningen 已加入构建定义，但镜像尚待 VM build/Session 验收。

### Python 业务依赖

Python 和四语言复合镜像均预装 NumPy `2.5.4`、pandas `3.0.6`、openpyxl `3.1.5` 及其传递依赖，位于默认 `/opt/venv`。镜像 PATH 已配置，直接使用标准命令，不需要 activate 或额外包装命令：

```bash
python /sandbox/reconcile_orders.py
python3 -c 'import numpy, pandas, openpyxl; print(pandas.__version__)'
```

`python`、`python3`、`pip` 和 `python -m pip` 默认指向同一预装环境。该 venv 属于非 root 运行用户 `oma`，允许 Agent 在自己 sandbox 内安装其他依赖。它在镜像构建时创建，不在每个任务到来时重建。项目另建 `.venv` 时仍保持隔离，默认不会继承这组库；正式项目应在自己的 manifest/lockfile 中声明依赖。其他三个单语言镜像和浏览器镜像未加入此依赖集。

`common/python-business.in` 只用于升级解析；实际构建安装 `common/python-business.lock`，包含完整版本与 artifact hashes。安装时要求哈希和预构建 wheel，随后检查依赖一致性和 Excel round-trip；无匹配 wheel 时构建失败，不临时编译科学计算栈。锁文件按 Python 3.12/Linux amd64 解析，并确认 Linux arm64 的依赖版本与哈希集合一致；其他 Python 版本/平台需重新验证。

```bash
uv pip compile deploy/opensandbox-images/common/python-business.in --python-version 3.12 --python-platform x86_64-manylinux_2_28 --only-binary :all: --generate-hashes --output-file deploy/opensandbox-images/common/python-business.lock
```

更新时重新解析、审阅锁文件并重跑业务 smoke。业务 smoke 验证 NumPy 计算、pandas 订单金额、Excel 写入/读取与 openpyxl 单元格结果；它同时在镜像构建及 Python/multilang 的 `oma-engineering-smoke` 中执行。开发机独立 Python 3.12 环境中的验证不代替 VM image build 或 OpenSandbox Session 验收。

### 工程镜像 smoke test

每个工程镜像包含 `/usr/local/bin/oma-engineering-smoke`，用来检查非 root、目录写权限、ZIP round-trip，以及真实语言执行。Rust 将预置模板复制到临时目录，用 `cargo test --locked --offline` 验证 12 项库；Python 创建项目 venv、导入标准库并执行业务 Excel round-trip；Clojure 执行断言（首次需要 Maven 网络或预热 cache）。

```bash
docker run --rm oma-engineering-python:0.1 oma-engineering-smoke python
docker run --rm oma-engineering-rust:0.1 oma-engineering-smoke rust
docker run --rm oma-engineering-clojure:0.1 oma-engineering-smoke clojure
docker run --rm oma-engineering-multilang:0.1 oma-engineering-smoke multilang
```

Docker smoke 通过后，还应在对应 OMA Session 中通过 bash 工具执行 `oma-engineering-smoke <profile>`，验证真实 OpenSandbox 注入/命令/文件路径。只有这一步通过才切换业务任务；镜像内 smoke 不代替项目测试套件。

所有镜像预创建由非 root 用户拥有的 `/sandbox`，与 worker 的 `OPENSANDBOX_WORKDIR` 默认值对齐；所有工程镜像另保留可写 `/workspace`。若配置其他 workdir 或挂载 volume，仍需验证实际 UID、目录权限与 SDK 文件写入。

默认 base tags 是开发便利配置，不能作为生产可复现依据。发布前使用 `--build-arg BASE_IMAGE=<完整镜像引用@sha256:...>` 固定父镜像，保存包版本/lockfile、SBOM 与最终镜像 digest。Playwright runner 暂固定为 `1.59.1`，需按目标项目兼容性验证；这不是依据 VM 已安装浏览器推导出的版本。

验收必须通过实际 OpenSandbox SDK 和 OMA Session，至少覆盖目录/文件写入、Node 原生依赖构建、测试成功与故意失败、Chromium 启动、报告/trace 导出以及中断。确认报告在 sandbox 清理前提升到平台存储。现有 worker 未显式传资源/网络策略或 AIO entrypoint；运行时共享内存、CPU/内存、隔离和网络限制不能仅靠 Dockerfile 或逻辑 Environment 名称保证。

用户提供的 `opensandbox --version 0.1.1` 是 CLI 版本，不能直接作为 Server/SDK 版本证据。当前没有这次 VM 构建、镜像大小或运行验收结果。

## 上游工具链来源

- [Docker Official Rust](https://hub.docker.com/_/rust) 与 [官方构建定义](https://github.com/rust-lang/docker-rust/blob/079baa4c2b11008b41b8d13329e7548a6e3dc59a/stable/bookworm/slim/Dockerfile)。
- [Docker Official Python](https://hub.docker.com/_/python)。
- [Docker Official Clojure](https://hub.docker.com/_/clojure) 与 [官方 image tag 定义](https://github.com/docker-library/official-images/blob/master/library/clojure)。
