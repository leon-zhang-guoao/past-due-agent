# Clojure / Babashka 默认能力与依赖清单复核

日期：2026-10-13。依据用户提供的 29 项依赖，区分镜像运行时、通用 JVM 依赖候选和项目专项依赖。库选择是 OMA 场景建议，不是流行度排名。

## 当前实际改动

`oma-engineering-clojure` 与 `oma-engineering-multilang` 已加入 Babashka 构建步骤，固定官方发布 `1.13.226`，分别校验 Linux amd64/arm64 static archive 的 SHA-256。运行命令就是 `bb`，没有自定义执行包装。JVM tools.deps 工程使用 `clojure`；用户随后要求 Leiningen，现已通过多阶段 COPY 增加 2.13.0 的官方 launcher/JAR，project.clj 工程直接使用 `lein`。两者共用最终镜像 JDK 21。

新增 `common/install-babashka.sh` 只在 docker build 时运行；构建需要访问官方 GitHub release。`common/babashka-smoke.clj` 验证 JSON、CSV、core.async 和文件读写，构建及工程 smoke 都会调用。不创建新的 Environment、不启动后台服务、不需要把 GraalVM 编译工具链装入最终镜像。

此轮没有把下面整份 JVM 库清单写入用户全局 deps.edn，也没有预热其 Maven 缓存。库的版本/传递依赖与 JDK 兼容性仍需独立解析和 JVM 实测。

## 两种执行方式

```bash
bb /sandbox/script.clj
clojure -M /sandbox/script.clj
```

Babashka 适合文件、JSON/CSV、进程和短自动化脚本。它实现 Clojure 的一个子集，Java 类和第三方 JVM 库有兼容限制；不能假设所有 Maven JAR 或 JDBC/Jetty/加密库都可在 bb 中加载。core.async 的 go 行为也不完全等同于 JVM。它不替代完整 JVM Clojure。

