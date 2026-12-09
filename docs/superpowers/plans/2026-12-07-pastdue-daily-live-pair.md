# PastDue Daily Live Pair Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make DAILY/TEST/manual PastDue reports compare snapshot-isomorphic live detail (T) to the previous weekday snapshot (P), with server-side trigger, Top10, ETA, and checks.

**Architecture:** Add a generator-built Atlas live-pair report (and matching Country trigger surface) that unions read-only `past_due_detail_view` aggregation (identical to the NiFi INSERT SELECT) as T with `vendor_past_due_daily` previous weekday as P, reusing the existing linear report pipeline formulas. Switch Skill/Prompt defaults to this path; keep completed PAIR for explicit history. Publish via `semalith-graph-builder`.

**Tech Stack:** Python EDN generators (`scripts/build_*.py`), ClickHouse SQL in Atlas bindings, `unittest` + optional `chdb`, Agent Skill Markdown/`policy.edn`, Semalith Builder MCP (`user-open_atlas`).

**Spec:** `docs/superpowers/specs/2026-12-07-pastdue-daily-live-pair-design.md`

## Global Constraints

- T SQL must match NiFi snapshot SELECT: `from_acct_no IS NOT NULL`, `countIf(is_pastdue=1)`, `count()`, GROUP BY `country_code, from_acct_no, vendor_name, eta_code, source`.
- Report paths must never `INSERT` into `vendor_past_due_daily`.
- P = max weekday `snapshot_date < toDate(now('America/Los_Angeles'))` per Country (WEEKDAYS); Monday → prior Friday.
- Do not silently fall back to dual completed snapshots if live-pair is missing.
- Do not recompute contribution ranking / ETA Other / VENDOR_CHECK in the Agent.
- Prefer changing repo generators (`scripts/build_*.py` → `atlas/charts/pastdue.edn`); Studio-only edits are overwritten if deploy regenerates the graph.
- Atlas publish follows `skill/semalith-graph-builder` (validate → upload → draft test → cut → human publish → data-plane confirm).
- Do not commit unless the user explicitly asks.

## File map

| Path | Responsibility |
|---|---|
| `scripts/build_live_pair_report.py` | Live-pair report + monitor SQL CTEs, entities, resolvers |
| `scripts/build_analysis_contract.py` | Call `add_live_pair_report` when regenerating graph |
| `scripts/build_release.py` | Allowlist new resolver / skill reference filenames if required |
| `atlas/charts/pastdue.edn` | Generated graph output (do not hand-edit as source of truth) |
| `scripts/test_live_pair_report.py` | chdb fixtures: isomorphism, Mon→Fri P, trigger, no INSERT |
| `skill/pastdue-analysis/references/live-pair-report.md` | Agent procedure for live-pair |
| `skill/pastdue-analysis/references/live-pair-report-query.eql` | Canonical EQL template |
| `skill/pastdue-analysis/references/live-pair-monitor-query.eql` | Country trigger EQL |
| `skill/pastdue-analysis/references/report-planning.md` | DAILY/TEST/manual defaults → live-pair |
| `skill/pastdue-analysis/references/metric-definitions.md` | LIVE_PAIR time basis |
| `skill/pastdue-analysis/references/report-format.md` | Date copy `P → live(capture)` |
| `skill/pastdue-analysis/references/atlas-query-playbook.md` | Route table |
| `skill/pastdue-analysis/references/data-contract.md` | Inputs/outputs |
| `skill/pastdue-analysis/references/policy.edn` | Default time basis for DAILY/TEST |
| `skill/pastdue-analysis/SKILL.md` | Mode table |
| `agent/SYSTEM_PROMPT.md` | One-paragraph DAILY live-pair default |
| `docs/superpowers/specs/2026-12-07-pastdue-daily-live-pair-design.md` | Keep aligned with shipped names |

### Locked names (use exactly)

| Kind | Name |
|---|---|
| Query entity | `pastdue.live-pair-report-query` |
| Fact entity | `pastdue.live-pair-report-fact` |
| Resolver id | `pastdue_v3_live_pair_report_query_rows` |
| Monitor query | `pastdue.live-pair-monitor-query` |
| Monitor fact | `pastdue.live-pair-monitor-fact` |
| Monitor resolver | `pastdue_v3_live_pair_monitor_query_countries` |
| Time basis literal | `LIVE_PAIR` |
| Target date sentinel | `toDate('1970-01-01')` (not a business snapshot; Skill never prints it as T) |
| Capture | `queried-at-local = now('America/Los_Angeles')` |

