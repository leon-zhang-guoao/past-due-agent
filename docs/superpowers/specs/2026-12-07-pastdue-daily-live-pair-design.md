# PastDue — Daily Report Live Pair (CURRENT vs Previous Weekday)

**Date:** 2026-12-07  
**Status:** Approved — implementation plan next  
**Depends on:** `skill/pastdue-analysis` (metric 3.1 / report layout); Atlas pastdue graph; NiFi daily snapshot into `past_due.vendor_past_due_daily`  
**Atlas build process:** `skill/semalith-graph-builder` (Builder MCP; prefer repo generator + deploy when the graph is code-built)  
**Approach:** Atlas-native live-pair report (option 1) — server computes T from detail_view (snapshot-isomorphic read) and P from previous weekday snapshot; Skill/Prompt switch DAILY/TEST/manual defaults

## 1. Problem

The scheduled daily report compares two **completed** weekday snapshots
(latest eligible T vs nearest previous P under `PREVIOUS_AVAILABLE` /
WEEKDAYS). Operators experience this as “yesterday vs day before,” which lags
intraday reality.

The product need is:

- **Target (T):** current readable detail at run time  
- **Previous (P):** previous eligible **weekday** snapshot (Monday → last Friday)  
- **Alerts** use the same basis  
- **Full** daily modules (Country trigger, positive contribution Top 10, ETA
  Code/Source, VENDOR_CHECK)  
- Metric definitions for T must be **isomorphic** to the NiFi snapshot INSERT
  SELECT (not a looser live-overview path)

Interactive “目前／今日概况” already has CURRENT routes; DAILY deliberately did
not. Existing `report-query` / `report-v2` accept only completed pairs.

## 2. Goals

1. DAILY (including 08:00 America/Los_Angeles schedule), TEST, and manual
   “开始日报” / equivalent report requests default to **live-pair**:
   CURRENT ↔ previous weekday snapshot.
2. Alert threshold and zero-baseline rules use the same T/P (relative past-due
   ratio change ≥ 0.10 unchanged in formula).
3. T aggregation matches the production snapshot SELECT (read-only; no INSERT
   on report runs).
4. Preserve full report modules and server-side ranking/checks; Agent does not
   recompute contribution Top N.
5. Keep explicit historical pairs and non-comparison CURRENT overview on their
   existing paths.
6. Ship Atlas changes via `semalith-graph-builder` discipline (validate, upload,
   draft test questions, cut check, human-approved publish, data-plane confirm).

## 3. Non-goals

- Changing NiFi cron or `vendor_past_due_daily` table shape (schedule already
  `0 0 23 * * ?` in LA; SQL already uses `toDate(now('America/Los_Angeles'))`).
- Using Agent-side delta math as the production daily path.
- Inserting an intraday row into `vendor_past_due_daily` to reuse old PAIR.
- Unifying live-overview (includes unattributed null vendor codes) with daily
  totals.
- Holiday calendars, cross-run alert deduplication, or second-level freshness SLA.
- Rewriting every explore CURRENT resolver to snapshot isomorphism (only the
  daily live-pair path is required to match).

## 4. Decisions (locked)

| Topic | Choice |
|---|---|
| Previous day | WEEKDAYS / previous available weekday (Mon → Fri) |
| Alerts | Same live-pair basis as the report |
| Metric alignment | Isomorphic to snapshot INSERT SELECT (read-only T) |
| Modules | Full daily set (same as current report) |
| Implementation | Atlas-native live-pair capability |
| Snapshot ops | NiFi daily 23:00 LA; Agent daily 08:00 LA; also manual/TEST |
| Atlas authorship | `semalith-graph-builder`; prefer generator if code-built |

## 5. Architecture and data flow

```text
NiFi 23:00 LA  →  INSERT vendor_past_due_daily (official end-of-day snapshot)
                      ↓  previous side only
DAILY 08:00 LA / manual / TEST
                      ↓
Atlas live-pair report
  T = read-only aggregate of past_due_detail_view (same SELECT as INSERT)
  P = previous WEEKDAYS row set from vendor_past_due_daily
  Server: trigger, contribution Top 10, ETA summaries, VENDOR_CHECK
                      ↓
Agent Skill assembles Markdown via report-format.md
```

