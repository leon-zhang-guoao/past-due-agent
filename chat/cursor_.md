# 日报实时数据对比
_Exported on 12/9/2026 at 09:18:07 GMT+8 from Grok Build (3.32.25)_

---

**User**

现在又个新需求 
现在的日报每次运行是 跑 昨天和前天的 
用户需要 日报运行时是用当前实时的数据 和昨天的数据比 
请分析

---

**Grok Build**

先按需求做分析：我会加载相关 skill，并查看日报当前的日期范围与对比逻辑。

Using brainstorming skill 做需求分析。先把日报的日期选择与对比语义摸清。

Using brainstorming 做需求分析。上下文已摸清，先给结论与影响面，再确认一个关键歧义。

## 现状（不是字面“昨天 vs 前天”）

按现有契约，**DAILY 日报**走的是 **已完成快照 PAIR**，不是日历算术：

| 侧 | 实际含义 |
|---|---|
| 本期 T | 最新**合格已完成**工作日快照（`snapshot_date < 今天 LA 日期`） |
| 上期 P | T 之前最近一个合格工作日快照（`PREVIOUS_AVAILABLE`） |

所以用户感觉像“昨天 vs 前天”，本质是 **两个 completed snapshot 对比**。例如周一通常是 上周五 → 上周四。

交互问“目前/今日”已经走 **CURRENT 实时明细**；**日报预设故意不走这条路径**。`report-query` / `report-v2` 也只接受 **completed pair**。

## 新需求在说什么

要把日报改成：

**实时 CURRENT（运行当下可读明细） vs 昨天（或最近可用快照）**

## 关键缺口（为什么不能“改个日期”就完事）

1. **图能力缺口**：`PAIR` 的两端都必须是合格 completed 日期；CURRENT 不是 snapshot。现有日报接口**不能**直接做 `CURRENT ↔ SNAPSHOT` 配对与贡献排名。
2. **口径可能不一致**：文档已写明，CURRENT Open 是当前明细行数，**不保证**与历史 snapshot ETL 完全同义；混比会有系统性偏差风险。
3. **预警语义会变**：相对变化 ≥10% 等触发目前基于 completed pair；换成实时后，同一天多次跑日报数字会漂，触发也会漂。
4. **现有“今日概况”与“日报”是两条轨**：3.7 已把实时概况从日报拆开；这次是要把**日报本身**改成实时对比，属于模式默认语义变更，不是小补丁。

## 影响面（若要做）

- Skill/Prompt：`DAILY` 默认时间基、报告规划、格式文案（上期/本期 → 实时/昨日）
- Atlas：很可能需要新能力（或明确允许 agent 侧拼 CURRENT + SNAPSHOT 再算 delta）
- 预警、TEST、HTML 报告、完成度核对都会跟着动

---

先确认一个最关键的口径（选一项即可）：

**日报里的“昨天”具体指什么？**

**A.** 业务时区（America/Los_Angeles）下，严格日历昨天的快照（哪怕是周末）  
**B.** 最近一个合格已完成**工作日**快照（与现有 WEEKDAYS / PREVIOUS_AVAILABLE 一致）  
**C.** 固定用“最新 completed T”当对比基线（不一定是昨天，和今天现行日报的 T 相同），只是把本期从“T”换成“实时 CURRENT”

---

**User**

B  同样要符合 当前如果是周一 昨天就是 上周五

---

**Grok Build**

Understood：**对比基线按 WEEKDAYS**——周一对比上周五，与现有 `PREVIOUS_AVAILABLE` 一致。

下一个关键点：**预警门槛是否一起改？**

现在 DAILY 是：完成快照对上，相对逾期率上升 ≥10%（或零基线上升）才下钻 Vendor。

改成 **CURRENT ↔ 上一个工作日快照** 后，你希望：

**A.** 预警也按新口径算（实时相对上一个工作日 ≥10% 就触发）  
**B.** 报告永远按新口径出完整日报；预警仍用旧的「两个 completed snapshot」  
**C.** 先不做自动预警，日报只做「实时 vs 上一个工作日」对比展示（TEST 仍可强制下钻）

---

**User**

A

---

**Grok Build**

预警也跟新口径：**实时 CURRENT 相对上一个工作日** 达到阈值就触发。

下一个关键点：**两边口径是否允许不完全同构？**

文档已标明：CURRENT 的 Open 是当前明细可读行数；历史 snapshot 的 Open 来自 ETL 快照，**两者不一定完全同义**。用它们算逾期率相对变化 / 贡献排名时，可能有系统性偏差。

你希望：

**A.** 可接受：先用现有 CURRENT + 上一个工作日 SNAPSHOT 直接对比，报告里标明「实时 vs 快照」及采集时间  
**B.** 必须同构：先改 Atlas/数据侧，让 CURRENT 与 snapshot 用同一套度量定义，再切日报默认  
**C.** 不确定：先出一版对比抽检（同 Country 抽几天对一下差异），再决定 A 或 B

---

**User**

B  这是 snapshout 的 插入sql INSERT INTO past_due.vendor_past_due_daily
(snapshot_date, country_code, vendor_code, vendor_name, eta_code, source, past_due_count, total_open_count)
SELECT
    today()                    AS snapshot_date,
    country_code,
    from_acct_no               AS vendor_code,
    vendor_name,
    eta_code,
    source,
    countIf(is_pastdue = 1)    AS past_due_count,
    count()                    AS total_open_count
FROM past_due.past_due_detail_view
WHERE from_acct_no IS NOT NULL
GROUP BY country_code, from_acct_no, vendor_name, eta_code, source;
是不是只需要运行跑 atlas 触发这个查询 就和 snapshout 口径一致了 

---

**Grok Build**

你的判断方向对，但有几处关键差别。我先对照现有 CURRENT / snapshot 查询是否真的同一套聚合。

**不完全是。** 同构靠的是「同一套聚合定义」，不是「每次日报去跑那条 INSERT」。

## 结论

| 做法 | 是否正确 |
|---|---|
| 日报时对 `past_due_detail_view` 跑与 INSERT **相同的 SELECT**（只读），当作本期 T | 对，这才和 snapshot 口径同构 |
| 日报时真的再 `INSERT INTO vendor_past_due_daily` | 不对，会污染日表，还可能破坏「`snapshot_date < 今天 LA` 才算完成」 |
| 上期 P 继续读 `vendor_past_due_daily` 里上一个工作日 | 对 |

也就是说：**实时侧 = snapshot 写入 SQL 的只读版；历史侧 = 已落库的上一个工作日。** 两边同构。

## 和现有 CURRENT 的差别（所以不能“随便触发现有 Atlas 实时接口”）

你的 snapshot：

```sql
WHERE from_acct_no IS NOT NULL
-- PD = countIf(is_pastdue=1), Open = count()
-- grain: country × vendor × eta_code × source
```

现有 live-overview 等 CURRENT 路径会：

- 把 `NULL/0` vendor 算进 Country 总量（unattributed）
- 不一定按同一 grain / 同一过滤做贡献排名与 ETA 两期对比

所以：**现成「目前概况」接口 ≠ 这条 snapshot SQL**。要同构，得让日报用的 CURRENT 侧 SQL **对齐这条 INSERT 的 SELECT**（或在此基础上做 Country/Vendor 汇总），不能假设“跑一下现有 Atlas 实时查询就自然一致”。

## 另外两点要注意

1. **`today()`**：业务日历是 `America/Los_Angeles`。若 ClickHouse 服务器时区不是 LA，`today()` 标的 `snapshot_date` 可能错一天；Atlas 侧已多用 `toDate(now('America/Los_Angeles'))`。
2. **时刻**：同一天 10:00 的实时聚合，不会等于当晚才写入的当日 snapshot；这是预期。对比的是「此刻明细」vs「上一个工作日已落库快照」。

---

已确认：你要的是 **B 同构**，且实现上应是「只读镜像 INSERT SELECT + 上期读 daily」，而不是日报去 INSERT。

下一个问题：

**日报完整模块（Country 触发、正向贡献 Top10、ETA Code/Source 两期变化、VENDOR_CHECK）是否仍要一套出齐？**

**A.** 要，和现在日报同模块，只是本期改成实时同构聚合  
**B.** 先做精简版（Country + Vendor Top10 数量变化），ETA 下钻二期再做  
**C.** Country 触发用新口径；Vendor/ETA 仍用旧 completed pair（混合，不推荐）

---

**User**

A 同事 每日 snapshout 是在nifi 运行 时区是 pst 应该 怎么设置 corn 定时跑 最合适

---

**Grok Build**

模块选 **A** 已记下。关于 NiFi 定时：关键的不是“PST 写死几点”，而是 **`snapshot_date` 怎么标** 和 **业务日何时算关账**。

## 先对齐一件事

业务日历是 **`America/Los_Angeles`（PST/PDT 会切夏令时）**，不要按固定 UTC−8 全年排。  
NiFi 处理器时区应设为 `America/Los_Angeles`（或节点就在该区），否则夏令时会偏 1 小时。

你们现在的 SQL 是：

```sql
today() AS snapshot_date
```

这和 **“一天快结束时跑”** 绑定；若改成凌晨跑，应改成 **昨天**，不能继续 `today()`。

---

## 两种合适设法（二选一）

### 方案 1（推荐）：当天夜里关账，继续用 `today()`

- **含义**：D 日快照 = D 日接近结束时的明细聚合  
- **Cron（NiFi Quartz 6 段）**：每天 **23:00** LA  

```text
0 0 23 * * ?
```

- 工作日才写也可以：`0 0 23 ? * MON-FRI`  
- **适合**：明细白天持续变，希望尽量覆盖完整业务日  
- **注意**：23:00 后到午夜前的变化进不了当天快照（通常可接受）

### 方案 2：次日凌晨关账，必须改成“昨天”

- **SQL** 不要再用裸 `today()`，应类似：

```sql
toDate(now('America/Los_Angeles')) - 1 AS snapshot_date
```

- **Cron**：每天 **00:30** LA  

```text
0 30 0 * * ?
```

- **适合**：希望“自然日过完再落库”，数据更稳  
- **注意**：若仍写 `today()`，00:30 会把“昨天收尾状态”标成“今天”，和日报 WEEKDAYS 基线错位

---

## 和日报怎么配合

新口径是：**CURRENT（此刻） vs 上一个工作日快照**。

| 时刻 | 上一个工作日快照是否已在表里 |
|---|---|
| 周一跑日报 | 需要上周五已落库 |
| 周二跑日报 | 需要周一已落库 |

因此：

- Snapshot 建议 **每个日历日都跑**（或至少 Mon–Fri），WEEKDAYS 过滤交给日报/查询  
- 日报 Agent 建议排在 **snapshot 完成之后**；若 snapshot 用方案 1 的 23:00，日报更适合放在 **次日早间**（例如 06:00–08:00 LA），此时“上一个工作日”已是 completed（`snapshot_date < 今天 LA`）

**不建议**：日报和 snapshot 抢同一分钟；也不建议只靠“触发 INSERT”当实时本期——本期仍应是只读镜像那条 SELECT。

---

## 实操建议（一句话）

同事 NiFi：**时区 `America/Los_Angeles`，每天 `0 0 23 * * ?`，SQL 保持 `today()`（更好改成显式 `toDate(now('America/Los_Angeles'))`）**。  
若他们坚持凌晨跑，就改成 **`00:30` + snapshot_date = 昨天**。

---

下一个问题（定完就可以出方案对比）：

**日报 Agent 本身打算什么时候跑？**

**A.** 每个工作日早间（如 06:00–08:00 LA），snapshot 已在前一夜 23:00 落好  
**B.** 工作日多次（如上午 + 下午），每次都用最新 CURRENT vs 上一个工作日  
**C.** 仍由人手动触发 / 现有调度，只改对比口径，不改时间表

---

**User**

LA的 早上8点  
nifi 每日跑snapshout 的 流程已经设好  每日 0 0 23 * * ? 
这是sql 
INSERT INTO past_due.vendor_past_due_daily
(snapshot_date, country_code, vendor_code, vendor_name, eta_code, source, past_due_count, total_open_count)
SELECT
     toDate(now('America/Los_Angeles'))                    AS snapshot_date,
    country_code,
    from_acct_no               AS vendor_code,
    vendor_name,
    eta_code,
    source,
    countIf(is_pastdue = 1)    AS past_due_count,
    count()                    AS total_open_count
FROM past_due.past_due_detail_view
WHERE from_acct_no IS NOT NULL
GROUP BY country_code, from_acct_no, vendor_name, eta_code, source;

同时也可以手动触发 比如 测试流程 或者用户直接询问

---

**Grok Build**

调度已对齐。接下来给出 2–3 种实现路径对比与推荐。

## 已锁定的需求

| 项 | 决定 |
|---|---|
| 本期 T | 实时明细聚合（与 snapshot INSERT **同构只读**，不 INSERT） |
| 上期 P | 上一个合格工作日快照（周一→上周五） |
| 预警 | 也按新口径 ≥10% / 零基线 |
| 模块 | 与现日报同套（Country / Top10 / ETA / CHECK） |
| Snapshot | NiFi `0 0 23 * * ?` LA，`toDate(now('America/Los_Angeles'))` |
| 日报 | 工作日 **08:00 LA**；也可手动 / TEST / 用户直接问 |

23:00 落库 → 次日 08:00 读「上一个工作日」，时间上是顺的。

---

## 三种做法

### 方案 1（推荐）：Atlas 增加「CURRENT ↔ 上一个工作日」报表能力

在图里做一条（或扩展现有 report）服务端配对：

- **T**：对 `past_due_detail_view` 跑与你们 INSERT 相同的聚合  
- **P**：从 `vendor_past_due_daily` 取上一个 WEEKDAYS 合格日  
- 贡献排名、ETA Top5+Other、VENDOR_CHECK、触发判定 **仍在服务器算**  
- Skill/Prompt：DAILY / TEST /「开始日报」默认走这条；手动问同语义；纯历史仍走旧 completed pair

**优点**：和现有报表契约一致，Agent 不手算 delta，口径可控  
**缺点**：要改 Atlas 图/SQL 与发布；工作量最大，但最稳

### 方案 2：Agent 拼 CURRENT + SNAPSHOT，自己算变化

继续用现有 live + history/explore，Agent 两侧取数后本地算相对变化和 Top10。

**优点**：图改动少，出活快  
**缺点**：贡献排名、Other 桶、核对公式易漂；和「指标由服务器算」的现设计冲突；TEST/手动也难稳定复现  
**不推荐**作为正式日报

### 方案 3：日报前先 INSERT 一笔“即时 snapshot”，再走旧 PAIR

手动/定时先写入再查 T/P。

**优点**：复用旧 report-query  
**缺点**：污染日表、和 23:00 正式 snapshot 冲突、同日多次手动会重复/覆盖问题；你们已倾向不要这条  
**排除**

---

## 推荐

走 **方案 1**：调度与 SQL 已就绪，缺的是 Atlas 原生「实时同构 T + 工作日 P」报表路径，再改 DAILY/TEST/手动默认路由。

若你认可方案 1，下一步我会按模块给出设计草案（数据流 → 触发/日期 → 报告接口 → Skill 行为 → 手动/TEST），逐段确认。

---

**User**

按照方案一

---

**Grok Build**

按方案一推进。先确认第一段：整体架构与数据流。

## 设计 §1：架构与数据流

这条先看是否认同；认同后再写触发/接口/Skill。

### 目标形态

```text
NiFi 23:00 LA  →  INSERT vendor_past_due_daily（正式日终快照）
                      ↓ 仅作上期 P
日报 08:00 LA / 手动 / TEST
                      ↓
Atlas 新报表能力（方案一）
  T = 只读聚合 past_due_detail_view（与 INSERT SELECT 同构）
  P = vendor_past_due_daily 上一个 WEEKDAYS 合格日
  服务器算：触发、贡献 Top10、ETA、VENDOR_CHECK
                      ↓
Agent Skill 组装 Markdown（现有 report-format）
```