Babashka 已内置 Cheshire、data.csv、data.json、core.async 等命名空间。这些是 bb 中的能力，不表示 JVM clojure 的 classpath 已包含相同依赖或相同版本。[Babashka 文档](https://book.babashka.org/)

## 用户清单逐项判断

“通用候选”表示推荐用于版本化 JVM deps.edn 基线/模板并预热缓存，尚未加入当前镜像 classpath。“专项”表示按项目或任务声明。表中用户版本是复核输入，不自动视为适合新镜像的推荐版本。

| 用户依赖（版本） | 用途 | 建议 |
|---|---|---|
| org.clojure/clojure 1.11.1 | JVM Clojure 运行时 | 必需；已有项目可锁定 1.11.1，通用镜像不因该列表自动降级。CLI 版本与语言版本分开管理 |
| org.clojure/core.async 1.3.618 | channel/异步协作 | 通用候选；bb 已内置相应 namespace，但并发语义需区分 |
| clojure.java-time 1.4.3 | Java 时间 API 包装 | 通用候选；适合日期、时区和业务时间处理 |
| methodical 1.0.111 | 增强 multimethod | 专项；项目采用对应分派模型时声明 |
| metosin/reitit 0.5.18 | 数据驱动路由 | Backend/Web profile；库安装不自动启动服务 |
| metosin/malli 0.11.0 | 数据 schema、校验和转换 | 通用候选；适合 API/文件/业务规则输入输出验证 |
| meander/epsilon 0.0.650 | 模式匹配与数据转换 | 数据转换专项；不是所有脚本必需 |
| clojurewerkz/propertied 1.3.0 | Java properties 读写 | properties/旧系统配置专项；不与全部配置库默认捆绑 |
| com.taoensso/timbre 6.3.1 | 结构化日志 | 通用候选；部署时仍需日志采集/输出约定 |
| com.mchange/c3p0 0.9.5.2 | JDBC 连接池 | 数据库项目专项；不为每个短脚本初始化连接池，所列版本不直接作为新基线 |
| io.github.camsaul/toucan2 1.0.547 | 数据库访问抽象 | 采用 Toucan2 的项目专项；不强加给所有 Clojure 项目 |
| com.sybase.driver.snxmade/jconn4 7.07_SP130 | 列表意图为 Sybase JDBC | Sybase 专项；该具体坐标来源未核实，需确认内部仓库/供应商来源、制品及分发许可，不直接默认下载 |
| mysql/mysql-connector-java 8.0.28 | MySQL JDBC | MySQL 专项；新项目检查 com.mysql/mysql-connector-j 坐标及目标 DB/JDK 兼容性，已有项目复现另按其依赖 |
| mount 0.1.18 | 应用状态/生命周期 | 采用 mount 的服务项目专项，不决定所有项目架构 |
| buddy/buddy-sign 3.5.351 | 消息签名、JWT/JWS 等 | 鉴权/签名专项；不是通用 sandbox 认证功能 |
| ring/ring-jetty-adapter 1.9.6 | Ring 对接 Jetty HTTP server | Backend/Web profile；需同时明确被测服务启动、端口和停止机制 |
| org.clojure/data.csv 1.0.0 | CSV 读写 | 通用候选；bb 已内置；新 JVM 基线重新选版本 |
| metosin/jsonista 0.3.8 | Jackson JSON 编解码 | JSON 专项/可替换选择；通用基线不要求与另外两套 JSON 库全部默认加载 |
| clj-http 3.12.3 | Apache HTTP client 的 Clojure 包装 | 通用 JVM 候选；bb 脚本优先使用它支持的 HTTP 客户端，不假设 clj-http 可无缝搬入 bb |
| cheshire 5.10.0 | JSON 编解码 | 通用 JSON 首选候选，与 bb 使用体验接近；bb 内置版本不等于这里所列版本 |
| camel-snake-kebab 0.4.3 | 字段命名格式转换 | 通用候选；适合 API/DB/表格字段转换 |
| techascent/tech.ml.dataset 7.032 | 数据集与表格处理 | Clojure 业务数据 profile；按实际 Clojure 数据任务加入，不默认并入所有工程任务 |
| org.clojure/data.json 2.4.0 | JSON 编解码 | 无 Jackson JSON 需求或已有项目使用时选；bb 已内置，JVM 基线与 Cheshire/Jsonista 选择需明确 |
| com.novemberain/langohr 5.1.0 | RabbitMQ/AMQP 客户端 | MQ 集成专项；需要 broker 地址、权限和验证场景 |
| com.taoensso/nippy 3.3.0 | 二进制序列化 | 存储/消息兼容专项；不能把它当通用 ZIP 解压工具；所列旧版本需按安全与数据兼容要求复核 |
| cprop 0.1.21 | 配置合并与环境/属性读取 | 配置专项/可选基线；不为无配置需求脚本默认引入 |
| com.exceptionfactory.jagged/jagged-framework 1.0.0 | Java age 加密框架 | 加密文件交换专项，不是杀毒/安全解压能力 |
| com.exceptionfactory.jagged/jagged-x25519 1.0.0 | age X25519 功能 | 与具体 age 加密需求配套，选择与框架兼容的版本 |
| org.bouncycastle/bcprov-jdk15on 1.70 | 加密 provider | 加密专项/传递依赖；新 JDK 21 组合核对当前支持的 bcprov-jdk18on 系列和上游依赖，不简单叠加两套 provider |

## 推荐范围

首轮通用 JVM 候选为 core.async、clojure.java-time、Malli、Timbre、data.csv、clj-http、Cheshire、camel-snake-kebab；Clojure runtime 本身必需。需要 Clojure 表格分析时再加 tech.ml.dataset。Web、数据库、MQ、配置和加密使用各项目明确声明的 profile。

用户给的是 Leiningen 风格依赖向量。若实际工程使用 project.clj，tools.deps CLI 不会自动读取它，现已提供 Leiningen 2.13.0；如使用 deps.edn，坐标需写成 group/artifact 与 :mvn/version，例如 cheshire/cheshire、clj-http/clj-http、clojure.java-time/clojure.java-time。不能把向量列表原样写入 deps.edn。

为避免默认库影响现有仓库依赖，不把完整列表写进全局用户 deps.edn。可以预热版本化依赖集，再由项目 deps.edn 选择实际 classpath；若以后提供全局 alias，应使用标准 clojure -M:<alias> 并明确依赖覆盖规则，不新增自定义运行命令。

旧项目的回归复现可以保留原依赖，新基线则逐项解析、检查兼容性并锁定；不把“新版本”直接替换进已有项目。三个 JSON 实现已有项目可以共存，是否去重由其 API/性能/兼容需求决定；通用候选精选一套即可。

## 后续追加的 5 项

| 库 | 职责 | 推荐范围 |
|---|---|---|
| com.github.seancorfield/next.jdbc | JDBC/SQL 访问、参数与结果映射，保持低层抽象 | 企业数据库依赖集优先；generic image 可预热，项目仍声明依赖/驱动 |
| com.zaxxer/HikariCP | JDBC DataSource/连接池 | 与 next.jdbc 配套的数据库 profile；适合服务和重复访问，不默认给每个一次性脚本创建池 |
| metosin/jsonista | Jackson JSON 编解码与 mapper 配置 | JVM backend/Reitit profile；Cheshire/Babashka 方案之外的选择，不必为通用脚本全部加载 |
| meander/epsilon | 模式匹配与复杂数据转换 | 订单、数据集成等映射 profile；与 Malli 的 schema 校验职责不同 |
| com.wsscode/pathom3 | 属性依赖图、resolver 注册、查询规划与执行 | OMA/Open Atlas EQL 开发集成 profile 优先；不是所有通用 Clojure 项目必需 |

这些新增 JVM 库当前仍是依赖选型建议，没有自动加入现有项目 classpath，也未预缓存。这里“profile”是可选择的依赖集，不要求新增独立 Environment。

Pathom 3 可以接受 EQL 查询，利用注册 resolver 的 input/output 声明规划并执行获取数据的路径。resolver 可以调用 HTTP、业务 API 或 next.jdbc；HikariCP 在 JDBC 数据源层管理连接。EQL 是查询表达，Pathom 是一种处理实现；仅安装 Pathom 并不会得到订单、客户、付款、退款的业务模型、数据库映射或权限控制。

若你们的 EQL 服务采用 Pathom，它可成为服务内部规划/执行层；没有检查外部 EQL 服务源码，不能断言当前 Open Atlas 已使用它。OMA 作为查询消费者若通过 API/MCP 调外部 EQL 服务，sandbox 本身并不因此需要运行本地 Pathom server；开发、调试或测试 resolver 的任务则需要。

Leiningen 复制路径已依据官方 Dockerfile 和官方 lein-pkg 启动脚本核对；当前桌面没有可用 JVM，未实际执行 lein，也未完成 VM image build。Dockerfile 中的非 root lein version 检查会在真实 build 时验证 launcher/JDK/JAR 基础兼容；项目依赖解析、测试和打包还需真实 project.clj 验收。

## 一手来源

- [Babashka 官方仓库](https://github.com/babashka/babashka)、[发布版本](https://github.com/babashka/babashka/releases/tag/v1.13.226)、[内置库与 JVM 差异](https://book.babashka.org/)。
- [Clojure deps.edn reference](https://clojure.org/reference/deps_edn)、[core.async](https://github.com/clojure/core.async)、[java-time](https://github.com/dm3/clojure.java-time)。
- [Malli](https://github.com/metosin/malli)、[Timbre](https://github.com/taoensso/timbre)、[data.csv](https://github.com/clojure/data.csv)、[clj-http](https://github.com/dakrone/clj-http)、[Cheshire](https://github.com/dakrone/cheshire)、[Jsonista](https://github.com/metosin/jsonista)、[data.json](https://github.com/clojure/data.json)、[camel-snake-kebab](https://github.com/clj-commons/camel-snake-kebab)。
- [Methodical](https://github.com/camsaul/methodical)、[Meander](https://github.com/noprompt/meander)、[Propertied 的发布 API 文档](https://cljdoc.org/d/clojurewerkz/propertied/1.3.0/api/clojurewerkz.propertied.properties)、[Reitit](https://github.com/metosin/reitit)、[Ring](https://github.com/ring-clojure/ring)、[Mount](https://github.com/tolitius/mount)、[cprop](https://github.com/tolitius/cprop)。
- [c3p0](https://github.com/swaldman/c3p0)、[Toucan2](https://github.com/camsaul/toucan2)、[MySQL 官方 Maven 坐标](https://dev.mysql.com/doc/connector-j/en/connector-j-installing-maven.html)。具体 Sybase 制品坐标尚未核实。
- [tech.ml.dataset](https://github.com/techascent/tech.ml.dataset)、[Langohr 官方说明](https://github.com/clojurewerkz/langohr.docs/blob/master/articles/getting_started.md)、[Nippy](https://github.com/taoensso/nippy)。
- [Buddy Sign](https://github.com/funcool/buddy-sign)、[Jagged](https://github.com/exceptionfactory/jagged)、[Bouncy Castle 当前发行系列](https://www.bouncycastle.org/download/bouncy-castle-java/)。

- [Leiningen 官网](https://leiningen.org/)、[官方 Clojure Leiningen image 构建定义](https://github.com/Quantisan/docker-clojure/blob/6237e09d13930012af7116206fcd2113d45e2124/target/debian-bookworm-slim-21/lein/Dockerfile)、[Leiningen 2.13.0 packaged launcher](https://codeberg.org/leiningen/leiningen/src/tag/2.13.0/bin/lein-pkg)。
- [next.jdbc 官方 Getting Started](https://cljdoc.org/d/com.github.seancorfield/next.jdbc/CURRENT/doc/getting-started)、[HikariCP](https://github.com/brettwooldridge/HikariCP)、[Pathom 3 resolvers](https://pathom3.wsscode.com/docs/resolvers/)、[Pathom 3](https://github.com/wilkerlucio/pathom3)。