**Unchanged**

- Only NiFi (or equivalent ops job) writes daily snapshots; report paths never
  INSERT.
- Historical review and explicit completed P/T stay on existing PAIR APIs.
- Live overview / current-v2 remain for non-comparison “目前” questions.

**Added**

- Atlas live-pair report capability (working name `live-pair-report`; final
  entity names chosen at implementation).
- Presentation: `{previous-snapshot-date} → live ({queried-at-local})`.

## 6. Dates, triggers, and data status

Business date `D = toDate(now('America/Los_Angeles'))`.

| Side | Rule |
|---|---|
| T | Current `past_due_detail_view` aggregate; not a snapshot. Label with `queried-at-local`. Do not present T as a business `snapshot_date`. |
| P | Max `snapshot_date` in `vendor_past_due_daily` with date `< D` and weekday Mon–Fri (per Country). |

| Condition | Behavior |
|---|---|
| P present and comparable | `data_status=OK`; evaluate trigger |
| P missing | `INSUFFICIENT`; no Vendor drill for that Country; disclose gap |
| No readable T rows | Equivalent of NO_READABLE_ROWS; do not fabricate a zero pair |
| Negative counts or PD>Open | `DATA_ERROR` |

Lag semantics based on “latest completed snapshot vs expected weekday” are
**not** the primary daily freshness model. If the actual P is older than the
expected previous weekday (missed NiFi run), default is **use actual P + gap
warning** (same spirit as PREVIOUS_AVAILABLE). Extremely stale cases may still
surface as INSUFFICIENT when the pair is not usable.

**Trigger (unchanged formulas, new T source)**

- `R_T=PD_T/Open_T`, `R_P=PD_P/Open_P`
- Relative `(R_T−R_P)/R_P ≥ 0.10` → `TRIGGERED`
- Previous PD=0, both Opens >0, target PD>0 → `ZERO_BASELINE_INCREASE`
- Else comparable and below threshold → `NORMAL`

| Mode | Drilldown |
|---|---|
| DAILY | Only TRIGGERED / ZERO_BASELINE_INCREASE with comparable data |
| TEST | Preserve real business_status; force drill (`TEST_FORCED`) |
| Manual requested report | Full modules when data valid; trigger not required |

Same-day reruns always re-read T; P is stable for that D. No cross-run
deduplication.

## 7. Atlas interface and SQL isomorphism

### 7.1 Hard SQL constraint for T

Must match production snapshot aggregation (read-only):