### 不变

- 日终 snapshot 仍只由 NiFi 写入；**日报不 INSERT**
- 历史回顾、显式两期快照对比，继续走现有 completed PAIR
- 「目前概况」live-overview 可保留；**标准日报不共用那条含 unattributed 的概况 SQL**

### 新增

- Atlas：**live-vs-previous-weekday** 报表路径（名称可再定），输出尽量对齐现有 `report-fact` 行型，降低 Skill 改写面
- 字段语义补充：
  - 本期：`time-basis` 标明 CURRENT / capture=`queried-at-local`
  - 上期：真实 `previous-snapshot-date`（工作日）
  - 报告展示：`上一个工作日 → 实时`（不再写两个 snapshot 日期当本期）

### 调度关系

| 时间 (LA) | 动作 |
|---|---|
| 23:00 | NiFi 写入当日 snapshot |
| 次日 08:00 | 日报：CURRENT vs 上一个工作日（周一则上周五） |
| 任意时刻 | 手动/TEST/用户询问：同一套 live-vs-P |

这层架构是否可以？可以的话我写 **§2：日期、触发与数据状态规则**。

---

**User**

可以

---

**Grok Build**

## 设计 §2：日期、触发与数据状态

### 日期选择（每 Country 独立）

业务日 `D = toDate(now('America/Los_Angeles'))`。

| 侧 | 规则 |
|---|---|
| **T（本期）** | 当前 `past_due_detail_view` 只读聚合；**不是** snapshot。展示用 `queried-at-local`，不把 T 写成某个 `snapshot_date` |
| **P（上期）** | `vendor_past_due_daily` 中 `< D`、且为周一–周五的最大 `snapshot_date`（周一 → 上周五） |

与现有 WEEKDAYS / `PREVIOUS_AVAILABLE` 一致；**不用**日历“昨天”算术。

### 合格与失败

| 情况 | data_status / 行为 |
|---|---|
| P 存在且可比较 | `OK`，进入触发评估 |
| P 缺失（例如新 Country、漏跑 NiFi） | `INSUFFICIENT`，该 Country 不下钻，报告写明缺口 |
| T 侧无可读行（Open=0 且无 Vendor） | `NO_READABLE_ROWS` / 等价状态，不假装 0 对比 |
| 负计数或 PD>Open | `DATA_ERROR` |

**不再**用“最新 completed T 相对 expected weekday 的 lag”当日报主路径的 STALE/DELAYED 依据（那是双 snapshot 语义）。可选保留：若 P 距 D 的工作日间隔 >1（中间缺工作日快照），标注 `gap` 警告，但仍用实际 P 对比。

### 触发（预警也跟新口径）

与现指标公式相同，只是 T 换成实时：

- `R_T = PD_T / Open_T`，`R_P = PD_P / Open_P`
- 相对变化 `(R_T − R_P) / R_P ≥ 0.10` → `TRIGGERED`
- P 的 PD=0、两侧 Open>0、T 的 PD>0 → `ZERO_BASELINE_INCREASE`
- 否则可比较且未达阈 → `NORMAL`

**DAILY**：仅 `TRIGGERED` / `ZERO_BASELINE_INCREASE` 且数据可比较时下钻 Vendor。  
**TEST**：保留真实 business_status，强制下钻。  
**手动要报告**：有合法数据即可出全模块，不要求触发（与现“按需报告”一致）。

### 同日多次运行

每次手动/重跑都重新取 CURRENT；P 不变（仍是上一个工作日快照）。数字可漂，报告必须带本次 `queried-at-local`。不做跨次触发去重（现有也无持久去重）。

### 与 NiFi 的衔接

- 08:00 日报期望：P = **昨日**（工作日）在 23:00 已写入的那版  
- 若 08:00 发现 P 不是“期望的上一个工作日”（例如周一期望周五却更旧），标 gap/延迟警告，仍用实际找到的 P，或按产品选择直接 `INSUFFICIENT`——**默认：用实际 P + 警告**（与现 PREVIOUS_AVAILABLE 精神一致）

---

§2 这样可以吗？可以的话继续 **§3：Atlas 接口与 SQL 同构边界**。

---

**User**

可以  同时用这个最新的skill来管理 atlas相关的编写 C:\code\pastdue-agent\pastdue-agent\skill\semalith-graph-builder 

---

**Grok Build**

§2 已确认。先看一下 `semalith-graph-builder` skill，再写 §3，确保 Atlas 接口设计与它对齐。

已记下：后续 **Atlas 图编写/发布** 按 `skill/semalith-graph-builder`（Builder MCP：`get_contract_guide` → 整份 contract 编辑 → `validate` → `upload_graph` → draft 验证 → 发布确认）。若该图由仓库 generator 生成，改 generator 再 deploy，避免只改 Studio 被覆盖。

---

## 设计 §3：Atlas 接口与 SQL 同构边界

### 能力定位

新增一条 **日报默认** 报表能力（工作名：`live-pair-report`；正式实体名实现时再定），语义是：

**CURRENT（同构只读） ↔ 上一个 WEEKDAYS 快照**

不是替换所有 PAIR；显式历史两期、旧 monitor 双 snapshot 路径保留。

### SQL 同构（硬约束）

**本期 T** 必须与 NiFi INSERT 的 SELECT 同构：

```sql
-- 只读，禁止 INSERT
SELECT
  country_code,
  from_acct_no AS vendor_code,
  vendor_name,
  eta_code,
  source,
  countIf(is_pastdue = 1) AS past_due_count,
  count() AS total_open_count
FROM past_due.past_due_detail_view
WHERE from_acct_no IS NOT NULL
  AND country_code = :country_code
GROUP BY country_code, from_acct_no, vendor_name, eta_code, source
```

**上期 P** 从 `vendor_past_due_daily` 取该 Country 上最大合格工作日（`< D` 且 Mon–Fri），同一 grain 聚合后与 T full outer / 对齐。

差异披露：

- 不含 `from_acct_no IS NULL`（与 snapshot 一致；不同于 live-overview 的 unattributed）
- `vendor_name` 与 INSERT 一样进 GROUP BY（名变更会产生不同桶；与现日终一致，不在此“修正”）

### 对外接口形状（对齐现有 report，降低 Skill 改动）

输入（建议）：

| 输入 | 含义 |
|---|---|
| `country-code` | US/CA 等 |
| `calendar-mode` | 默认 `WEEKDAYS` |
| `selection-mode` / `top-n` / `vendor-code` | 同现 report：`POSITIVE_TOP_N` 等 |
| （可选）`previous-snapshot-date` | 默认服务器解析；EXPLICIT 仅测试用 |

输出：尽量复用现有 `report-fact` 行型（CONTROL / VENDOR_METRICS / ETA_* / VENDOR_CHECK），并增加/固定：

| 字段 | 含义 |
|---|---|
| `time-basis` | 如 `LIVE_PAIR` 或 `CURRENT_VS_SNAPSHOT` |
| `previous-snapshot-date` | 实际 P |
| `target-snapshot-date` | **不用业务 snapshot**；可用哨兵或与 capture 日区分的约定，Skill 展示时不把它当快照日 |
| `queried-at-local` | T 采集时间 |
| Country 触发字段 | business_status / relative-change 等与现 monitor/report 同公式 |

Monitor：日报入口可改为同一 live-pair 的 Country 触发结果，或独立 `live-monitor` 与 report 共用 CTE；**避免** Agent 先查旧双 snapshot monitor 再查新 report 两套日期。

### 构建与发布方式（semalith-graph-builder）

1. 确认 pastdue 图是 **仓库 generator** 还是纯 Studio；本仓有 `atlas/charts` + build scripts → **优先改 generator/绑定 SQL，再经 Builder 校验发布**  
2. 变更按 skill 闭环：`get_graph` → 整文档编辑 → `semantic_draft validate` → `upload_graph` → draft `execute_eql` 用验收问题测 → `check_graph_cut` → 人确认后 publish → data-plane 复核  
3. 验收问题（写入后续 coverage）至少包括：  
   - 周一 P 是否为上周五  
   - T 桶合计是否等于「此刻对 detail_view 跑同构 SQL」  
   - 触发/Top10/ETA/CHECK 与旧 report 公式一致（仅 T 源不同）  
   - 不写 `vendor_past_due_daily`

### 明确不做

- 日报路径不调用 live-overview 顶替  
- 不在报表 SQL 里 INSERT  
- 不在 Agent 侧重算贡献排名

---

§3 可以吗？可以则写 **§4：Skill / Prompt / 手动·TEST 行为**。

---

**User**

可以

---

**Grok Build**

## 设计 §4：Skill / Prompt / 手动·TEST 行为

### 默认路由变更

| 入口 | 新默认 |
|---|---|
| DAILY（含 08:00 LA 调度） | `live-pair-report`：CURRENT ↔ 上一个工作日；先 Country 触发，再按规则下钻 |
| TEST /「开始测试」 | 同一 `live-pair`；保留真实 business_status；`TEST_FORCED` 下钻 |
| 用户「开始日报」/ 等价手动 | 同 DAILY |
| 用户要报告但未指定历史日期 | 同 live-pair（不再默认最新两期 completed snapshot） |
| 显式两期日期 / 历史回顾 | **仍走**现有 completed PAIR / history（不变） |
| 「目前／今日概况」且不要对比 | 仍走 live-overview / current-v2（不变） |
| 「目前 vs 昨天/上个工作日」 | 走 live-pair，与日报同口径 |

### Prompt / Skill 文案要点

- `SYSTEM_PROMPT` / `SKILL.md` / `report-planning.md` / `metric-definitions.md`：DAILY 的 T/P 定义改为上述 live-pair  
- `report-format.md`：日期对展示为 **`{previous-snapshot-date} → 实时({queried-at-local})`**；禁止把本期写成假 snapshot 日  
- `atlas-query-playbook.md` + 新 EQL 样例：指向 live-pair 实体；旧 report-query 样例标为历史 PAIR  
- `policy.edn`：DAILY/TEST `default-time-basis` 指向 live-pair；历史/显式 PAIR 保留  
- 完成度：仍用服务器 CONTROL / 行数 / CHECK；不因“实时”免除核对

### 手动与测试

- **手动触发**：任意时刻可跑；每次重取 T；P 不变；必须打印本次 capture 时间  
- **TEST**：不改触发阈值公式；强制下钻；标题保留 `[TEST]`  
- **能力未发布**：Agent 不得回退成双 snapshot 冒充 live-pair；应明确 `LIVE_PAIR_UNAVAILABLE` 并停止该路径

### HTML

- DAILY/TEST 成功 Markdown 后仍按现规则询问是否出 HTML  
- HTML payload 使用同一 live-pair 已核验绑定（日期标签跟 Markdown）

### 明确不改

- Owner / 联系人 / PO 仍 CURRENT、按需  
- 语言选择、US/CA 默认范围、POSITIVE_TOP_N=10 默认不变  
- 不在 Skill 里重算贡献或改 NiFi

---

§4 可以吗？可以则写最后一段 **§5：验收、风险与范围边界**，通过后落盘 design doc。

---

**User**

可以 

---

**Grok Build**

## 设计 §5：验收、风险与范围边界

### 验收清单（实现后必须过）

| # | 场景 | 期望 |
|---|---|---|
| 1 | 周一 08:00 LA 跑 DAILY | P = 上周五 snapshot；T = 实时同构聚合；展示带 `queried-at-local` |
| 2 | 周二及以后工作日 | P = 上一个工作日（通常昨日 23:00 写入） |
| 3 | 同构抽检 | 对同一 Country，T 的 Vendor×Code×Source 桶 PD/Open 与「此刻手跑 INSERT 同款 SELECT」一致 |
| 4 | 触发 | 相对逾期率 ≥10% / 零基线 按新 T/P 计算；NORMAL 不下钻；TEST 强制下钻且保留真实 status |
| 5 | 模块完整 | Country + POSITIVE_TOP_N=10 + ETA Code/Source + VENDOR_CHECK 齐全并可核对 |
| 6 | 无写库 | 日报/手动路径零 `INSERT` 进 `vendor_past_due_daily` |
| 7 | 能力缺失 | 未发布时披露不可用，**不**回退双 snapshot 冒充 |
| 8 | 历史显式日期 | 仍走旧 PAIR，行为不变 |
| 9 | 手动连跑两次 | 两次 T 可不同；P 相同；各自 capture 时间正确 |
| 10 | Builder 发布 | 按 `semalith-graph-builder`：validate → upload → draft 测题 → cut → 人确认 publish → data-plane 复核 |

### 风险与对策

| 风险 | 对策 |
|---|---|
| 现有 CURRENT SQL 与 snapshot 不完全同构 | 日报专用同构 SQL；不用 live-overview 顶替 |
| 08:00 时上一日 snapshot 未写入 | 实际 P + gap 警告；过旧则 INSUFFICIENT（按 §2） |
| 实时查询比读日表更重/易超时 | 分页与现 report 同策略；绑定侧控制 grain；验收记耗时 |
| `vendor_name` 进 GROUP BY 导致名变桶裂 | 与 NiFi 一致，接受；文档写明 |
| 同日多次触发“抖动” | 报告标注 capture；不做跨次去重（与现一致） |
| generator vs Studio 双源 | 先确认部署源；改 generator 则走仓库+Builder，避免被下次 deploy 覆盖 |

### 范围：做 / 不做

**做**

- Atlas live-pair 报表（+ 必要的 Country 触发入口）  
- Skill/Prompt/policy/playbook/format 默认切 DAILY/TEST/手动  
- NiFi 23:00 + Agent 08:00 作为运行约定写入 spec（NiFi 本身已就绪则不改代码）

**不做（本变更）**

- 改 NiFi cron 或 snapshot 表结构  
- 用 Agent 本地重算 Top10/贡献  
- 合并 live-overview 与日报口径  
- 假期日历、跨日触发去重、秒级 SLA  
- 把所有 explore CURRENT 全部改成同构（仅日报路径强制同构）

### 交付物

1. Design spec：`docs/superpowers/specs/2026-03-16-pastdue-daily-live-pair-design.md` — 等等，today's date from user_info was Monday Dec 7, 2026. So filename should be `2026-12-07-pastdue-daily-live-pair-design.md`
2. 实现阶段再：writing-plans → Atlas（semalith-graph-builder）→ Skill → 验收

---

§5 可以的话，我就把 §1–§5 写入 design doc（并做自检），请你再看一眼文件后再进入实现计划。

---

**User**

继续

---

**Grok Build**

正在把 §1–§5 写入 design doc，并做自检。

Spec 已写入并完成自检：

`pastdue-agent/docs/superpowers/specs/2026-12-07-pastdue-daily-live-pair-design.md`

自检：无 TBD 占位；§1–§5 与锁定决策一致；§13 仅保留实现期命名/哨兵等非阻塞项。未提交 git（需要的话再说一声）。

请过一眼该文件；若要改直接说。确认后我再按 `writing-plans` 出实现计划（Atlas 部分跟 `semalith-graph-builder`）。

---

**User**

继续

---

**Grok Build**

Spec 已确认。正在加载 `writing-plans`，并据此写出实现计划。

Using writing-plans 写实现计划。先摸清现有 report / generator 的落点，保证任务可执行。

正在撰写完整实现计划，并更新 design spec 状态为已批准。

Plan 已写好：`pastdue-agent/docs/superpowers/plans/2026-12-07-pastdue-daily-live-pair.md`  
Design 状态已标为 **Approved**。

计划共 7 个任务：TDD 测试 → live-pair report generator → monitor → release 门禁 → Skill/Prompt → Builder 发布 → 验收收尾。

**两种执行方式：**