### Shared SQL sketch (implement in Task 2)

`period_raw` becomes:

```sql
-- P: previous weekday snapshot rows
SELECT toInt64(vendor_code) AS vendor_code, vendor_name, snapshot_date,
  if(empty(trim(ifNull(eta_code,''))),'UNKNOWN',upper(trim(eta_code))) AS raw_code,
  if(empty(trim(ifNull(source,''))),'UNKNOWN',trim(source)) AS raw_source,
  toInt64(past_due_count) AS pd, toInt64(total_open_count) AS op, false AS is_control
FROM past_due.vendor_past_due_daily
WHERE country_code=:country_code
  AND snapshot_date = (SELECT previous_snapshot_date FROM pair_dates)
UNION ALL
-- T: live isomorphic aggregate labeled with sentinel date for pipeline sumIf
SELECT toInt64(from_acct_no), vendor_name, toDate('1970-01-01'),
  if(empty(trim(ifNull(eta_code,''))),'UNKNOWN',upper(trim(eta_code))),
  if(empty(trim(ifNull(source,''))),'UNKNOWN',trim(source)),
  toInt64(countIf(toInt64(is_pastdue)=1)), toInt64(count()), false
FROM past_due.past_due_detail_view
WHERE country_code=:country_code AND from_acct_no IS NOT NULL
GROUP BY country_code, from_acct_no, vendor_name, eta_code, source
UNION ALL
SELECT toInt64(0),'',toDate('1970-01-01'),'','',toInt64(0),toInt64(0),true
```

`pair_dates` resolves P only (no completed T):

```sql
pair_dates AS (
  SELECT max(snapshot_date) AS previous_snapshot_date,
         count() AS previous_exists
  FROM past_due.vendor_past_due_daily
  WHERE country_code=:country_code
    AND snapshot_date < toDate(now('America/Los_Angeles'))
    AND (:calendar_mode='CALENDAR_DAYS'
         OR (:calendar_mode='WEEKDAYS' AND toDayOfWeek(snapshot_date)<=5))
)
```

In the cloned report pipeline, replace:
- `sumIf(..., snapshot_date=toDate(:previous_snapshot_date))` → `snapshot_date = (SELECT previous_snapshot_date FROM pair_dates)`
- `sumIf(..., snapshot_date=toDate(:target_snapshot_date))` → `snapshot_date = toDate('1970-01-01')`
- `date_guard` INVALID_PAIR rules that require completed T → require `previous_exists>0` only; missing P → scope_status that Skill maps to INSUFFICIENT (`NO_PREVIOUS` or reuse `INVALID_PAIR` with documented meaning — **use `INSUFFICIENT_PREVIOUS` string in scope_status** for clarity)

Report inputs (no target/previous dates required):

```python
LIVE_PAIR_REPORT_INPUTS = [
    ('country-code', 'string'),
    ('calendar-mode', 'string'),
    ('selection-mode', 'string'),
    ('top-n', 'integer'),
    ('vendor-code', 'integer'),
]
```

Add fact field `time-basis` (`string`, always `'LIVE_PAIR'`) to live-pair report facts (REPORT_FIELDS + this column).

Monitor inputs: `calendar-mode`, `relative-change-threshold` (default 0.10). Output per Country: previous date, PD/Open/ratios T&P, relative change, `business_status`, `data_status`, `queried-at-local`, `time-basis='LIVE_PAIR'`.

---

### Task 1: Failing live-pair SQL tests (TDD)

**Files:**
- Create: `scripts/test_live_pair_report.py`
- Test: same file (chdb; skip if chdb missing, same pattern as `test_sql_fixtures.py`)

**Interfaces:**
- Consumes: none yet (tests will fail on missing resolver)
- Produces: test class `LivePairReportSQL` and helpers later tasks must satisfy

- [ ] **Step 1: Write the failing test file**

Create `scripts/test_live_pair_report.py` with at least:

```python
#!/usr/bin/env python3
"""Live-pair report SQL fixtures (local chdb only; not Atlas JDBC)."""
import json, re, tempfile, unittest
from pathlib import Path
from edn_io import read
try:
    from chdb import session
except ImportError:
    session = None

ROOT = Path(__file__).resolve().parents[1]
RID = 'pastdue_v3_live_pair_report_query_rows'
MID = 'pastdue_v3_live_pair_monitor_query_countries'


@unittest.skipIf(session is None, 'chdb not installed; SQL execution NOT VERIFIED')
class LivePairReportSQL(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix='pastdue-live-pair-')
        cls.db = session.Session(cls.tmp.name)
        cls.doc = read(ROOT / 'atlas/charts/pastdue.edn')
        cls.db.query('CREATE DATABASE past_due')
        cls.db.query(
            'CREATE TABLE past_due.vendor_past_due_daily ('
            'country_code String, snapshot_date Date, vendor_code Int64, vendor_name String, '
            'eta_code String, source String, past_due_count Int64, total_open_count Int64) '
            'ENGINE=MergeTree ORDER BY (country_code, snapshot_date, vendor_code, eta_code, source)')
        # Friday 2026-10-23 and Monday 2026-10-26 snapshots for CA
        cls.db.query(
            "INSERT INTO past_due.vendor_past_due_daily VALUES "
            "('CA','2026-10-23',10,'Acme','NR','EDI',5,50),"
            "('CA','2026-10-23',10,'Acme','SH','EDI',5,50),"
            "('CA','2026-10-26',10,'Acme','NR','EDI',8,50),"
            "('CA','2026-10-26',10,'Acme','SH','EDI',2,50),"
            "('CA','2026-10-24',10,'Acme','NR','EDI',99,50)")  # Saturday must not win WEEKDAYS P
        cls.db.query(
            'CREATE TABLE past_due.past_due_detail_view ('
            'country_code String, from_acct_no Nullable(Int64), vendor_name String, '
            'eta_code String, source String, is_pastdue Int64, alert_type String) '
            'ENGINE=Memory')
        # Live T isomorphic to would-be snapshot: vendor 10 NR:3 PD / 4 open lines; SH:1 PD / 2 open
        cls.db.query(
            "INSERT INTO past_due.past_due_detail_view VALUES "
            "('CA',10,'Acme','NR','EDI',1,'LATE'),"
            "('CA',10,'Acme','NR','EDI',1,'LATE'),"
            "('CA',10,'Acme','NR','EDI',1,'LATE'),"
            "('CA',10,'Acme','NR','EDI',0,'OPEN'),"
            "('CA',10,'Acme','SH','EDI',1,'LATE'),"
            "('CA',10,'Acme','SH','EDI',0,'OPEN'),"
            "('CA',NULL,'Ghost','NR','EDI',1,'LATE')")  # must be excluded

    @classmethod
    def tearDownClass(cls):
        del cls.db
        cls.tmp.cleanup()

    def sql(self, rid, today='2026-10-27', **overrides):
        b = self.doc[':execution'][':bindings'][rid + '-sql']
        params = {
            'country_code': 'CA', 'calendar_mode': 'WEEKDAYS',
            'selection_mode': 'POSITIVE_TOP_N', 'top_n': 10, 'vendor_code': 0,
            'relative_change_threshold': '0.10',
        }
        params.update(overrides)

        def replace(m):
            x = params[m.group(1)]
            if m.group(1) in ('top_n', 'vendor_code'):
                return str(x)
            if m.group(1) == 'relative_change_threshold':
                return 'toDecimal128(' + repr(str(x)) + ',18)'
            return "'" + str(x).replace("'", "''") + "'"

        q = b[':binding/implementation'][':query']
        q = re.sub(
            r"'(?:''|[^'])*'|:([a-zA-Z_][a-zA-Z0-9_]*)",
            lambda m: m.group(0) if m.group(1) is None else replace(m), q)
        q = q.replace("toDate(now('America/Los_Angeles'))", f"toDate('{today}')")
        return json.loads(str(self.db.query(q + ' FORMAT JSON', 'CSV')))['data']

    def test_resolver_binding_exists(self):
        self.assertIn(RID + '-sql', self.doc[':execution'][':bindings'])
        self.assertIn(MID + '-sql', self.doc[':execution'][':bindings'])

    def test_monday_previous_is_friday(self):
        # 2026-10-26 is Monday → P must be 2026-10-23 (Fri), not Sat 10-24
        rows = self.sql(RID, today='2026-10-26')
        control = next(r for r in rows if r['record_type'] == 'COUNTRY_CONTROL')
        self.assertEqual(str(control['previous_snapshot_date'])[:10], '2026-10-23')
        self.assertEqual(str(control['target_snapshot_date'])[:10], '1970-01-01')
        self.assertEqual(control.get('time_basis') or control.get('time-basis'), 'LIVE_PAIR')

    def test_t_buckets_match_isomorphic_select(self):
        rows = self.sql(RID, today='2026-10-27', selection_mode='SINGLE_VENDOR',
                        vendor_code=10, top_n=1)
        metrics = next(r for r in rows if r['record_type'] == 'VENDOR_METRICS')
        self.assertEqual(int(metrics['target_past_due_count']), 4)  # 3+1
        self.assertEqual(int(metrics['target_open_count']), 6)      # 4+2
        self.assertEqual(int(metrics['previous_past_due_count']), 10)  # Fri 5+5
        # Null vendor must not inflate Country open
        control = next(r for r in rows if r['record_type'] == 'COUNTRY_CONTROL')
        self.assertEqual(int(control['target_country_past_due_count']), 4)

    def test_sql_text_has_no_insert(self):
        q = self.doc[':execution'][':bindings'][RID + '-sql'][':binding/implementation'][':query']
        self.assertNotIn('INSERT', q.upper())

    def test_missing_previous_insufficient(self):
        self.db.query("INSERT INTO past_due.vendor_past_due_daily VALUES "
                      "('XX','2026-10-26',1,'Only','NR','EDI',1,10)")
        # today before only snapshot → no P
        rows = self.sql(RID, today='2026-10-20', country_code='XX')
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['scope_status'], 'INSUFFICIENT_PREVIOUS')
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `python -m unittest scripts.test_live_pair_report -v`

Expected: FAIL on missing bindings / KeyError for `pastdue_v3_live_pair_report_query_rows-sql` (or import/skip only if chdb absent — if skipped, install chdb or note environment; do not treat skip as pass for this feature).

- [ ] **Step 3: Commit** (only if user asked)

```bash
git add scripts/test_live_pair_report.py
git commit -m "test: add failing live-pair report SQL fixtures"
```

---

### Task 2: Generator — live-pair report SQL + entities

**Files:**
- Create: `scripts/build_live_pair_report.py`
- Modify: `scripts/build_analysis_contract.py` (append `add_live_pair_report(doc)` after `add_live_current(doc)`)
- Modify: `atlas/charts/pastdue.edn` via regeneration, not hand edit

**Interfaces:**
- Consumes: `build_analysis_contract.add_entity`, `add_collection`, `ratio`, `NOW_PST`, `TODAY_PST`; `build_v31_contract.REPORT_FIELDS`, `scope_key`, sparse projection patterns
- Produces: `add_live_pair_report(doc)`, resolver `pastdue_v3_live_pair_report_query_rows`, entities above

- [ ] **Step 1: Implement `build_live_pair_report.py`**

Structure (complete file responsibilities):

```python
"""Additive LIVE_PAIR report: live detail T ↔ previous weekday snapshot P."""
from build_analysis_contract import add_entity, add_collection, ratio, NOW_PST, TODAY_PST
from build_v31_contract import REPORT_FIELDS, scope_key, sparse