```sql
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

P loads the same grain from `vendor_past_due_daily` for the resolved previous
weekday and aligns with T for deltas.

**Deliberate differences from live-overview**

- Excludes null `from_acct_no` (snapshot-aligned; no unattributed Country pad).
- Keeps `vendor_name` in GROUP BY as NiFi does (name drift can split buckets).

### 7.2 API shape

Prefer output row types aligned with existing `report-fact` (CONTROL /
VENDOR_METRICS / ETA_* / VENDOR_CHECK) to minimize Skill churn.

Suggested inputs: `country-code`, `calendar-mode` (default WEEKDAYS),
`selection-mode` / `top-n` / `vendor-code` (same modes as current report);
optional explicit previous date for tests only.

Required descriptors: time-basis such as `LIVE_PAIR` / `CURRENT_VS_SNAPSHOT`,
actual `previous-snapshot-date`, `queried-at-local`, Country trigger fields.
`target-snapshot-date` must not be presented as a completed business snapshot;
use a documented sentinel or omit from user-facing date pair copy.

Country monitor entry for DAILY should share the same live-pair T/P (shared CTE
or dedicated live-monitor). Do not have the Agent call legacy dual-snapshot
monitor and live-pair report with divergent dates.

### 7.3 Build and publish (`semalith-graph-builder`)

1. Confirm whether pastdue is generator-deployed; if yes, change generator/SQL
   bindings in repo, then Builder validate/upload/publish — do not rely on
   Studio-only edits that the next deploy would overwrite.
2. Loop: `get_graph` → whole-document edit → `semantic_draft` validate →
   `upload_graph` → draft `execute_eql` / query checks → `check_graph_cut` →
   human approve → `publish_graph` → data-plane confirm (`env/version` =
   serving).
3. Draft acceptance questions at minimum: Monday→Friday P; T buckets match
   hand-run isomorphic SELECT; trigger/Top10/ETA/CHECK formulas unchanged
   aside from T source; no writes to `vendor_past_due_daily`.

## 8. Skill / Prompt / manual behavior

| Entry | Default |
|---|---|
| DAILY (08:00 LA) | live-pair; Country trigger then conditional drill |
| TEST | live-pair; real status + forced drill |
| Manual daily / unspecified-period report | live-pair |
| Explicit historical dates / history review | Existing completed PAIR |
| Current overview without comparison | Existing live-overview / current-v2 |
| “现在 vs 上个工作日” | live-pair |

Update: `SYSTEM_PROMPT.md`, `skill/pastdue-analysis` (`SKILL.md`,
`report-planning.md`, `metric-definitions.md`, `report-format.md`,
`atlas-query-playbook.md`, `policy.edn`, EQL examples). Date copy:
`previous → live(capture)`. If live-pair is unpublished, disclose
`LIVE_PAIR_UNAVAILABLE` and **do not** silently fall back to dual completed
snapshots. HTML companion (when used) reuses the same verified live-pair
bindings.

Unchanged defaults: US/CA scope, language rules, POSITIVE_TOP_N=10, optional
Owner/contacts/PO on request.

## 9. Operational schedule

| Time (America/Los_Angeles) | Action |
|---|---|
| 23:00 daily | NiFi INSERT snapshot with `toDate(now('America/Los_Angeles'))` |
| 08:00 weekdays | Agent DAILY live-pair |
| Anytime | Manual / TEST / user ask — same live-pair semantics |

Prefer NiFi processor timezone `America/Los_Angeles` (DST-safe), not fixed PST
UTC−8 year-round.

## 10. Acceptance

1. Monday DAILY: P = prior Friday; T live; capture time shown.  
2. Other weekdays: P = previous weekday (normally prior calendar weekday’s
   23:00 snapshot).  
3. Isomorphism spot-check: T buckets equal hand-run isomorphic SELECT.  
4. Trigger and TEST_FORCED behavior as §6.  
5. Full modules + server checks.  
6. No INSERT from report paths.  
7. Missing capability → explicit failure, no fake fallback.  
8. Explicit historical PAIR unchanged.  
9. Two manual runs same day: T may differ; P same; distinct captures.  
10. Builder publish path completed and data-plane confirmed.

## 11. Risks

| Risk | Mitigation |
|---|---|
| Existing CURRENT SQL ≠ snapshot | Dedicated isomorphic SQL for live-pair only |
| Missing prior-day snapshot at 08:00 | Actual P + gap warning; INSUFFICIENT when unusable |
| Heavier live query / timeouts | Same paging discipline as report; record timings |
| `vendor_name` in GROUP BY splits buckets | Document as NiFi-aligned |
| Capture churn on reruns | Always print `queried-at-local` |
| Generator vs Studio dual source | Detect deploy source; change generator when applicable |

## 12. Deliverables

1. This design spec (review gate).  
2. Implementation plan via writing-plans (after user approves this file).  
3. Atlas live-pair capability + Skill/Prompt updates + acceptance evidence.

## 13. Shipped names (implementation lock)

| Kind | Name |
|---|---|
| Report query / fact | `pastdue.live-pair-report-query` / `pastdue.live-pair-report-fact` |
| Report resolver | `pastdue_v3_live_pair_report_query_rows` |
| Monitor query / fact | `pastdue.live-pair-monitor-query` / `pastdue.live-pair-monitor-fact` |
| Monitor resolver | `pastdue_v3_live_pair_monitor_query_countries` |
| Time basis | `LIVE_PAIR` |
| Target date sentinel | `1970-01-01` (never user-facing as T) |
| Missing previous scope | `INSUFFICIENT_PREVIOUS` (report) / `INSUFFICIENT` (monitor data_status) |

Gap-from-expected-previous: use actual P + disclose; hard-fail only when no previous exists.