1. **Subagent-Driven（推荐）** — 每个任务新开子代理，任务间复查  
2. **Inline Execution** — 本会话按 `executing-plans` 连续做，带检查点  

选哪种？

---

**User**

哪种节省token

---

**Grok Build**

**Inline Execution（本会话连续做）更省 token。**

原因很直接：

| | Subagent-Driven | Inline |
|---|---|---|
| 上下文 | 每个任务新开子代理，都要重新塞 plan/spec/代码 | 同一会话复用已有上下文 |
| 复查 | 任务间还有两轮 review 开销 | 检查点更轻 |
| 总消耗 | 通常更高 | 通常更低 |

代价是：本会话会变长、上下文更挤；子代理更隔离、单任务更干净，但更费 token。

要省 token 就选 **2. Inline Execution**。说一声我就按这个开做。

---

**User**

2 开始

---

**Grok Build**

按 Inline Execution 开始。先加载 `executing-plans`，再从 Task 1 动手。

Using executing-plans 按计划实现。先检查分支与 worktree 要求，再开 Task 1。

Using executing-plans，在现有分支 `feature/pastdue-html-report` 就地实现（非 main；为省 token 不另开 worktree）。先写 Task 1 测试，再实现 generator。

chdb 未安装，SQL 执行测试会 skip。先把不依赖 chdb 的契约测试拆出来，并实现 generator。

契约测试已通过；chdb 装不上，SQL 执行测试会 skip。继续 Task 4–5。

Inline 执行到检查点：**本地实现与校验已完成**；**Atlas 发布需你确认**。

## 已完成

| 任务 | 状态 |
|---|---|
| 1–3 Generator + 测试 | `build_live_pair_report.py`（report + monitor），已挂入 `build_analysis_contract.py`，图已重生 |
| 4 Release / validate | `validate_bundle.py` → **PASS**（45 resolvers） |
| 5 Skill / Prompt | live-pair 文档 + EQL；DAILY/TEST 默认改 LIVE_PAIR |
| 7 Spec 命名锁定 | 已写入 design §13 |
| 契约测试 | `LivePairReportContract` **PASS** |

## 限制

- 本机 **装不了 chdb**，SQL 执行类测试被 skip（周一→周五 / 同构桶等需有 chdb 或线上 draft 再验）
- **未 commit**（按你的规则）
- **未 publish**（Task 6 要人点头）

## Task 6 — 请你选

是否现在用 Builder MCP（`semalith-graph-builder`）把草稿上传并准备发布？

1. **可以发布流程**（upload → validate → draft 测题 → cut；**publish 仍先问你**）  
2. **先不碰 Studio**，只保留仓库改动  
3. 其他（例如先 commit）

另外：当前分支是 `feature/pastdue-html-report`，不是独立 live-pair 分支。若要拆分支再说一声。

---

**User**

我来手动更新 需要更新哪些 

---

**Grok Build**

你这边手动更新，按下面清单即可。

## 1. Atlas 图（必做）

仓库已生成能力，需你在 Studio / 发布流水线导入并发布：

| 能力 | 名称 |
|---|---|
| 日报 Monitor | `pastdue.live-pair-monitor-query` → `pastdue_v3_live_pair_monitor_query_countries` |
| 日报 Report | `pastdue.live-pair-report-query` → `pastdue_v3_live_pair_report_query_rows` |

来源文件：`atlas/charts/pastdue.edn`（由 `scripts/build_live_pair_report.py` 生成）。

若环境是 **generator + deploy**：用你们现有脚本部署这份 EDN，不要只在 Studio 手改。  
发布后在 **data-plane** 用 graph token 各跑一次 monitor / report（US、CA），确认 `env/version` 等于 serving。

## 2. Agent 侧（必做）

把本仓库这些改动部署到实际跑日报的 Agent（Skill + Prompt）：

- `agent/SYSTEM_PROMPT.md`
- `skill/pastdue-analysis/SKILL.md`
- `skill/pastdue-analysis/references/` 下：
  - **新建** `live-pair-report.md`
  - **新建** `live-pair-report-query.eql`
  - **新建** `live-pair-monitor-query.eql`
  - 已改：`report-planning.md`、`metric-definitions.md`、`report-format.md`、`atlas-query-playbook.md`、`data-contract.md`、`policy.edn`

旧双 snapshot 的 `monitor-query` / `report-query` **保留**（历史显式日期还要用），不用删。

## 3. 调度（确认即可，多半已好）

| 项 | 期望 |
|---|---|
| NiFi snapshot | `0 0 23 * * ?`，时区 `America/Los_Angeles`，SQL 用 `toDate(now('America/Los_Angeles'))` |
| 日报 Agent | 工作日 **08:00 LA**；也可手动 / TEST |

NiFi **不用**为这次改 INSERT；日报也不要去 INSERT。

## 4. 不用你改的

- ClickHouse 表结构  
- NiFi INSERT 逻辑（已同构即可）  
- 历史 PAIR /「目前概况」live-overview（仍走原路径）

## 5. 发布后自测（建议）

1. 「开始测试」→ 应是 LIVE_PAIR：`上一个工作日 → 实时(capture)`，不是两个 snapshot 日  
2. 周一：P 应是上周五  
3. 显式两个历史日期的报告 → 仍走旧 `report-query`  
4. 未发布 live-pair 的旧环境 → 应报 `LIVE_PAIR_UNAVAILABLE`，不能静默用旧日报冒充  

---

**最短路径：** 发布新 `pastdue.edn` → 部署更新后的 Prompt + Skill → 跑一次 TEST 验收。  

仓库里相关设计/计划：  
`docs/superpowers/specs/2026-12-07-pastdue-daily-live-pair-design.md`  
`docs/superpowers/plans/2026-12-07-pastdue-daily-live-pair.md`

---

**User**