PARENT = 'pastdue.live-pair-report-query'
CHILD = 'pastdue.live-pair-report-fact'
RID = 'pastdue_v3_live_pair_report_query_rows'
INPUTS = [('country-code', 'string'), ('calendar-mode', 'string'),
          ('selection-mode', 'string'), ('top-n', 'integer'), ('vendor-code', 'integer')]
# LIVE_PAIR_FIELDS = REPORT_FIELDS + [('time-basis', 'string')]
# Implement live_pair_ctes() using Shared SQL sketch from File map.
# Clone ranking/selection/ETA tagging from build_v31_contract.report_ctes,
# adapted to pair_dates + sentinel target date + INSUFFICIENT_PREVIOUS.
# Projection: target-snapshot-date = toDate('1970-01-01');
# previous-snapshot-date = (SELECT previous_snapshot_date FROM pair_dates);
# time-basis = 'LIVE_PAIR'; queried-at-local = NOW_PST.

def add_live_pair_report(doc):
    ...
```

Implement the full CTE string in the file (do not leave “clone later” comments). ETA normalization on the live SELECT must match daily table path (`UNKNOWN` empty code/source) so grains align.

- [ ] **Step 2: Wire into `build_analysis_contract.py`**

After `add_live_current(doc)`:

```python
from build_live_pair_report import add_live_pair_report
add_live_pair_report(doc)
```

- [ ] **Step 3: Regenerate graph**

Run: `python -B scripts/build_analysis_contract.py`  
(or the repo’s documented regenerate entrypoint if different — if `main` is `if __name__`, call it; else `python -c "from build_analysis_contract import build; build()"`).

Confirm binding key `pastdue_v3_live_pair_report_query_rows-sql` exists in `atlas/charts/pastdue.edn`.

- [ ] **Step 4: Run Task 1 tests that cover report RID**

Run: `python -m unittest scripts.test_live_pair_report.LivePairReportSQL.test_monday_previous_is_friday scripts.test_live_pair_report.LivePairReportSQL.test_t_buckets_match_isomorphic_select scripts.test_live_pair_report.LivePairReportSQL.test_sql_text_has_no_insert scripts.test_live_pair_report.LivePairReportSQL.test_missing_previous_insufficient -v`

Expected: PASS (monitor test may still fail until Task 3).

- [ ] **Step 5: Commit** (only if user asked)

```bash
git add scripts/build_live_pair_report.py scripts/build_analysis_contract.py atlas/charts/pastdue.edn
git commit -m "feat: add Atlas live-pair report generator (CURRENT vs weekday snapshot)"
```

---

### Task 3: Generator — live-pair Country monitor

**Files:**
- Modify: `scripts/build_live_pair_report.py` (add `add_live_pair_monitor` or same module)
- Modify: `scripts/build_analysis_contract.py` if separate call needed
- Modify: `scripts/test_live_pair_report.py` (enable monitor assertions)

**Interfaces:**
- Consumes: same `pair_dates` + live Country totals as report
- Produces: `pastdue_v3_live_pair_monitor_query_countries` with fields:
  - `country-code`, `previous-snapshot-date`, `time-basis`, `queried-at-local`,
  - `target-past-due-count`, `previous-past-due-count`, `target-open-count`, `previous-open-count`,
  - `target-past-due-ratio`, `previous-past-due-ratio`, `relative-ratio-change`, `percentage-point-change`,
  - `business-status`, `data-status`, `calendar-mode`

Trigger formulas (same as metric-definitions):

```text
R_T = PD_T/Open_T; R_P = PD_P/Open_P
relative = (R_T-R_P)/R_P
TRIGGERED if relative >= :relative_change_threshold
ZERO_BASELINE_INCREASE if PD_P=0 AND Open_P>0 AND Open_T>0 AND PD_T>0
NORMAL otherwise when data_status=OK
data_status=INSUFFICIENT when previous_exists=0
```

Default countries: return rows for authorized scan — mirror existing monitor’s country discovery from `vendor_past_due_daily` distinct countries **union** countries present in live detail, or match existing `pastdue_v3_monitor_query_countries` country set pattern in `build_analysis_contract.py` (read that SQL and reuse its country list CTE, swapping metrics to live-pair).

- [ ] **Step 1: Write failing monitor test**

Append to `test_live_pair_report.py`:

```python
def test_monitor_trigger_fields(self):
    rows = self.sql(MID, today='2026-10-27')
    ca = next(r for r in rows if r['country_code'] == 'CA')
    self.assertEqual(str(ca['previous_snapshot_date'])[:10], '2026-10-26')
    self.assertEqual(ca['time_basis'], 'LIVE_PAIR')
    self.assertEqual(int(ca['target_past_due_count']), 4)
    self.assertEqual(int(ca['previous_past_due_count']), 10)  # Mon snapshot 8+2
    self.assertIn(ca['business_status'],
                  ('NORMAL', 'TRIGGERED', 'ZERO_BASELINE_INCREASE'))
    self.assertEqual(ca['data_status'], 'OK')