我都更新后 这是测试结果 
{}
[{"type":"text","text":"{\"content\":[{\"type\":\"text\",\"text\":\"{\\\"entities\\\":[{\\\"entity\\\":\\\"pastdue.analysis-check\\\",\\\"description\\\":\\\"Analysis Check — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":18,\\\"identity_keys\\\":[\\\"pastdue.analysis-check/calendar-mode\\\",\\\"pastdue.analysis-check/country-code\\\",\\\"pastdue.analysis-check/dimension\\\",\\\"pastdue.analysis-check/previous-snapshot-date\\\",\\\"pastdue.analysis-check/target-snapshot-date\\\",\\\"pastdue.analysis-check/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.analysis-eta-code\\\",\\\"description\\\":\\\"Analysis Eta Code — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":25,\\\"identity_keys\\\":[\\\"pastdue.analysis-eta-code/calendar-mode\\\",\\\"pastdue.analysis-eta-code/country-code\\\",\\\"pastdue.analysis-eta-code/eta-value\\\",\\\"pastdue.analysis-eta-code/previous-snapshot-date\\\",\\\"pastdue.analysis-eta-code/target-snapshot-date\\\",\\\"pastdue.analysis-eta-code/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.analysis-eta-source\\\",\\\"description\\\":\\\"Analysis Eta Source — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":25,\\\"identity_keys\\\":[\\\"pastdue.analysis-eta-source/calendar-mode\\\",\\\"pastdue.analysis-eta-source/country-code\\\",\\\"pastdue.analysis-eta-source/eta-value\\\",\\\"pastdue.analysis-eta-source/previous-snapshot-date\\\",\\\"pastdue.analysis-eta-source/target-snapshot-date\\\",\\\"pastdue.analysis-eta-source/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.analysis-eta-us-source\\\",\\\"description\\\":\\\"Analysis Eta Us Source — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":25,\\\"identity_keys\\\":[\\\"pastdue.analysis-eta-us-source/calendar-mode\\\",\\\"pastdue.analysis-eta-us-source/country-code\\\",\\\"pastdue.analysis-eta-us-source/eta-value\\\",\\\"pastdue.analysis-eta-us-source/previous-snapshot-date\\\",\\\"pastdue.analysis-eta-us-source/target-snapshot-date\\\",\\\"pastdue.analysis-eta-us-source/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.analysis-query\\\",\\\"description\\\":\\\"Analysis Query — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":7,\\\"identity_keys\\\":[\\\"pastdue.analysis-query/calendar-mode\\\",\\\"pastdue.analysis-query/country-code\\\",\\\"pastdue.analysis-query/previous-snapshot-date\\\",\\\"pastdue.analysis-query/selection-mode\\\",\\\"pastdue.analysis-query/target-snapshot-date\\\",\\\"pastdue.analysis-query/top-n\\\",\\\"pastdue.analysis-query/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.analysis-scope\\\",\\\"description\\\":\\\"Analysis Scope — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":9,\\\"identity_keys\\\":[\\\"pastdue.analysis-scope/calendar-mode\\\",\\\"pastdue.analysis-scope/country-code\\\",\\\"pastdue.analysis-scope/previous-snapshot-date\\\",\\\"pastdue.analysis-scope/target-snapshot-date\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.analysis-vendor\\\",\\\"description\\\":\\\"Analysis Vendor — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":22,\\\"identity_keys\\\":[\\\"pastdue.analysis-vendor/calendar-mode\\\",\\\"pastdue.analysis-vendor/country-code\\\",\\\"pastdue.analysis-vendor/previous-snapshot-date\\\",\\\"pastdue.analysis-vendor/target-snapshot-date\\\",\\\"pastdue.analysis-vendor/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.country-history-query\\\",\\\"description\\\":\\\"PastDue Country History Query — LEGACY v2 semantics; not used by v3 default flows. Explicit PST date-range request for historical country snapshot comparisons and trigger discovery.\\\",\\\"attribute_count\\\":4,\\\"identity_keys\\\":[\\\"pastdue.country-history-query/country-code\\\",\\\"pastdue.country-history-query/range-end-date\\\",\\\"pastdue.country-history-query/range-start-date\\\",\\\"pastdue.country-history-query/relative-change-threshold\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.country-monitor\\\",\\\"description\\\":\\\"PastDue Country Monitor — LEGACY v2 semantics; not used by v3 default flows. Latest-versus-previous completed PST snapshot metrics by country.\\\",\\\"attribute_count\\\":17,\\\"identity_keys\\\":[\\\"pastdue.country-monitor/country-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.country-trigger-event\\\",\\\"description\\\":\\\"PastDue Country Trigger Event — One historical country snapshot pair whose target date is evaluated against the nearest prior available snapshot.\\\",\\\"attribute_count\\\":14,\\\"identity_keys\\\":[\\\"pastdue.country-trigger-event/country-code\\\",\\\"pastdue.country-trigger-event/previous-snapshot-date\\\",\\\"pastdue.country-trigger-event/target-snapshot-date\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.current-alert-type-query\\\",\\\"description\\\":\\\"PastDue Current Alert-Type Query — Filter request for current vendor x alert_type counts. Empty filters mean no constraint.\\\",\\\"attribute_count\\\":5,\\\"identity_keys\\\":[\\\"pastdue.current-alert-type-query/country-code\\\",\\\"pastdue.current-alert-type-query/department-type-filter\\\",\\\"pastdue.current-alert-type-query/master-manager-filter\\\",\\\"pastdue.current-alert-type-query/master-primary-filter\\\",\\\"pastdue.current-alert-type-query/vendor-code-filter\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.current-analysis-fact\\\",\\\"description\\\":\\\"Current Analysis Fact — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":16,\\\"identity_keys\\\":[\\\"pastdue.current-analysis-fact/country-code\\\",\\\"pastdue.current-analysis-fact/denominator-scope\\\",\\\"pastdue.current-analysis-fact/eta-value\\\",\\\"pastdue.current-analysis-fact/grain\\\",\\\"pastdue.current-analysis-fact/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.current-analysis-query\\\",\\\"description\\\":\\\"Current Analysis Query — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":7,\\\"identity_keys\\\":[\\\"pastdue.current-analysis-query/country-code\\\",\\\"pastdue.current-analysis-query/denominator-scope\\\",\\\"pastdue.current-analysis-query/department-type-filter\\\",\\\"pastdue.current-analysis-query/grain\\\",\\\"pastdue.current-analysis-query/master-manager-filter\\\",\\\"pastdue.current-analysis-query/master-primary-filter\\\",\\\"pastdue.current-analysis-query/vendor-code-filter\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.current-detail-line\\\",\\\"description\\\":\\\"PastDue Current Detail Line — Current detail-view PO line slice; Buyer from detail buyer_email; Primary/Manager from vendor_master_mapping_view only.\\\",\\\"attribute_count\\\":22,\\\"identity_keys\\\":[\\\"pastdue.current-detail-line/order-type\\\",\\\"pastdue.current-detail-line/po-line-number\\\",\\\"pastdue.current-detail-line/po-number\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.current-detail-query\\\",\\\"description\\\":\\\"PastDue Current Detail Query — Controlled current detail-view slice. Empty-string filters mean no constraint. Not free SQL.\\\",\\\"attribute_count\\\":9,\\\"identity_keys\\\":[\\\"pastdue.current-detail-query/alert-type-filter\\\",\\\"pastdue.current-detail-query/country-code\\\",\\\"pastdue.current-detail-query/department-type-filter\\\",\\\"pastdue.current-detail-query/eta-code-filter\\\",\\\"pastdue.current-detail-query/is-pastdue-filter\\\",\\\"pastdue.current-detail-query/master-manager-filter\\\",\\\"pastdue.current-detail-query/master-primary-filter\\\",\\\"pastdue.current-detail-query/risk-level-filter\\\",\\\"pastdue.current-detail-query/vendor-code-filter\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.current-high-risk-line\\\",\\\"description\\\":\\\"PastDue Current High-Risk PO Line — Current high-risk or past-due PO-line context; Buyer from detail buyer_email, Primary/Manager from vendor_master_mapping_view; not a historical causal record.\\\",\\\"attribute_count\\\":20,\\\"identity_keys\\\":[\\\"pastdue.current-high-risk-line/order-type\\\",\\\"pastdue.current-high-risk-line/po-line-number\\\",\\\"pastdue.current-high-risk-line/po-number\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.current-v2-fact\\\",\\\"description\\\":\\\"Current V2 Fact — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":34,\\\"identity_keys\\\":[\\\"pastdue.current-v2-fact/eta-code\\\",\\\"pastdue.current-v2-fact/eta-source\\\",\\\"pastdue.current-v2-fact/record-type\\\",\\\"pastdue.current-v2-fact/scope-key\\\",\\\"pastdue.current-v2-fact/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.current-v2-query\\\",\\\"description\\\":\\\"Current V2 Query — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":8,\\\"identity_keys\\\":[\\\"pastdue.current-v2-query/country-code\\\",\\\"pastdue.current-v2-query/denominator-scope\\\",\\\"pastdue.current-v2-query/department-type-filter\\\",\\\"pastdue.current-v2-query/master-manager-filter\\\",\\\"pastdue.current-v2-query/master-primary-filter\\\",\\\"pastdue.current-v2-query/page-after-ordinal\\\",\\\"pastdue.current-v2-query/page-size\\\",\\\"pastdue.current-v2-query/vendor-codes-json\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.current-vendor-alert-type-count\\\",\\\"description\\\":\\\"PastDue Current Vendor Alert-Type Count — Current-state line counts by vendor and alert_type from past_due_detail_view.\\\",\\\"attribute_count\\\":6,\\\"identity_keys\\\":[\\\"pastdue.current-vendor-alert-type-count/alert-type\\\",\\\"pastdue.current-vendor-alert-type-count/country-code\\\",\\\"pastdue.current-vendor-alert-type-count/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.current-vendor-past-due-rank\\\",\\\"description\\\":\\\"PastDue Current Vendor Past-Due Rank — LEGACY v2 semantics; not used by v3 default flows. Current-state vendor past-due share rank from past_due_detail_view; org filter via vendor_master_mapping_view only. Not historical snapshot attribution.\\\",\\\"attribute_count\\\":9,\\\"identity_keys\\\":[\\\"pastdue.current-vendor-past-due-rank/country-code\\\",\\\"pastdue.current-vendor-past-due-rank/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.current-vendor-rank-query\\\",\\\"description\\\":\\\"PastDue Current Vendor Rank Query — Filter request for current vendor past-due ranks. Empty-string org filters mean no constraint on that dimension; vendors must appear in vendor_master_mapping_view for the country.\\\",\\\"attribute_count\\\":4,\\\"identity_keys\\\":[\\\"pastdue.current-vendor-rank-query/country-code\\\",\\\"pastdue.current-vendor-rank-query/department-type-filter\\\",\\\"pastdue.current-vendor-rank-query/master-manager-filter\\\",\\\"pastdue.current-vendor-rank-query/master-primary-filter\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.explore-fact\\\",\\\"description\\\":\\\"Explore Fact — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":39,\\\"identity_keys\\\":[\\\"pastdue.explore-fact/calendar-mode\\\",\\\"pastdue.explore-fact/country-code\\\",\\\"pastdue.explore-fact/denominator-scope\\\",\\\"pastdue.explore-fact/eta-code\\\",\\\"pastdue.explore-fact/eta-source\\\",\\\"pastdue.explore-fact/grain\\\",\\\"pastdue.explore-fact/previous-snapshot-date\\\",\\\"pastdue.explore-fact/record-type\\\",\\\"pastdue.explore-fact/scope-key\\\",\\\"pastdue.explore-fact/target-snapshot-date\\\",\\\"pastdue.explore-fact/time-basis\\\",\\\"pastdue.explore-fact/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.explore-query\\\",\\\"description\\\":\\\"Explore Query — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":20,\\\"identity_keys\\\":[\\\"pastdue.explore-query/calendar-mode\\\",\\\"pastdue.explore-query/change-selection\\\",\\\"pastdue.explore-query/country-code\\\",\\\"pastdue.explore-query/denominator-scope\\\",\\\"pastdue.explore-query/department-type-filter\\\",\\\"pastdue.explore-query/eta-code-filter\\\",\\\"pastdue.explore-query/grain\\\",\\\"pastdue.explore-query/master-manager-filter\\\",\\\"pastdue.explore-query/master-primary-filter\\\",\\\"pastdue.explore-query/pair-policy\\\",\\\"pastdue.explore-query/previous-snapshot-date\\\",\\\"pastdue.explore-query/range-end-date\\\",\\\"pastdue.explore-query/range-start-date\\\",\\\"pastdue.explore-query/ranking-metric\\\",\\\"pastdue.explore-query/sort-direction\\\",\\\"pastdue.explore-query/source-filter\\\",\\\"pastdue.explore-query/target-snapshot-date\\\",\\\"pastdue.explore-query/time-basis\\\",\\\"pastdue.explore-query/top-n\\\",\\\"pastdue.explore-query/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.explore-v2-fact\\\",\\\"description\\\":\\\"Explore V2 Fact — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":47,\\\"identity_keys\\\":[\\\"pastdue.explore-v2-fact/country-code\\\",\\\"pastdue.explore-v2-fact/eta-code\\\",\\\"pastdue.explore-v2-fact/eta-source\\\",\\\"pastdue.explore-v2-fact/previous-snapshot-date\\\",\\\"pastdue.explore-v2-fact/record-type\\\",\\\"pastdue.explore-v2-fact/scope-key\\\",\\\"pastdue.explore-v2-fact/target-snapshot-date\\\",\\\"pastdue.explore-v2-fact/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.explore-v2-query\\\",\\\"description\\\":\\\"Explore V2 Query — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":22,\\\"identity_keys\\\":[\\\"pastdue.explore-v2-query/calendar-mode\\\",\\\"pastdue.explore-v2-query/change-selection\\\",\\\"pastdue.explore-v2-query/country-code\\\",\\\"pastdue.explore-v2-query/denominator-scope\\\",\\\"pastdue.explore-v2-query/department-type-filter\\\",\\\"pastdue.explore-v2-query/eta-code-filter\\\",\\\"pastdue.explore-v2-query/grain\\\",\\\"pastdue.explore-v2-query/master-manager-filter\\\",\\\"pastdue.explore-v2-query/master-primary-filter\\\",\\\"pastdue.explore-v2-query/page-after-ordinal\\\",\\\"pastdue.explore-v2-query/page-size\\\",\\\"pastdue.explore-v2-query/pair-policy\\\",\\\"pastdue.explore-v2-query/previous-snapshot-date\\\",\\\"pastdue.explore-v2-query/range-end-date\\\",\\\"pastdue.explore-v2-query/range-start-date\\\",\\\"pastdue.explore-v2-query/ranking-metric\\\",\\\"pastdue.explore-v2-query/sort-direction\\\",\\\"pastdue.explore-v2-query/source-filter\\\",\\\"pastdue.explore-v2-query/target-snapshot-date\\\",\\\"pastdue.explore-v2-query/time-basis\\\",\\\"pastdue.explore-v2-query/top-n\\\",\\\"pastdue.explore-v2-query/vendor-codes-json\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.explore-v3-fact\\\",\\\"description\\\":\\\"Explore V3 Fact — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":55,\\\"identity_keys\\\":[\\\"pastdue.explore-v3-fact/country-code\\\",\\\"pastdue.explore-v3-fact/eta-code\\\",\\\"pastdue.explore-v3-fact/eta-source\\\",\\\"pastdue.explore-v3-fact/previous-snapshot-date\\\",\\\"pastdue.explore-v3-fact/record-type\\\",\\\"pastdue.explore-v3-fact/scope-key\\\",\\\"pastdue.explore-v3-fact/target-snapshot-date\\\",\\\"pastdue.explore-v3-fact/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.explore-v3-query\\\",\\\"description\\\":\\\"Explore V3 Query — 通用选择与展开 / source-side select and expand: rank Vendors then expand ETA, or retain grouped-row selection; GLOBAL or per TARGET_DATE. Candidate denominators remain fixed before Top N; empty selection never means all. Metric3.1.0; page drift detection does not establish a transaction. Scalar inputs follow existing EDN patterns; live validation pending.\\\",\\\"attribute_count\\\":26,\\\"identity_keys\\\":[\\\"pastdue.explore-v3-query/calendar-mode\\\",\\\"pastdue.explore-v3-query/change-selection\\\",\\\"pastdue.explore-v3-query/country-code\\\",\\\"pastdue.explore-v3-query/denominator-scope\\\",\\\"pastdue.explore-v3-query/department-type-filter\\\",\\\"pastdue.explore-v3-query/eta-code-filter\\\",\\\"pastdue.explore-v3-query/expansion-eta-code-filter\\\",\\\"pastdue.explore-v3-query/expansion-source-filter\\\",\\\"pastdue.explore-v3-query/grain\\\",\\\"pastdue.explore-v3-query/master-manager-filter\\\",\\\"pastdue.explore-v3-query/master-primary-filter\\\",\\\"pastdue.explore-v3-query/page-after-ordinal\\\",\\\"pastdue.explore-v3-query/page-size\\\",\\\"pastdue.explore-v3-query/pair-policy\\\",\\\"pastdue.explore-v3-query/previous-snapshot-date\\\",\\\"pastdue.explore-v3-query/range-end-date\\\",\\\"pastdue.explore-v3-query/range-start-date\\\",\\\"pastdue.explore-v3-query/rank-partition\\\",\\\"pastdue.explore-v3-query/ranking-metric\\\",\\\"pastdue.explore-v3-query/selection-unit\\\",\\\"pastdue.explore-v3-query/sort-direction\\\",\\\"pastdue.explore-v3-query/source-filter\\\",\\\"pastdue.explore-v3-query/target-snapshot-date\\\",\\\"pastdue.explore-v3-query/time-basis\\\",\\\"pastdue.explore-v3-query/top-n\\\",\\\"pastdue.explore-v3-query/vendor-codes-json\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.historical-vendor-contribution\\\",\\\"description\\\":\\\"PastDue Historical Vendor Contribution — Vendor-level decomposition for an explicit historical country target/previous snapshot pair.\\\",\\\"attribute_count\\\":20,\\\"identity_keys\\\":[\\\"pastdue.historical-vendor-contribution/country-code\\\",\\\"pastdue.historical-vendor-contribution/previous-snapshot-date\\\",\\\"pastdue.historical-vendor-contribution/target-snapshot-date\\\",\\\"pastdue.historical-vendor-contribution/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.historical-vendor-eta-code\\\",\\\"description\\\":\\\"PastDue Historical Vendor ETA Code Contribution — ETA Code-level decomposition for one Vendor and an explicit valid historical snapshot pair.\\\",\\\"attribute_count\\\":14,\\\"identity_keys\\\":[\\\"pastdue.historical-vendor-eta-code/country-code\\\",\\\"pastdue.historical-vendor-eta-code/eta-code\\\",\\\"pastdue.historical-vendor-eta-code/previous-snapshot-date\\\",\\\"pastdue.historical-vendor-eta-code/target-snapshot-date\\\",\\\"pastdue.historical-vendor-eta-code/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.historical-vendor-eta-source\\\",\\\"description\\\":\\\"PastDue Historical Vendor ETA Source Contribution — ETA Source-level decomposition for one Vendor and an explicit valid historical snapshot pair.\\\",\\\"attribute_count\\\":14,\\\"identity_keys\\\":[\\\"pastdue.historical-vendor-eta-source/country-code\\\",\\\"pastdue.historical-vendor-eta-source/eta-source\\\",\\\"pastdue.historical-vendor-eta-source/previous-snapshot-date\\\",\\\"pastdue.historical-vendor-eta-source/target-snapshot-date\\\",\\\"pastdue.historical-vendor-eta-source/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.history-fact\\\",\\\"description\\\":\\\"History Fact — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":19,\\\"identity_keys\\\":[\\\"pastdue.history-fact/calendar-mode\\\",\\\"pastdue.history-fact/country-code\\\",\\\"pastdue.history-fact/target-snapshot-date\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.history-query\\\",\\\"description\\\":\\\"History Query — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":5,\\\"identity_keys\\\":[\\\"pastdue.history-query/calendar-mode\\\",\\\"pastdue.history-query/country-code\\\",\\\"pastdue.history-query/range-end-date\\\",\\\"pastdue.history-query/range-start-date\\\",\\\"pastdue.history-query/relative-change-threshold\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.live-overview-fact\\\",\\\"description\\\":\\\"Live Overview Fact — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":23,\\\"identity_keys\\\":[\\\"pastdue.live-overview-fact/row-ordinal\\\",\\\"pastdue.live-overview-fact/scope-key\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.live-overview-query\\\",\\\"description\\\":\\\"Live Overview Query — Live CURRENT PastDue overview / 目前 今日 实时情况: one Country summary plus bounded top Vendors by PD count. Reads detail view, never snapshots or alert gates. top-n=0..20; no-data is not zero.\\\",\\\"attribute_count\\\":2,\\\"identity_keys\\\":[\\\"pastdue.live-overview-query/country-code\\\",\\\"pastdue.live-overview-query/top-n\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"description\\\":\\\"Live Pair Monitor Fact — Per-Country LIVE_PAIR trigger metrics and statuses.\\\",\\\"attribute_count\\\":15,\\\"identity_keys\\\":[\\\"pastdue.live-pair-monitor-fact/calendar-mode\\\",\\\"pastdue.live-pair-monitor-fact/country-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-query\\\",\\\"description\\\":\\\"Live Pair Monitor Query — Daily live-pair Country trigger scan.\\\",\\\"attribute_count\\\":2,\\\"identity_keys\\\":[\\\"pastdue.live-pair-monitor-query/calendar-mode\\\",\\\"pastdue.live-pair-monitor-query/relative-change-threshold\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"description\\\":\\\"Live Pair Report Fact — LIVE_PAIR report facts. Display previous-snapshot-date → live(queried-at-local); do not present target-snapshot-date 1970-01-01 as period T.\\\",\\\"attribute_count\\\":52,\\\"identity_keys\\\":[\\\"pastdue.live-pair-report-fact/country-code\\\",\\\"pastdue.live-pair-report-fact/dimension\\\",\\\"pastdue.live-pair-report-fact/eta-value\\\",\\\"pastdue.live-pair-report-fact/record-type\\\",\\\"pastdue.live-pair-report-fact/row-kind\\\",\\\"pastdue.live-pair-report-fact/scope-key\\\",\\\"pastdue.live-pair-report-fact/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.live-pair-report-query\\\",\\\"description\\\":\\\"Live Pair Report Query — Daily live-pair report request: CURRENT isomorphic aggregate vs previous weekday snapshot.\\\",\\\"attribute_count\\\":5,\\\"identity_keys\\\":[\\\"pastdue.live-pair-report-query/calendar-mode\\\",\\\"pastdue.live-pair-report-query/country-code\\\",\\\"pastdue.live-pair-report-query/selection-mode\\\",\\\"pastdue.live-pair-report-query/top-n\\\",\\\"pastdue.live-pair-report-query/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.monitor-block\\\",\\\"description\\\":\\\"Monitor Block — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":28,\\\"identity_keys\\\":[\\\"pastdue.monitor-block/country-code\\\",\\\"pastdue.monitor-block/language\\\",\\\"pastdue.monitor-block/scope-key\\\",\\\"pastdue.monitor-block/target-snapshot-date\\\",\\\"pastdue.monitor-block/template-version\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.monitor-block-query\\\",\\\"description\\\":\\\"Monitor Block Query — COMPATIBILITY ONLY: 3.2 long-text interface. Agent3.3 defaults to structured report/monitor facts. Full text transport and formatting are not repaired or certified by this metadata change.\\\",\\\"attribute_count\\\":3,\\\"identity_keys\\\":[\\\"pastdue.monitor-block-query/calendar-mode\\\",\\\"pastdue.monitor-block-query/language\\\",\\\"pastdue.monitor-block-query/relative-change-threshold\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.monitor-fact\\\",\\\"description\\\":\\\"Monitor Fact — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":19,\\\"identity_keys\\\":[\\\"pastdue.monitor-fact/calendar-mode\\\",\\\"pastdue.monitor-fact/country-code\\\",\\\"pastdue.monitor-fact/target-snapshot-date\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.monitor-query\\\",\\\"description\\\":\\\"Monitor Query — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":2,\\\"identity_keys\\\":[\\\"pastdue.monitor-query/calendar-mode\\\",\\\"pastdue.monitor-query/relative-change-threshold\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.notification-recipient\\\",\\\"description\\\":\\\"PastDue Notification Recipient — Governed contacts used only to display recommended To and CC recipients; this chart does not send email.\\\",\\\"attribute_count\\\":14,\\\"identity_keys\\\":[\\\"pastdue.notification-recipient/country-code\\\",\\\"pastdue.notification-recipient/email\\\",\\\"pastdue.notification-recipient/recipient-type\\\",\\\"pastdue.notification-recipient/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.owner-current-risk\\\",\\\"description\\\":\\\"PastDue Current Owner Risk — Current-state owner distribution for high-risk or past-due PO lines; BUYER from past_due_detail_view.buyer_email, PRIMARY/MANAGER from past_due.vendor_master_mapping_view; not a historical causal attribution.\\\",\\\"attribute_count\\\":9,\\\"identity_keys\\\":[\\\"pastdue.owner-current-risk/country-code\\\",\\\"pastdue.owner-current-risk/owner-display\\\",\\\"pastdue.owner-current-risk/owner-role\\\",\\\"pastdue.owner-current-risk/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.report-block\\\",\\\"description\\\":\\\"Report Block — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":33,\\\"identity_keys\\\":[\\\"pastdue.report-block/block-id\\\",\\\"pastdue.report-block/template-version\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.report-block-query\\\",\\\"description\\\":\\\"Report Block Query — COMPATIBILITY ONLY: 3.2 long-text interface. Agent3.3 defaults to structured report/monitor facts. Full text transport and formatting are not repaired or certified by this metadata change.\\\",\\\"attribute_count\\\":8,\\\"identity_keys\\\":[\\\"pastdue.report-block-query/calendar-mode\\\",\\\"pastdue.report-block-query/country-code\\\",\\\"pastdue.report-block-query/language\\\",\\\"pastdue.report-block-query/previous-snapshot-date\\\",\\\"pastdue.report-block-query/selection-mode\\\",\\\"pastdue.report-block-query/target-snapshot-date\\\",\\\"pastdue.report-block-query/top-n\\\",\\\"pastdue.report-block-query/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.report-fact\\\",\\\"description\\\":\\\"Report Fact — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":51,\\\"identity_keys\\\":[\\\"pastdue.report-fact/calendar-mode\\\",\\\"pastdue.report-fact/country-code\\\",\\\"pastdue.report-fact/dimension\\\",\\\"pastdue.report-fact/eta-value\\\",\\\"pastdue.report-fact/previous-snapshot-date\\\",\\\"pastdue.report-fact/record-type\\\",\\\"pastdue.report-fact/row-kind\\\",\\\"pastdue.report-fact/scope-key\\\",\\\"pastdue.report-fact/target-snapshot-date\\\",\\\"pastdue.report-fact/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.report-query\\\",\\\"description\\\":\\\"Report Query — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":7,\\\"identity_keys\\\":[\\\"pastdue.report-query/calendar-mode\\\",\\\"pastdue.report-query/country-code\\\",\\\"pastdue.report-query/previous-snapshot-date\\\",\\\"pastdue.report-query/selection-mode\\\",\\\"pastdue.report-query/target-snapshot-date\\\",\\\"pastdue.report-query/top-n\\\",\\\"pastdue.report-query/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.report-v2-fact\\\",\\\"description\\\":\\\"Report V2 Fact — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":58,\\\"identity_keys\\\":[\\\"pastdue.report-v2-fact/dimension\\\",\\\"pastdue.report-v2-fact/eta-value\\\",\\\"pastdue.report-v2-fact/record-type\\\",\\\"pastdue.report-v2-fact/row-kind\\\",\\\"pastdue.report-v2-fact/scope-key\\\",\\\"pastdue.report-v2-fact/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.report-v2-query\\\",\\\"description\\\":\\\"Report V2 Query — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":9,\\\"identity_keys\\\":[\\\"pastdue.report-v2-query/calendar-mode\\\",\\\"pastdue.report-v2-query/country-code\\\",\\\"pastdue.report-v2-query/page-after-ordinal\\\",\\\"pastdue.report-v2-query/page-size\\\",\\\"pastdue.report-v2-query/previous-snapshot-date\\\",\\\"pastdue.report-v2-query/selection-mode\\\",\\\"pastdue.report-v2-query/target-snapshot-date\\\",\\\"pastdue.report-v2-query/top-n\\\",\\\"pastdue.report-v2-query/vendor-codes-json\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.vendor-contribution\\\",\\\"description\\\":\\\"PastDue Vendor Contribution — Vendor-level decomposition of the latest country past-due-ratio change.\\\",\\\"attribute_count\\\":20,\\\"identity_keys\\\":[\\\"pastdue.vendor-contribution/country-code\\\",\\\"pastdue.vendor-contribution/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.vendor-eta-code\\\",\\\"description\\\":\\\"PastDue Vendor ETA Code Contribution — ETA Code-level decomposition of a vendor's contribution to country past-due-ratio change.\\\",\\\"attribute_count\\\":14,\\\"identity_keys\\\":[\\\"pastdue.vendor-eta-code/country-code\\\",\\\"pastdue.vendor-eta-code/eta-code\\\",\\\"pastdue.vendor-eta-code/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.vendor-eta-source\\\",\\\"description\\\":\\\"PastDue Vendor ETA Source Contribution — ETA Source-level decomposition of a vendor's contribution to country past-due-ratio change.\\\",\\\"attribute_count\\\":14,\\\"identity_keys\\\":[\\\"pastdue.vendor-eta-source/country-code\\\",\\\"pastdue.vendor-eta-source/eta-source\\\",\\\"pastdue.vendor-eta-source/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.vendor-identity-fact\\\",\\\"description\\\":\\\"Vendor Identity Fact — Analysis contract; America/Los_Angeles (PST/PDT), fixed scope and verifiable facts.\\\",\\\"attribute_count\\\":20,\\\"identity_keys\\\":[\\\"pastdue.vendor-identity-fact/row-ordinal\\\",\\\"pastdue.vendor-identity-fact/scope-key\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.vendor-identity-query\\\",\\\"description\\\":\\\"Vendor Identity Query — Resolve exact Vendor names and numeric codes in batches against readable CURRENT detail. Trim/ASCII case-insensitive names; return all Country+code candidates, ambiguity and missing coverage. No fuzzy guessing or Vendor existence claim.\\\",\\\"attribute_count\\\":5,\\\"identity_keys\\\":[\\\"pastdue.vendor-identity-query/countries-json\\\",\\\"pastdue.vendor-identity-query/page-after-ordinal\\\",\\\"pastdue.vendor-identity-query/page-size\\\",\\\"pastdue.vendor-identity-query/vendor-codes-json\\\",\\\"pastdue.vendor-identity-query/vendor-names-json\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.vendor-master-mapping\\\",\\\"description\\\":\\\"PastDue Vendor Master Mapping — Current vendor DNA organization mapping (department / primary / manager) from past_due.vendor_master_mapping_view; not historical causal attribution. Distinguish countries by country-code.\\\",\\\"attribute_count\\\":6,\\\"identity_keys\\\":[\\\"pastdue.vendor-master-mapping/country-code\\\",\\\"pastdue.vendor-master-mapping/department-type\\\",\\\"pastdue.vendor-master-mapping/vendor-code\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.vendor-master-mapping-query\\\",\\\"description\\\":\\\"PastDue Vendor Master Mapping Query — Filter request over vendor_master_mapping_view. Empty-string filters mean no constraint on that dimension (Metabase-style optional filters).\\\",\\\"attribute_count\\\":4,\\\"identity_keys\\\":[\\\"pastdue.vendor-master-mapping-query/country-code\\\",\\\"pastdue.vendor-master-mapping-query/department-type-filter\\\",\\\"pastdue.vendor-master-mapping-query/master-manager-filter\\\",\\\"pastdue.vendor-master-mapping-query/master-primary-filter\\\"],\\\"thing\\\":true},{\\\"entity\\\":\\\"pastdue.vendor-master-mapping-rollup\\\",\\\"description\\\":\\\"PastDue Vendor Master Mapping Rollup — Country-level concentration of vendors by department / primary / manager from vendor_master_mapping_view.\\\",\\\"attribute_count\\\":6,\\\"identity_keys\\\":[\\\"pastdue.vendor-master-mapping-rollup/country-code\\\",\\\"pastdue.vendor-master-mapping-rollup/department-type\\\",\\\"pastdue.vendor-master-mapping-rollup/master-manager\\\",\\\"pastdue.vendor-master-mapping-rollup/master-primary\\\"],\\\"thing\\\":true}],\\\"version\\\":20}\"}],\"isError\":false}"}]
10:34:16 - 10:34:17

read_tool_result
Completed
{
  "reference": "sess-8lz3gzw71udxl8er:53",
  "offset": 0,
  "length": 24000
}
[
  {
    "type": "text",
    "text": "Tool result reference is unavailable in this Session."
  }
]
10:34:27

mcp__open_atlas_pastdue__search_attributes (mcp · open_atlas_pastdue)
Completed
{
  "query": "live pair monitor",
  "limit": 50
}
[{"type":"text","text":"{\"content\":[{\"type\":\"text\",\"text\":\"{\\\"query\\\":\\\"live pair monitor\\\",\\\"hits\\\":[{\\\"kind\\\":\\\"entity\\\",\\\"match\\\":\\\"entity\\\",\\\"label\\\":\\\"Live Pair Monitor Query\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-query\\\"},{\\\"kind\\\":\\\"entity\\\",\\\"match\\\":\\\"entity\\\",\\\"label\\\":\\\"Live Pair Monitor Fact\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Time Basis\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/time-basis\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Queried At Local\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/queried-at-local\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Data Status\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/data-status\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Business Status\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/business-status\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Countries\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-query/countries\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Country Code\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/country-code\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Calendar Mode\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/calendar-mode\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Calendar Mode\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-query/calendar-mode\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Target Open Count\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/target-open-count\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Previous Snapshot Date\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/previous-snapshot-date\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Previous Open Count\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/previous-open-count\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Target Past Due Count\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/target-past-due-count\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Target Past Due Ratio\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/target-past-due-ratio\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Previous Past Due Count\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/previous-past-due-count\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Previous Past Due Ratio\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/previous-past-due-ratio\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Relative Ratio Change\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/relative-ratio-change\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Percentage Point Change\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/percentage-point-change\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Relative Change Threshold\\\",\\\"entity\\\":\\\"pastdue.live-pair-monitor-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-query/relative-change-threshold\\\"}]}\"}],\"isError\":false}"}]
10:34:30 - 10:34:32

mcp__open_atlas_pastdue__search_attributes (mcp · open_atlas_pastdue)
Completed
{
  "query": "live pair report",
  "limit": 100
}
[{"type":"text","text":"{\"content\":[{\"type\":\"text\",\"text\":\"{\\\"query\\\":\\\"live pair report\\\",\\\"hits\\\":[{\\\"kind\\\":\\\"entity\\\",\\\"match\\\":\\\"entity\\\",\\\"label\\\":\\\"Live Pair Report Query\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-query\\\"},{\\\"kind\\\":\\\"entity\\\",\\\"match\\\":\\\"entity\\\",\\\"label\\\":\\\"Live Pair Report Fact\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Time Basis\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/time-basis\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Top N\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-query/top-n\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Rows\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-query/rows\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Row Kind\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/row-kind\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Eta Value\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/eta-value\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Scope Key\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/scope-key\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Net Change\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/net-change\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Required\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/required\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Dimension\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/dimension\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Record Type\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/record-type\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Row Ordinal\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/row-ordinal\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Vendor Code\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/vendor-code\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Vendor Name\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/vendor-name\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Vendor Code\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-query/vendor-code\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Country Code\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/country-code\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Counts Match\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/counts-match\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Display Rank\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/display-rank\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Scope Status\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/scope-status\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Target Total\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-total\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Country Code\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-query/country-code\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Calendar Mode\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/calendar-mode\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Calendar Mode\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-query/calendar-mode\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Decrease Total\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/decrease-total\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Increase Total\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/increase-total\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Metric Version\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/metric-version\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Previous Total\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-total\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Queried At Local\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/queried-at-local\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Selection Mode\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/selection-mode\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Selection Mode\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-query/selection-mode\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Target Open Count\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-open-count\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Other Bucket Count\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/other-bucket-count\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Business Timezone\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/business-timezone\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Contribution Rank\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/contribution-rank\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Past Due Count Change\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/past-due-count-change\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Previous Open Count\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-open-count\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Target Country Open\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-country-open\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Target Past Due Count\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-past-due-count\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Target Vendor Ratio\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-vendor-ratio\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Target Country Ratio\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-country-ratio\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Target Snapshot Date\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-snapshot-date\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Expected Bucket Count\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/expected-bucket-count\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Expected Record Count\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/expected-record-count\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Previous Country Open\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-country-open\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Previous Past Due Count\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-past-due-count\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Previous Vendor Ratio\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-vendor-ratio\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Selected Vendor Count\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/selected-vendor-count\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Target Expected Total\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-expected-total\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Previous Country Ratio\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-country-ratio\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Previous Snapshot Date\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-snapshot-date\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Previous Expected Total\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-expected-total\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Target Country Past Due Count\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-country-past-due-count\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Delta Country Contribution\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/delta-country-contribution\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Past Due Count Relative Change\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/past-due-count-relative-change\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Selected Positive Coverage\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/selected-positive-coverage\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Positive Contribution Share\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/positive-contribution-share\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Previous Country Past Due Count\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-country-past-due-count\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Target Country Contribution\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-country-contribution\\\"},{\\\"kind\\\":\\\"attribute\\\",\\\"match\\\":\\\"attribute\\\",\\\"label\\\":\\\"Previous Country Contribution\\\",\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-country-contribution\\\"}]}\"}],\"isError\":false}"}]
10:34:30 - 10:34:32