```

Run that test; expect FAIL until monitor exists.

- [ ] **Step 2: Implement monitor SQL + entity in `build_live_pair_report.py`**

- [ ] **Step 3: Regenerate graph and run full `scripts.test_live_pair_report -v`**

Expected: PASS

- [ ] **Step 4: Commit** (only if user asked)

```bash
git add scripts/build_live_pair_report.py scripts/test_live_pair_report.py atlas/charts/pastdue.edn scripts/build_analysis_contract.py
git commit -m "feat: add live-pair Country monitor for daily triggers"
```

---

### Task 4: Release allowlist + contract smoke

**Files:**
- Modify: `scripts/build_release.py` — add resolvers to `REQUIRED_RESOLVERS` or additive set used by validation; add skill ref names `live-pair-report.md`, `live-pair-report-query.eql`, `live-pair-monitor-query.eql` to `REF_NAMES` when those files exist (Task 5)
- Modify: `scripts/test_query_contracts.py` if it enumerates required resolvers/fields
- Run: existing `python scripts/validate_bundle.py` (or project’s check script)

- [ ] **Step 1: Grep release/validation for hard-coded resolver lists**

Run: `rg "pastdue_v3_report_query_rows|REQUIRED_RESOLVERS|REF_NAMES" scripts -n`

- [ ] **Step 2: Add live-pair resolvers to the same gates**

```python
# In REQUIRED_RESOLVERS or additive required set:
'pastdue_v3_live_pair_report_query_rows',
'pastdue_v3_live_pair_monitor_query_countries',
```

- [ ] **Step 3: Run validation**

Run: `python scripts/validate_bundle.py`  
Expected: PASS (or documented pre-existing failures unrelated — do not ignore new live-pair errors).

Run: `python -m unittest scripts.test_live_pair_report -v`  
Expected: PASS

- [ ] **Step 4: Commit** (only if user asked)

---

### Task 5: Skill + Prompt routing

**Files:**
- Create: `skill/pastdue-analysis/references/live-pair-report.md`
- Create: `skill/pastdue-analysis/references/live-pair-report-query.eql`
- Create: `skill/pastdue-analysis/references/live-pair-monitor-query.eql`
- Modify: `skill/pastdue-analysis/SKILL.md`
- Modify: `skill/pastdue-analysis/references/report-planning.md`
- Modify: `skill/pastdue-analysis/references/metric-definitions.md`
- Modify: `skill/pastdue-analysis/references/report-format.md`
- Modify: `skill/pastdue-analysis/references/atlas-query-playbook.md`
- Modify: `skill/pastdue-analysis/references/data-contract.md`
- Modify: `skill/pastdue-analysis/references/policy.edn`
- Modify: `agent/SYSTEM_PROMPT.md`
- Modify: `scripts/build_release.py` `REF_NAMES` to include the three new reference files

**Interfaces:**
- Consumes: live-pair entities/resolvers from Tasks 2–3
- Produces: Agent-facing procedure so DAILY never calls legacy dual-snapshot monitor/report by default

- [ ] **Step 1: Add EQL templates**

`live-pair-monitor-query.eql`:

```eql
{:entity {:pastdue.live-pair-monitor-query/calendar-mode "WEEKDAYS"
    :pastdue.live-pair-monitor-query/relative-change-threshold 0.1}
  :query [{:pastdue.live-pair-monitor-query/countries
    [:pastdue.live-pair-monitor-fact/country-code
     :pastdue.live-pair-monitor-fact/previous-snapshot-date
     :pastdue.live-pair-monitor-fact/time-basis
     :pastdue.live-pair-monitor-fact/queried-at-local
     :pastdue.live-pair-monitor-fact/business-status
     :pastdue.live-pair-monitor-fact/data-status
     :pastdue.live-pair-monitor-fact/target-past-due-count
     :pastdue.live-pair-monitor-fact/previous-past-due-count
     :pastdue.live-pair-monitor-fact/target-open-count
     :pastdue.live-pair-monitor-fact/previous-open-count
     :pastdue.live-pair-monitor-fact/target-past-due-ratio
     :pastdue.live-pair-monitor-fact/previous-past-due-ratio
     :pastdue.live-pair-monitor-fact/relative-ratio-change
     :pastdue.live-pair-monitor-fact/percentage-point-change]}]}