mcp__open_atlas_pastdue__list_attributes (mcp · open_atlas_pastdue)
Completed
{
  "entities": [
    "pastdue.live-pair-monitor-query",
    "pastdue.live-pair-monitor-fact",
    "pastdue.live-pair-report-query",
    "pastdue.live-pair-report-fact"
  ]
}
[{"type":"text","text":"{\"content\":[{\"type\":\"text\",\"text\":\"{\\\"attributes\\\":[{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/business-status\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"NORMAL / TRIGGERED / ZERO_BASELINE_INCREASE / NOT_EVALUABLE.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/calendar-mode\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 calendar-mode; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/country-code\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 country-code; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/data-status\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"OK / INSUFFICIENT / DATA_ERROR for live-vs-previous comparability.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/percentage-point-change\\\",\\\"type\\\":\\\"decimal\\\",\\\"description\\\":\\\"v3 percentage-point-change; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/previous-open-count\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 previous-open-count; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/previous-past-due-count\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 previous-past-due-count; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/previous-past-due-ratio\\\",\\\"type\\\":\\\"decimal\\\",\\\"description\\\":\\\"v3 previous-past-due-ratio; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/previous-snapshot-date\\\",\\\"type\\\":\\\"date\\\",\\\"description\\\":\\\"Resolved previous WEEKDAYS snapshot; not meaningful when INSUFFICIENT.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/queried-at-local\\\",\\\"type\\\":\\\"datetime\\\",\\\"description\\\":\\\"Live T capture time in America/Los_Angeles.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/relative-ratio-change\\\",\\\"type\\\":\\\"decimal\\\",\\\"description\\\":\\\"v3 relative-ratio-change; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/target-open-count\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 target-open-count; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/target-past-due-count\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 target-past-due-count; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/target-past-due-ratio\\\",\\\"type\\\":\\\"decimal\\\",\\\"description\\\":\\\"v3 target-past-due-ratio; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-fact/time-basis\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"Always LIVE_PAIR.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-query/calendar-mode\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 calendar-mode; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-query/relative-change-threshold\\\",\\\"type\\\":\\\"decimal\\\",\\\"description\\\":\\\"v3 relative-change-threshold; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/business-timezone\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 business-timezone; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/calendar-mode\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 calendar-mode; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/contribution-rank\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 contribution-rank; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/country-code\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 country-code; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/counts-match\\\",\\\"type\\\":\\\"boolean\\\",\\\"description\\\":\\\"v3 counts-match; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/decrease-total\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 decrease-total; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/delta-country-contribution\\\",\\\"type\\\":\\\"decimal\\\",\\\"description\\\":\\\"v3 delta-country-contribution; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/dimension\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 dimension; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/display-rank\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 display-rank; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/eta-value\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 eta-value; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/expected-bucket-count\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 expected-bucket-count; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/expected-record-count\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 expected-record-count; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/increase-total\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 increase-total; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/metric-version\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 metric-version; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/net-change\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 net-change; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/other-bucket-count\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 other-bucket-count; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/past-due-count-change\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 past-due-count-change; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/past-due-count-relative-change\\\",\\\"type\\\":\\\"decimal\\\",\\\"description\\\":\\\"v3 past-due-count-relative-change; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/positive-contribution-share\\\",\\\"type\\\":\\\"decimal\\\",\\\"description\\\":\\\"v3 positive-contribution-share; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-country-contribution\\\",\\\"type\\\":\\\"decimal\\\",\\\"description\\\":\\\"v3 previous-country-contribution; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-country-open\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 previous-country-open; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-country-past-due-count\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 previous-country-past-due-count; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-country-ratio\\\",\\\"type\\\":\\\"decimal\\\",\\\"description\\\":\\\"v3 previous-country-ratio; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-expected-total\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 previous-expected-total; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-open-count\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 previous-open-count; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-past-due-count\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 previous-past-due-count; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-snapshot-date\\\",\\\"type\\\":\\\"date\\\",\\\"description\\\":\\\"v3 previous-snapshot-date; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-total\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 previous-total; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/previous-vendor-ratio\\\",\\\"type\\\":\\\"decimal\\\",\\\"description\\\":\\\"v3 previous-vendor-ratio; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/queried-at-local\\\",\\\"type\\\":\\\"datetime\\\",\\\"description\\\":\\\"v3 queried-at-local; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/record-type\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 record-type; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/required\\\",\\\"type\\\":\\\"boolean\\\",\\\"description\\\":\\\"v3 required; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/row-kind\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 row-kind; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/row-ordinal\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 row-ordinal; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/scope-key\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 scope-key; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/scope-status\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 scope-status; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/selected-positive-coverage\\\",\\\"type\\\":\\\"decimal\\\",\\\"description\\\":\\\"v3 selected-positive-coverage; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/selected-vendor-count\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 selected-vendor-count; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/selection-mode\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 selection-mode; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-country-contribution\\\",\\\"type\\\":\\\"decimal\\\",\\\"description\\\":\\\"v3 target-country-contribution; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-country-open\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 target-country-open; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-country-past-due-count\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 target-country-past-due-count; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-country-ratio\\\",\\\"type\\\":\\\"decimal\\\",\\\"description\\\":\\\"v3 target-country-ratio; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-expected-total\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 target-expected-total; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-open-count\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 target-open-count; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-past-due-count\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 target-past-due-count; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-snapshot-date\\\",\\\"type\\\":\\\"date\\\",\\\"description\\\":\\\"v3 target-snapshot-date; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-total\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 target-total; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/target-vendor-ratio\\\",\\\"type\\\":\\\"decimal\\\",\\\"description\\\":\\\"v3 target-vendor-ratio; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/time-basis\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"Always LIVE_PAIR for this capability.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/vendor-code\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 vendor-code; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-fact\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-fact/vendor-name\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 vendor-name; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-query/calendar-mode\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 calendar-mode; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-query/country-code\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 country-code; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-query/selection-mode\\\",\\\"type\\\":\\\"string\\\",\\\"description\\\":\\\"v3 selection-mode; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-query/top-n\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 top-n; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-report-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-query/vendor-code\\\",\\\"type\\\":\\\"integer\\\",\\\"description\\\":\\\"v3 vendor-code; see shipped semantic contract. Identity is from actual result grouping.\\\"},{\\\"entity\\\":\\\"pastdue.live-pair-monitor-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-monitor-query/countries\\\",\\\"type\\\":\\\"join\\\",\\\"description\\\":\\\"→ pastdue.live-pair-monitor-fact\\\",\\\"limit\\\":{\\\"default\\\":200,\\\"max\\\":1000},\\\"order\\\":\\\"{:allowed [:pastdue.live-pair-monitor-fact/country-code :pastdue.live-pair-monitor-fact/previous-snapshot-date :pastdue.live-pair-monitor-fact/calendar-mode :pastdue.live-pair-monitor-fact/time-basis :pastdue.live-pair-monitor-fact/business-status :pastdue.live-pair-monitor-fact/data-status :pastdue.live-pair-monitor-fact/queried-at-local :pastdue.live-pair-monitor-fact/target-past-due-count :pastdue.live-pair-monitor-fact/previous-past-due-count :pastdue.live-pair-monitor-fact/target-open-count :pastdue.live-pair-monitor-fact/previous-open-count :pastdue.live-pair-monitor-fact/target-past-due-ratio :pastdue.live-pair-monitor-fact/previous-past-due-ratio :pastdue.live-pair-monitor-fact/relative-ratio-change :pastdue.live-pair-monitor-fact/percentage-point-change], :default [:pastdue.live-pair-monitor-fact/country-code :asc], :aliases {\\\\\\\"previous-past-due-count\\\\\\\" :pastdue.live-pair-monitor-fact/previous-past-due-count, \\\\\\\"previous-snapshot-date\\\\\\\" :pastdue.live-pair-monitor-fact/previous-snapshot-date, \\\\\\\"pastdue.live-pair-monitor-fact/business-status\\\\\\\" :pastdue.live-pair-monitor-fact/business-status, \\\\\\\"previous-open-count\\\\\\\" :pastdue.live-pair-monitor-fact/previous-open-count, \\\\\\\"percentage-point-change\\\\\\\" :pastdue.live-pair-monitor-fact/percentage-point-change, \\\\\\\"previous_past_due_count\\\\\\\" :pastdue.live-pair-monitor-fact/previous-past-due-count, \\\\\\\"relative-ratio-change\\\\\\\" :pastdue.live-pair-monitor-fact/relative-ratio-change, \\\\\\\"time_basis\\\\\\\" :pastdue.live-pair-monitor-fact/time-basis, \\\\\\\"queried_at_local\\\\\\\" :pastdue.live-pair-monitor-fact/queried-at-local, \\\\\\\"target-open-count\\\\\\\" :pastdue.live-pair-monitor-fact/target-open-count, \\\\\\\"previous_snapshot_date\\\\\\\" :pastdue.live-pair-monitor-fact/previous-snapshot-date, \\\\\\\"target-past-due-ratio\\\\\\\" :pastdue.live-pair-monitor-fact/target-past-due-ratio, \\\\\\\"pastdue.live-pair-monitor-fact/previous-open-count\\\\\\\" :pastdue.live-pair-monitor-fact/previous-open-count, \\\\\\\"calendar-mode\\\\\\\" :pastdue.live-pair-monitor-fact/calendar-mode, \\\\\\\"pastdue.live-pair-monitor-fact/target-open-count\\\\\\\" :pastdue.live-pair-monitor-fact/target-open-count, \\\\\\\"country_code\\\\\\\" :pastdue.live-pair-monitor-fact/country-code, \\\\\\\"data-status\\\\\\\" :pastdue.live-pair-monitor-fact/data-status, \\\\\\\"previous-past-due-ratio\\\\\\\" :pastdue.live-pair-monitor-fact/previous-past-due-ratio, \\\\\\\"target_past_due_count\\\\\\\" :pastdue.live-pair-monitor-fact/target-past-due-count, \\\\\\\"target_past_due_ratio\\\\\\\" :pastdue.live-pair-monitor-fact/target-past-due-ratio, \\\\\\\"pastdue.live-pair-monitor-fact/queried-at-local\\\\\\\" :pastdue.live-pair-monitor-fact/queried-at-local, \\\\\\\"data_status\\\\\\\" :pastdue.live-pair-monitor-fact/data-status, \\\\\\\"calendar_mode\\\\\\\" :pastdue.live-pair-monitor-fact/calendar-mode, \\\\\\\"target-past-due-count\\\\\\\" :pastdue.live-pair-monitor-fact/target-past-due-count, \\\\\\\"previous_open_count\\\\\\\" :pastdue.live-pair-monitor-fact/previous-open-count, \\\\\\\"target_open_count\\\\\\\" :pastdue.live-pair-monitor-fact/target-open-count, \\\\\\\"pastdue.live-pair-monitor-fact/relative-ratio-change\\\\\\\" :pastdue.live-pair-monitor-fact/relative-ratio-change, \\\\\\\"pastdue.live-pair-monitor-fact/previous-snapshot-date\\\\\\\" :pastdue.live-pair-monitor-fact/previous-snapshot-date, \\\\\\\"percentage_point_change\\\\\\\" :pastdue.live-pair-monitor-fact/percentage-point-change, \\\\\\\"pastdue.live-pair-monitor-fact/target-past-due-ratio\\\\\\\" :pastdue.live-pair-monitor-fact/target-past-due-ratio, \\\\\\\"pastdue.live-pair-monitor-fact/time-basis\\\\\\\" :pastdue.live-pair-monitor-fact/time-basis, \\\\\\\"pastdue.live-pair-monitor-fact/previous-past-due-ratio\\\\\\\" :pastdue.live-pair-monitor-fact/previous-past-due-ratio, \\\\\\\"relative_ratio_change\\\\\\\" :pastdue.live-pair-monitor-fact/relative-ratio-change, \\\\\\\"queried-at-local\\\\\\\" :pastdue.live-pair-monitor-fact/queried-at-local, \\\\\\\"business_status\\\\\\\" :pastdue.live-pair-monitor-fact/business-status, \\\\\\\"time-basis\\\\\\\" :pastdue.live-pair-monitor-fact/time-basis, \\\\\\\"pastdue.live-pair-monitor-fact/target-past-due-count\\\\\\\" :pastdue.live-pair-monitor-fact/target-past-due-count, \\\\\\\"pastdue.live-pair-monitor-fact/percentage-point-change\\\\\\\" :pastdue.live-pair-monitor-fact/percentage-point-change, \\\\\\\"pastdue.live-pair-monitor-fact/country-code\\\\\\\" :pastdue.live-pair-monitor-fact/country-code, \\\\\\\"previous_past_due_ratio\\\\\\\" :pastdue.live-pair-monitor-fact/previous-past-due-ratio, \\\\\\\"country-code\\\\\\\" :pastdue.live-pair-monitor-fact/country-code, \\\\\\\"pastdue.live-pair-monitor-fact/data-status\\\\\\\" :pastdue.live-pair-monitor-fact/data-status, \\\\\\\"pastdue.live-pair-monitor-fact/previous-past-due-count\\\\\\\" :pastdue.live-pair-monitor-fact/previous-past-due-count, \\\\\\\"pastdue.live-pair-monitor-fact/calendar-mode\\\\\\\" :pastdue.live-pair-monitor-fact/calendar-mode, \\\\\\\"business-status\\\\\\\" :pastdue.live-pair-monitor-fact/business-status}}\\\",\\\"required_inputs\\\":[\\\"pastdue.live-pair-monitor-query/calendar-mode\\\",\\\"pastdue.live-pair-monitor-query/relative-change-threshold\\\"]},{\\\"entity\\\":\\\"pastdue.live-pair-report-query\\\",\\\"attribute\\\":\\\"pastdue.live-pair-report-query/rows\\\",\\\"type\\\":\\\"join\\\",\\\"description\\\":\\\"→ pastdue.live-pair-report-fact\\\",\\\"limit\\\":{\\\"default\\\":1000,\\\"max\\\":1000},\\\"order\\\":\\\"{:allowed [:pastdue.live-pair-report-fact/scope-key :pastdue.live-pair-report-fact/record-type :pastdue.live-pair-report-fact/country-code :pastdue.live-pair-report-fact/vendor-code :pastdue.live-pair-report-fact/target-snapshot-date :pastdue.live-pair-report-fact/previous-snapshot-date :pastdue.live-pair-report-fact/calendar-mode :pastdue.live-pair-report-fact/vendor-name :pastdue.live-pair-report-fact/dimension :pastdue.live-pair-report-fact/eta-value :pastdue.live-pair-report-fact/row-kind :pastdue.live-pair-report-fact/scope-status :pastdue.live-pair-report-fact/metric-version :pastdue.live-pair-report-fact/selection-mode :pastdue.live-pair-report-fact/target-past-due-count :pastdue.live-pair-report-fact/previous-past-due-count :pastdue.live-pair-report-fact/past-due-count-change :pastdue.live-pair-report-fact/target-open-count :pastdue.live-pair-report-fact/previous-open-count :pastdue.live-pair-report-fact/target-country-open :pastdue.live-pair-report-fact/previous-country-open :pastdue.live-pair-report-fact/contribution-rank :pastdue.live-pair-report-fact/selected-vendor-count :pastdue.live-pair-report-fact/target-vendor-ratio :pastdue.live-pair-report-fact/previous-vendor-ratio :pastdue.live-pair-report-fact/target-country-contribution :pastdue.live-pair-report-fact/previous-country-contribution :pastdue.live-pair-report-fact/delta-country-contribution :pastdue.live-pair-report-fact/positive-contribution-share :pastdue.live-pair-report-fact/selected-positive-coverage :pastdue.live-pair-report-fact/display-rank :pastdue.live-pair-report-fact/expected-bucket-count :pastdue.live-pair-report-fact/other-bucket-count :pastdue.live-pair-report-fact/increase-total :pastdue.live-pair-report-fact/decrease-total :pastdue.live-pair-report-fact/net-change :pastdue.live-pair-report-fact/previous-total :pastdue.live-pair-report-fact/target-total :pastdue.live-pair-report-fact/previous-expected-total :pastdue.live-pair-report-fact/target-expected-total :pastdue.live-pair-report-fact/expected-record-count :pastdue.live-pair-report-fact/row-ordinal :pastdue.live-pair-report-fact/counts-match :pastdue.live-pair-report-fact/required :pastdue.live-pair-report-fact/past-due-count-relative-change :pastdue.live-pair-report-fact/business-timezone :pastdue.live-pair-report-fact/queried-at-local :pastdue.live-pair-report-fact/target-country-past-due-count :pastdue.live-pair-report-fact/previous-country-past-due-count :pastdue.live-pair-report-fact/target-country-ratio :pastdue.live-pair-report-fact/previous-country-ratio :pastdue.live-pair-report-fact/time-basis], :default [:pastdue.live-pair-report-fact/row-ordinal :asc], :aliases {\\\\\\\"contribution-rank\\\\\\\" :pastdue.live-pair-report-fact/contribution-rank, \\\\\\\"display-rank\\\\\\\" :pastdue.live-pair-report-fact/display-rank, \\\\\\\"previous-past-due-count\\\\\\\" :pastdue.live-pair-report-fact/previous-past-due-count, \\\\\\\"expected_record_count\\\\\\\" :pastdue.live-pair-report-fact/expected-record-count, \\\\\\\"previous-snapshot-date\\\\\\\" :pastdue.live-pair-report-fact/previous-snapshot-date, \\\\\\\"pastdue.live-pair-report-fact/other-bucket-count\\\\\\\" :pastdue.live-pair-report-fact/other-bucket-count, \\\\\\\"target-country-ratio\\\\\\\" :pastdue.live-pair-report-fact/target-country-ratio, \\\\\\\"expected_bucket_count\\\\\\\" :pastdue.live-pair-report-fact/expected-bucket-count, \\\\\\\"previous-open-count\\\\\\\" :pastdue.live-pair-report-fact/previous-open-count, \\\\\\\"target_country_contribution\\\\\\\" :pastdue.live-pair-report-fact/target-country-contribution, \\\\\\\"previous_vendor_ratio\\\\\\\" :pastdue.live-pair-report-fact/previous-vendor-ratio, \\\\\\\"pastdue.live-pair-report-fact/target-country-open\\\\\\\" :pastdue.live-pair-report-fact/target-country-open, \\\\\\\"pastdue.live-pair-report-fact/previous-country-ratio\\\\\\\" :pastdue.live-pair-report-fact/previous-country-ratio, \\\\\\\"previous_past_due_count\\\\\\\" :pastdue.live-pair-report-fact/previous-past-due-count, \\\\\\\"previous_total\\\\\\\" :pastdue.live-pair-report-fact/previous-total, \\\\\\\"counts_match\\\\\\\" :pastdue.live-pair-report-fact/counts-match, \\\\\\\"target-vendor-ratio\\\\\\\" :pastdue.live-pair-report-fact/target-vendor-ratio, \\\\\\\"target_snapshot_date\\\\\\\" :pastdue.live-pair-report-fact/target-snapshot-date, \\\\\\\"pastdue.live-pair-report-fact/target-snapshot-date\\\\\\\" :pastdue.live-pair-report-fact/target-snapshot-date, \\\\\\\"pastdue.live-pair-report-fact/previous-country-past-due-count\\\\\\\" :pastdue.live-pair-report-fact/previous-country-past-due-count, \\\\\\\"pastdue.live-pair-report-fact/display-rank\\\\\\\" :pastdue.live-pair-report-fact/display-rank, \\\\\\\"time_basis\\\\\\\" :pastdue.live-pair-report-fact/time-basis, \\\\\\\"other_bucket_count\\\\\\\" :pastdue.live-pair-report-fact/other-bucket-count, \\\\\\\"pastdue.live-pair-report-fact/previous-vendor-ratio\\\\\\\" :pastdue.live-pair-report-fact/previous-vendor-ratio, \\\\\\\"counts-match\\\\\\\" :pastdue.live-pair-report-fact/counts-match, \\\\\\\"expected-bucket-count\\\\\\\" :pastdue.live-pair-report-fact/expected-bucket-count, \\\\\\\"pastdue.live-pair-report-fact/selected-positive-coverage\\\\\\\" :pastdue.live-pair-report-fact/selected-positive-coverage, \\\\\\\"queried_at_local\\\\\\\" :pastdue.live-pair-report-fact/queried-at-local, \\\\\\\"pastdue.live-pair-report-fact/increase-total\\\\\\\" :pastdue.live-pair-report-fact/increase-total, \\\\\\\"target-open-count\\\\\\\" :pastdue.live-pair-report-fact/target-open-count, \\\\\\\"target-total\\\\\\\" :pastdue.live-pair-report-fact/target-total, \\\\\\\"vendor-name\\\\\\\" :pastdue.live-pair-report-fact/vendor-name, \\\\\\\"delta-country-contribution\\\\\\\" :pastdue.live-pair-report-fact/delta-country-contribution, \\\\\\\"vendor_name\\\\\\\" :pastdue.live-pair-report-fact/vendor-name, \\\\\\\"previous_snapshot_date\\\\\\\" :pastdue.live-pair-report-fact/previous-snapshot-date, \\\\\\\"selected-vendor-count\\\\\\\" :pastdue.live-pair-report-fact/selected-vendor-count, \\\\\\\"selected_positive_coverage\\\\\\\" :pastdue.live-pair-report-fact/selected-positive-coverage, \\\\\\\"selected-positive-coverage\\\\\\\" :pastdue.live-pair-report-fact/selected-positive-coverage, \\\\\\\"pastdue.live-pair-report-fact/record-type\\\\\\\" :pastdue.live-pair-report-fact/record-type, \\\\\\\"past-due-count-change\\\\\\\" :pastdue.live-pair-report-fact/past-due-count-change, \\\\\\\"pastdue.live-pair-report-fact/expected-record-count\\\\\\\" :pastdue.live-pair-report-fact/expected-record-count, \\\\\\\"pastdue.live-pair-report-fact/expected-bucket-count\\\\\\\" :pastdue.live-pair-report-fact/expected-bucket-count, \\\\\\\"pastdue.live-pair-report-fact/eta-value\\\\\\\" :pastdue.live-pair-report-fact/eta-value, \\\\\\\"pastdue.live-pair-report-fact/target-country-ratio\\\\\\\" :pastdue.live-pair-report-fact/target-country-ratio, \\\\\\\"calendar-mode\\\\\\\" :pastdue.live-pair-report-fact/calendar-mode, \\\\\\\"eta_value\\\\\\\" :pastdue.live-pair-report-fact/eta-value, \\\\\\\"previous_country_contribution\\\\\\\" :pastdue.live-pair-report-fact/previous-country-contribution, \\\\\\\"pastdue.live-pair-report-fact/metric-version\\\\\\\" :pastdue.live-pair-report-fact/metric-version, \\\\\\\"target-country-open\\\\\\\" :pastdue.live-pair-report-fact/target-country-open, \\\\\\\"scope_key\\\\\\\" :pastdue.live-pair-report-fact/scope-key, \\\\\\\"decrease_total\\\\\\\" :pastdue.live-pair-report-fact/decrease-total, \\\\\\\"vendor_code\\\\\\\" :pastdue.live-pair-report-fact/vendor-code, \\\\\\\"pastdue.live-pair-report-fact/previous-country-open\\\\\\\" :pastdue.live-pair-report-fact/previous-country-open, \\\\\\\"pastdue.live-pair-report-fact/scope-key\\\\\\\" :pastdue.live-pair-report-fact/scope-key, \\\\\\\"previous_expected_total\\\\\\\" :pastdue.live-pair-report-fact/previous-expected-total, \\\\\\\"pastdue.live-pair-report-fact/time-basis\\\\\\\" :pastdue.live-pair-report-fact/time-basis, \\\\\\\"net_change\\\\\\\" :pastdue.live-pair-report-fact/net-change, \\\\\\\"previous-country-ratio\\\\\\\" :pastdue.live-pair-report-fact/previous-country-ratio, \\\\\\\"pastdue.live-pair-report-fact/row-kind\\\\\\\" :pastdue.live-pair-report-fact/row-kind, \\\\\\\"country_code\\\\\\\" :pastdue.live-pair-report-fact/country-code, \\\\\\\"metric-version\\\\\\\" :pastdue.live-pair-report-fact/metric-version, \\\\\\\"pastdue.live-pair-report-fact/selection-mode\\\\\\\" :pastdue.live-pair-report-fact/selection-mode, \\\\\\\"increase-total\\\\\\\" :pastdue.live-pair-report-fact/increase-total, \\\\\\\"row_kind\\\\\\\" :pastdue.live-pair-report-fact/row-kind, \\\\\\\"pastdue.live-pair-report-fact/business-timezone\\\\\\\" :pastdue.live-pair-report-fact/business-timezone, \\\\\\\"positive-contribution-share\\\\\\\" :pastdue.live-pair-report-fact/positive-contribution-share, \\\\\\\"row_ordinal\\\\\\\" :pastdue.live-pair-report-fact/row-ordinal, \\\\\\\"pastdue.live-pair-report-fact/scope-status\\\\\\\" :pastdue.live-pair-report-fact/scope-status, \\\\\\\"scope_status\\\\\\\" :pastdue.live-pair-report-fact/scope-status, \\\\\\\"pastdue.live-pair-report-fact/queried-at-local\\\\\\\" :pastdue.live-pair-report-fact/queried-at-local, \\\\\\\"target_past_due_count\\\\\\\" :pastdue.live-pair-report-fact/target-past-due-count, \\\\\\\"expected-record-count\\\\\\\" :pastdue.live-pair-report-fact/expected-record-count, \\\\\\\"pastdue.live-pair-report-fact/target-country-contribution\\\\\\\" :pastdue.live-pair-report-fact/target-country-contribution, \\\\\\\"display_rank\\\\\\\" :pastdue.live-pair-report-fact/display-rank, \\\\\\\"previous-country-open\\\\\\\" :pastdue.live-pair-report-fact/previous-country-open, \\\\\\\"target_expected_total\\\\\\\" :pastdue.live-pair-report-fact/target-expected-total, \\\\\\\"row-kind\\\\\\\" :pastdue.live-pair-report-fact/row-kind, \\\\\\\"metric_version\\\\\\\" :pastdue.live-pair-report-fact/metric-version, \\\\\\\"pastdue.live-pair-report-fact/country-code\\\\\\\" :pastdue.live-pair-report-fact/country-code, \\\\\\\"eta-value\\\\\\\" :pastdue.live-pair-report-fact/eta-value, \\\\\\\"pastdue.live-pair-report-fact/target-total\\\\\\\" :pastdue.live-pair-report-fact/target-total, \\\\\\\"pastdue.live-pair-report-fact/decrease-total\\\\\\\" :pastdue.live-pair-report-fact/decrease-total, \\\\\\\"pastdue.live-pair-report-fact/past-due-count-relative-change\\\\\\\" :pastdue.live-pair-report-fact/past-due-count-relative-change, \\\\\\\"business-timezone\\\\\\\" :pastdue.live-pair-report-fact/business-timezone, \\\\\\\"previous-vendor-ratio\\\\\\\" :pastdue.live-pair-report-fact/previous-vendor-ratio, \\\\\\\"target_country_ratio\\\\\\\" :pastdue.live-pair-report-fact/target-country-ratio, \\\\\\\"target_country_past_due_count\\\\\\\" :pastdue.live-pair-report-fact/target-country-past-due-count, \\\\\\\"calendar_mode\\\\\\\" :pastdue.live-pair-report-fact/calendar-mode, \\\\\\\"target-past-due-count\\\\\\\" :pastdue.live-pair-report-fact/target-past-due-count, \\\\\\\"previous_open_count\\\\\\\" :pastdue.live-pair-report-fact/previous-open-count, \\\\\\\"target_open_count\\\\\\\" :pastdue.live-pair-report-fact/target-open-count, \\\\\\\"pastdue.live-pair-report-fact/delta-country-contribution\\\\\\\" :pastdue.live-pair-report-fact/delta-country-contribution, \\\\\\\"scope-key\\\\\\\" :pastdue.live-pair-report-fact/scope-key, \\\\\\\"previous-total\\\\\\\" :pastdue.live-pair-report-fact/previous-total, \\\\\\\"pastdue.live-pair-report-fact/required\\\\\\\" :pastdue.live-pair-report-fact/required, \\\\\\\"decrease-total\\\\\\\" :pastdue.live-pair-report-fact/decrease-total, \\\\\\\"past_due_count_relative_change\\\\\\\" :pastdue.live-pair-report-fact/past-due-count-relative-change, \\\\\\\"pastdue.live-pair-report-fact/calendar-mode\\\\\\\" :pastdue.live-pair-report-fact/calendar-mode, \\\\\\\"previous-expected-total\\\\\\\" :pastdue.live-pair-report-fact/previous-expected-total, \\\\\\\"business_timezone\\\\\\\" :pastdue.live-pair-report-fact/business-timezone, \\\\\\\"target-snapshot-date\\\\\\\" :pastdue.live-pair-report-fact/target-snapshot-date, \\\\\\\"record-type\\\\\\\" :pastdue.live-pair-report-fact/record-type, \\\\\\\"required\\\\\\\" :pastdue.live-pair-report-fact/required, \\\\\\\"pastdue.live-pair-report-fact/previous-expected-total\\\\\\\" :pastdue.live-pair-report-fact/previous-expected-total, \\\\\\\"pastdue.live-pair-report-fact/row-ordinal\\\\\\\" :pastdue.live-pair-report-fact/row-ordinal, \\\\\\\"past_due_count_change\\\\\\\" :pastdue.live-pair-report-fact/past-due-count-change, \\\\\\\"selection-mode\\\\\\\" :pastdue.live-pair-report-fact/selection-mode, \\\\\\\"previous-country-past-due-count\\\\\\\" :pastdue.live-pair-report-fact/previous-country-past-due-count, \\\\\\\"target_vendor_ratio\\\\\\\" :pastdue.live-pair-report-fact/target-vendor-ratio, \\\\\\\"pastdue.live-pair-report-fact/previous-past-due-count\\\\\\\" :pastdue.live-pair-report-fact/previous-past-due-count, \\\\\\\"past-due-count-relative-change\\\\\\\" :pastdue.live-pair-report-fact/past-due-count-relative-change, \\\\\\\"selected_vendor_count\\\\\\\" :pastdue.live-pair-report-fact/selected-vendor-count, \\\\\\\"target-country-past-due-count\\\\\\\" :pastdue.live-pair-report-fact/target-country-past-due-count, \\\\\\\"scope-status\\\\\\\" :pastdue.live-pair-report-fact/scope-status, \\\\\\\"target_country_open\\\\\\\" :pastdue.live-pair-report-fact/target-country-open, \\\\\\\"pastdue.live-pair-report-fact/target-vendor-ratio\\\\\\\" :pastdue.live-pair-report-fact/target-vendor-ratio, \\\\\\\"pastdue.live-pair-report-fact/previous-country-contribution\\\\\\\" :pastdue.live-pair-report-fact/previous-country-contribution, \\\\\\\"previous-country-contribution\\\\\\\" :pastdue.live-pair-report-fact/previous-country-contribution, \\\\\\\"previous_country_open\\\\\\\" :pastdue.live-pair-report-fact/previous-country-open, \\\\\\\"pastdue.live-pair-report-fact/vendor-code\\\\\\\" :pastdue.live-pair-report-fact/vendor-code, \\\\\\\"row-ordinal\\\\\\\" :pastdue.live-pair-report-fact/row-ordinal, \\\\\\\"pastdue.live-pair-report-fact/target-open-count\\\\\\\" :pastdue.live-pair-report-fact/target-open-count, \\\\\\\"positive_contribution_share\\\\\\\" :pastdue.live-pair-report-fact/positive-contribution-share, \\\\\\\"other-bucket-count\\\\\\\" :pastdue.live-pair-report-fact/other-bucket-count, \\\\\\\"queried-at-local\\\\\\\" :pastdue.live-pair-report-fact/queried-at-local, \\\\\\\"previous_country_ratio\\\\\\\" :pastdue.live-pair-report-fact/previous-country-ratio, \\\\\\\"pastdue.live-pair-report-fact/vendor-name\\\\\\\" :pastdue.live-pair-report-fact/vendor-name, \\\\\\\"increase_total\\\\\\\" :pastdue.live-pair-report-fact/increase-total, \\\\\\\"time-basis\\\\\\\" :pastdue.live-pair-report-fact/time-basis, \\\\\\\"pastdue.live-pair-report-fact/target-country-past-due-count\\\\\\\" :pastdue.live-pair-report-fact/target-country-past-due-count, \\\\\\\"delta_country_contribution\\\\\\\" :pastdue.live-pair-report-fact/delta-country-contribution, \\\\\\\"selection_mode\\\\\\\" :pastdue.live-pair-report-fact/selection-mode, \\\\\\\"target-expected-total\\\\\\\" :pastdue.live-pair-report-fact/target-expected-total, \\\\\\\"pastdue.live-pair-report-fact/counts-match\\\\\\\" :pastdue.live-pair-report-fact/counts-match, \\\\\\\"vendor-code\\\\\\\" :pastdue.live-pair-report-fact/vendor-code, \\\\\\\"pastdue.live-pair-report-fact/previous-open-count\\\\\\\" :pastdue.live-pair-report-fact/previous-open-count, \\\\\\\"target-country-contribution\\\\\\\" :pastdue.live-pair-report-fact/target-country-contribution, \\\\\\\"country-code\\\\\\\" :pastdue.live-pair-report-fact/country-code, \\\\\\\"dimension\\\\\\\" :pastdue.live-pair-report-fact/dimension, \\\\\\\"net-change\\\\\\\" :pastdue.live-pair-report-fact/net-change, \\\\\\\"target_total\\\\\\\" :pastdue.live-pair-report-fact/target-total, \\\\\\\"pastdue.live-pair-report-fact/contribution-rank\\\\\\\" :pastdue.live-pair-report-fact/contribution-rank, \\\\\\\"record_type\\\\\\\" :pastdue.live-pair-report-fact/record-type, \\\\\\\"pastdue.live-pair-report-fact/net-change\\\\\\\" :pastdue.live-pair-report-fact/net-change, \\\\\\\"pastdue.live-pair-report-fact/target-expected-total\\\\\\\" :pastdue.live-pair-report-fact/target-expected-total, \\\\\\\"pastdue.live-pair-report-fact/previous-total\\\\\\\" :pastdue.live-pair-report-fact/previous-total, \\\\\\\"pastdue.live-pair-report-fact/target-past-due-count\\\\\\\" :pastdue.live-pair-report-fact/target-past-due-count, \\\\\\\"pastdue.live-pair-report-fact/selected-vendor-count\\\\\\\" :pastdue.live-pair-report-fact/selected-vendor-count, \\\\\\\"pastdue.live-pair-report-fact/past-due-count-change\\\\\\\" :pastdue.live-pair-report-fact/past-due-count-change, \\\\\\\"pastdue.live-pair-report-fact/previous-snapshot-date\\\\\\\" :pastdue.live-pair-report-fact/previous-snapshot-date, \\\\\\\"pastdue.live-pair-report-fact/positive-contribution-share\\\\\\\" :pastdue.live-pair-report-fact/positive-contribution-share, \\\\\\\"previous_country_past_due_count\\\\\\\" :pastdue.live-pair-report-fact/previous-country-past-due-count, \\\\\\\"contribution_rank\\\\\\\" :pastdue.live-pair-report-fact/contribution-rank, \\\\\\\"pastdue.live-pair-report-fact/dimension\\\\\\\" :pastdue.live-pair-report-fact/dimension}}\\\",\\\"required_inputs\\\":[\\\"pastdue.live-pair-report-query/country-code\\\",\\\"pastdue.live-pair-report-query/calendar-mode\\\",\\\"pastdue.live-pair-report-query/selection-mode\\\",\\\"pastdue.live-pair-report-query/top-n\\\",\\\"pastdue.live-pair-report-query/vendor-code\\\"]}]}\"}],\"isError\":false}"}]
10:34:34 - 10:34:35

mcp__open_atlas_pastdue__execute_eql (mcp · open_atlas_pastdue)
Completed
{
  "query": "{:entity {:pastdue.live-pair-monitor-query/calendar-mode \"WEEKDAYS\" :pastdue.live-pair-monitor-query/relative-change-threshold 0.1} :query [{:pastdue.live-pair-monitor-query/countries [:pastdue.live-pair-monitor-fact/country-code :pastdue.live-pair-monitor-fact/previous-snapshot-date :pastdue.live-pair-monitor-fact/calendar-mode :pastdue.live-pair-monitor-fact/time-basis :pastdue.live-pair-monitor-fact/queried-at-local :pastdue.live-pair-monitor-fact/business-status :pastdue.live-pair-monitor-fact/data-status :pastdue.live-pair-monitor-fact/target-past-due-count :pastdue.live-pair-monitor-fact/previous-past-due-count :pastdue.live-pair-monitor-fact/target-open-count :pastdue.live-pair-monitor-fact/previous-open-count :pastdue.live-pair-monitor-fact/target-past-due-ratio :pastdue.live-pair-monitor-fact/previous-past-due-ratio :pastdue.live-pair-monitor-fact/relative-ratio-change :pastdue.live-pair-monitor-fact/percentage-point-change]}]}",
  "retain_result": true,
  "explain": false
}
[{"type":"text","text":"{\"content\":[{\"type\":\"text\",\"text\":\"{:error {:error \\\"the query was refused\\\", :findings [{:path [:query], :env/version 20, :error/statement-status nil, :severity :error, :code :engine.execution/failed, :error/category :source, :studio/recent-id \\\"ba3b20ce-8389-4a29-a021-930ae05670c3\\\", :message \\\"source execution failed\\\"}]}}\"}],\"isError\":true}"}]
10:34:39 - 10:34:40
[测试] Past Due 报告
状态：无法完成。 我尝试按测试流程读取美国和加拿大的 LIVE_PAIR 数据（实时明细与上一工作日快照比较），但 Atlas 查询失败，返回错误：source execution failed。