```

`live-pair-report-query.eql`: same projection style as `structured-queries.eql` report block, but entity `pastdue.live-pair-report-query` with the five inputs only, and include `:pastdue.live-pair-report-fact/time-basis`.

- [ ] **Step 2: Write `live-pair-report.md`**

Must state:
1. DAILY/TEST/manual daily → monitor then conditional report via live-pair only  
2. Date display: `{previous-snapshot-date} → 实时({queried-at-local})` — never print `1970-01-01` as T  
3. If entities missing → `LIVE_PAIR_UNAVAILABLE`, stop (no dual-snapshot fallback)  
4. Explicit historical dates still use `report-query` / `report-v2`

- [ ] **Step 3: Patch routing docs**

In `report-planning.md` replace “Latest completed eligible snapshot pair” defaults for DAILY/unspecified report with live-pair pointer.

In `metric-definitions.md` Live overview section, add:

```markdown
## LIVE_PAIR (daily default)
T = snapshot-isomorphic live detail; P = previous WEEKDAYS snapshot.
Not PAIR of two completed dates. See live-pair-report.md.
```

In `report-format.md` Shared formatting dates line: allow live-pair pair label.

In `policy.edn` under daily/test presets set default to live-pair (add keys such as `:default-report-capability "live-pair-report"` / `:default-time-basis "LIVE_PAIR"` without removing completed PAIR for historical).

In `SYSTEM_PROMPT.md` after the live CURRENT sentence, add that DAILY/TEST compare live isomorphic detail to previous weekday snapshot via live-pair references.

- [ ] **Step 4: Sanity read**

Confirm no remaining instruction that DAILY must call `pastdue.monitor-query` + `pastdue.report-query` as the only path without mentioning live-pair first.

- [ ] **Step 5: Commit** (only if user asked)

---

### Task 6: Publish with semalith-graph-builder (human gate)

**Files:** none in repo required beyond regenerated `pastdue.edn`  
**Process skill:** `skill/semalith-graph-builder/SKILL.md`

- [ ] **Step 1: Confirm deploy source**

Search repo for `upload_graph` / deploy scripts. If generator+deploy owns the graph, publish the regenerated EDN through that pipeline; do not only Studio-edit.

- [ ] **Step 2: Builder draft loop**

Using Builder MCP (`user-open_atlas`):

1. `get_contract_guide` (quickstart) if first contract work in session  
2. `list_graphs` → identify pastdue graph qualified name  
3. `get_graph` → note `revision`  
4. Ensure draft matches regenerated contract (upload via deploy tool or `upload_graph` with `expected_revision`)  
5. `semantic_draft` action `validate`  
6. Draft `execute_eql` for live-pair monitor + report on US/CA  
7. `check_graph_cut`  
8. **Ask user before** `publish_graph` with `apply: true`  
9. Data-plane `execute_eql` confirm `env/version` == serving  

- [ ] **Step 3: Record acceptance evidence**

Write short notes under `docs/diagnostics/` or append to the spec’s acceptance section: Monday P, isomorphism spot-check, no INSERT, publish version.

---

### Task 7: Spec name lock + final verification

**Files:**
- Modify: `docs/superpowers/specs/2026-12-07-pastdue-daily-live-pair-design.md` §13 — replace open names with shipped names from this plan

- [ ] **Step 1: Update spec §13** with final entity/resolver names and sentinel `1970-01-01`

- [ ] **Step 2: Run full local gates**

```bash
python -m unittest scripts.test_live_pair_report -v
python scripts/validate_bundle.py
```

Expected: PASS

- [ ] **Step 3: Manual Agent checklist (after publish)**

1. 「开始测试」→ live-pair dates, `[TEST]`, capture time  
2. Explicit `2026-10-23`→`2026-10-26` report → still old `report-query`  
3. Missing live-pair on old env → `LIVE_PAIR_UNAVAILABLE` text, not silent old daily  

---

## Self-review (plan vs spec)

| Spec requirement | Task |
|---|---|
| T isomorphic read-only SELECT | 2 (+ test 1) |
| P previous weekday / Mon→Fri | 1–2 |
| Alerts on live-pair | 3, 5 |
| Full modules server-side | 2 (cloned pipeline) |
| No INSERT | 1 test + 2 SQL |
| Skill/Prompt defaults + no fallback | 5 |
| NiFi 23:00 / Agent 08:00 documented | Spec §9 (ops; no code task) |
| semalith-graph-builder publish | 6 |
| Historical PAIR unchanged | 5 |
| Acceptance list | 1, 6, 7 |

No TBD placeholders remain in task steps. Names are locked in File map.