因此无法验证国家指标、实际预警状态或 Vendor 分析；这不代表 Past Due 为零，也不能判断测试流程已完成。由于未取得有效数据，未继续生成报告。

---

**Grok Build**

实体已上线（version 20），但 monitor 的 SQL 在源端执行失败。按 systematic-debugging 查 SQL 根因。

根因判断：monitor SQL 用了 **相关子查询**（`country_pair` 里按 Country 再扫 daily），在 ClickHouse 22.8/JDBC 上很容易变成 `source execution failed`。现有 monitor 用的是窗口函数，没有相关子查询。正在按同一模式重写。

## 结论

**图已发布成功**（`env/version=20`，live-pair 实体都能搜到）。  
失败点在 **monitor 的 SQL 源端执行**，不是 Skill 路由问题。Agent 停下来报失败是对的。

## 根因

旧 monitor SQL 在 `country_pair` 里对每个 Country 做了 **相关子查询**（再扫 `vendor_past_due_daily`）。在 ClickHouse 22.8 + Atlas JDBC 上，这类写法常变成笼统的 `source execution failed`（往往看不到具体 CH cause）。

你们现网可用的旧 monitor 用的是 **窗口函数**（`row_number`），没有相关子查询。

## 已修

已把 live-pair monitor SQL 改成同一窗口模式，并重新生成了 `atlas/charts/pastdue.edn`；本地 `validate_bundle` 仍 PASS。

## 请你再手动做一次

1. **重新发布** 更新后的 `pastdue.edn`（只改了 monitor 绑定 SQL；report 实体可一并带上）  
2. 再跑同一条 monitor EQL（或「开始测试」）  
3. 若 monitor 过了、report 再挂，把 report 的 `source execution failed` 原文贴回来（最好带 `studio/recent-id`）

快速自测 EQL：

```clojure
{:entity {:pastdue.live-pair-monitor-query/calendar-mode "WEEKDAYS"
          :pastdue.live-pair-monitor-query/relative-change-threshold 0.1}
 :query [{:pastdue.live-pair-monitor-query/countries
          [:pastdue.live-pair-monitor-fact/country-code
           :pastdue.live-pair-monitor-fact/previous-snapshot-date
           :pastdue.live-pair-monitor-fact/time-basis
           :pastdue.live-pair-monitor-fact/business-status
           :pastdue.live-pair-monitor-fact/data-status
           :pastdue.live-pair-monitor-fact/target-past-due-count
           :pastdue.live-pair-monitor-fact/previous-past-due-count]}]}
```

期望：有 US/CA 行，`time-basis=LIVE_PAIR`，`previous-snapshot-date` 为上一个工作日。

---

**User**

用这个自测 eql  报错
{:causes
 [{:type "clojure.lang.ExceptionInfo",
   :message "source execution failed",
   :category ":source",
   :code ":engine.execution/failed"}],
 :sources
 [{:resolver-id "pastdue_v3_live_pair_monitor_query_countries",
   :source-type "sql",
   :source-ref "past-due-ck",
   :stage :query,
   :category :source,
   :causes
   [{:type "java.sql.BatchUpdateException",
     :message
     "Code: 62. DB::Exception: Syntax error: failed at position 3710 ('ORDER') (line 70, col 46): ORDER BY country_code ASC LIMIT 200. Expected one of: token, Comma, Arrow, Dot, UUID, DoubleColon, MOD, DIV, NOT, BETWEEN, LIKE, ILIKE, NOT LIKE, NOT ILIKE, IN, NOT IN, GLOBAL IN, GLOBAL NOT IN, IS, AND, OR, QuestionMark, alias, AS, LIMIT, OFFSET, SETTINGS, UNION, EXCEPT, INTERSECT, INTO OUTFILE, FORMAT, end of query. (SYNTAX_ERROR) (version 22.8.21.38 (official build))\n",
     :sql-state "07000", 
     :vendor-code 62}]}]}

---

**Grok Build**

根因很明确：Atlas 会再追加 `ORDER BY ... LIMIT`，我们的 SQL 末尾已有 `ORDER BY country_code`，拼成双重 ORDER 触发 Code 62。正在去掉绑定 SQL 里的尾部 ORDER BY。

**根因：** Atlas 会自动追加 `ORDER BY country_code ASC LIMIT 200`，绑定 SQL 末尾又写了 `ORDER BY country_code` → 双重 ORDER → ClickHouse Code 62。

**已修：** 去掉 monitor 查询末尾的 `ORDER BY`（窗口函数里的 `ORDER BY` 保留）。`pastdue.edn` 已重生，validate PASS。

请再发布这份 `atlas/charts/pastdue.edn`，然后重跑同一条自测 EQL。排序仍由 resolver 的 `:sort` 负责。

---

**User**

The query failed
Review the message below. Keep any unsaved edits before refreshing; share the request reference if you need help.

Server sent unreadable EDN: No reader function for tag object.

Request reference: ec7cefa2-b01d-4ae7-9b24-c708d8c52e2a

---

**Grok Build**

这是结果序列化问题（`#object`），不是 SQL 语法错误。正在对照现有可用查询，查哪些返回类型会触发。

根因与已知问题一致：Studio 用 `pr-str` 输出，`now('America/Los_Angeles')` 常变成 Java `Instant`/`OffsetDateTime` → `#object[...]`，前端 EDN 读不了。正在把 capture 时间改成无时区的普通 `DateTime`。

## 原因

这是 **Studio 前端读 EDN 失败**，不一定是 SQL 又挂了。

Studio 用 `pr-str` 序列化结果；`now('America/Los_Angeles')` 常变成 Java `Instant` / `OffsetDateTime`，打成 `#object[...]`，前端 EDN reader 不认 → `No reader function for tag object`。  
（仓库里 `REPORT_SORT_REV8_FIX.md` 记过同类问题。）

## 已改

`queried-at-local` 改为：

`toDateTime(formatDateTime(now('America/Los_Angeles'), '%Y-%m-%d %H:%M:%S'))`

保留 LA 墙钟时间，但变成 **无时区 DateTime**，避免 `#object`。monitor / report 都改了，`pastdue.edn` 已重生。

## 请你

1. 再发布这份 `atlas/charts/pastdue.edn`  
2. Studio 重跑自测 EQL  

若仍报 tag object：用 **Agent MCP `execute_eql`**（数据面有 `wire-value`）再测——那条路径和 Studio 不一样。把新的 request reference 发我即可。

---

**User**

The query failed
Review the message below. Keep any unsaved edits before refreshing; share the request reference if you need help.

Server sent unreadable EDN: No reader function for tag object.

Request reference: 95830151-8a76-4587-9fcf-f3a916305cd5

---

**Grok Build**

同一错误仍在，说明 `#object` 不只来自 `queried-at-local`。先定位 monitor 结果里还有哪些字段会变成 Java DateTime。

根因更清楚了：`LocalDate` / `LocalDateTime` 经 Studio `pr-str` 都会变成 `#object`，`CAPTURE_LOCAL` 仍是 DateTime，拦不住。接着改 live-pair 的时间字段为字符串输出，并给出可立刻验证的无日期 EQL。

## 根因（已坐实）

上次改的 `toDateTime(...)` **不够**。Studio `/api/pathom` 用 `pr-str`，这些类型都会打成 `#object[...]`：

| 字段 | Java 类型 |
|------|-----------|
| `previous-snapshot-date` | `LocalDate` |
| `queried-at-local`（含 naive DateTime） | `LocalDateTime` / `Instant` |

所以只修 capture 时间仍会挂。这是已知 Studio 路径问题（见 `REPORT_SORT_REV8_FIX.md`），不是 SQL 又炸了。

## 已改（live-pair 专用）

`previous-snapshot-date` / `queried-at-local`（及 report 的 `target-snapshot-date`）改为 **ISO 字符串** 输出与属性类型；`pastdue.edn` 已重生并通过校验。

## 请你

1. **再发布** 当前 `atlas/charts/pastdue.edn`
2. 用完整投影重跑 monitor

发布前若要确认 SQL 本身没问题，可用无日期探针（对已发布图也有效）：

```clojure
{:entity {:pastdue.live-pair-monitor-query/calendar-mode "WEEKDAYS"
          :pastdue.live-pair-monitor-query/relative-change-threshold 0.10}
 :query [{:pastdue.live-pair-monitor-query/countries
          [:pastdue.live-pair-monitor-fact/country-code
           :pastdue.live-pair-monitor-fact/calendar-mode
           :pastdue.live-pair-monitor-fact/time-basis
           :pastdue.live-pair-monitor-fact/business-status
           :pastdue.live-pair-monitor-fact/data-status
           :pastdue.live-pair-monitor-fact/target-past-due-count
           :pastdue.live-pair-monitor-fact/previous-past-due-count
           :pastdue.live-pair-monitor-fact/target-open-count
           :pastdue.live-pair-monitor-fact/previous-open-count]}]}
```

无日期可读、完整投影仍 `#object` → 确认是序列化；发布字符串版后完整投影应可读。新的 request reference 发我即可。

---

**User**

为什么 之前没问题 是你改出的问题嘛

---

**Grok Build**

**不完全是“改坏了原来能用的东西”，但确实是这次 live-pair 撞上了 Studio 的老坑。**

分两层说：

1. **`#object` 不是这次才发明的 bug**  
   仓库里 `REPORT_SORT_REV8_FIX.md` 已经记过：Studio `/api/pathom` 用 `pr-str`，Java 的 `LocalDate` / `Instant` 等会打成 `#object[...]`，前端 EDN reader 读不了。以前做 report-v2 验收时，Studio 也是靠**故意不投影日期字段**才过的；数据面 MCP 另有 `wire-value`，两条路本来就不一样。

2. **这次为什么“以前没感觉到、现在有了”**  
   - **Live-pair monitor 是新能力**：一上来就返回 `previous-snapshot-date`（Date）和 `queried-at-local`（`now(tz)` → DateTime）。  
   - **更早的失败是 SQL**（相关子查询、双重 `ORDER BY`）。那些修完之后查询开始真正出结果，Studio 才走到序列化这一步——于是从“源执行失败”变成 “`#object`”。  
   - 所以：**不是把旧 monitor 改坏了**；是新接口带着日期/时间字段走进了 Studio 一直有问题的那条输出路径。把时间改成字符串，是为了让 Studio 自测也能读完整投影，不是在修“你以前能用的旧查询被我改挂了”。

**简短结论**：平台侧 Studio 读日期一直不稳；我们这边是新 live-pair 输出了 Date/DateTime，才让这个问题暴露出来。SQL 那几轮才是我们引入并已修的问题；`#object` 是暴露，不是把原先好用的同一条查询改坏。

---

**User**

你之前对edn的修改 对这个agent 整体又影响嘛

---

**Grok Build**

先核对 live-pair 改动实际动到了哪些实体/属性，以及 Agent Skill 是否依赖日期类型。

**对 Agent 整体影响很小，而且可控。**

## 改动范围

字符串化 **只动了 4 个 live-pair 实体/属性**，旧能力没动：

| 属性 | live-pair（新） | 旧 monitor / report / report-v2 |
|------|-----------------|----------------------------------|
| `previous-snapshot-date` 等 | `:string` | 仍是 `:date` / `:datetime` |

其它 ~40 个 resolver、历史 PAIR、explore、current 的类型与 SQL **未改**。

## 对 Agent 行为意味着什么

- **日常默认路径会变**：Skill/`policy.edn` 已把 daily 指到 live-pair。发布后 Agent 走新实体，不再走旧 completed-pair 当日报。这是功能切换，不是误伤旧接口。
- **读字段方式几乎不变**：Skill 本来就把日期当 `YYYY-MM-DD` / 展示文案用；类型从 date→string 对 LLM 解析几乎无感。
- **旧查询仍可用**：用户给明确历史日期时，仍走原来的 report/monitor（类型照旧）。
- **未发布则无运行时影响**：本地 `pastdue.edn` 改了，Studio/线上 Agent 仍读已发布图，直到你发布。

## 需要注意的一点

同一图里会出现「旧 fact 是 date、live-pair fact 是 string」——**只发生在不同实体上**，不会混在同一行。Agent 按实体名取字段，不会因为类型不一致串台。

**结论**：edn 修改是 **加能力 + 收窄到 live-pair 的序列化兼容**，不是全图重构；旧路径契约保持原样。

