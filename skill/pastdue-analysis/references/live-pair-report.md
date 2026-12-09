# LIVE_PAIR daily report — CURRENT vs previous weekday

Default path for **DAILY**, **TEST**, manual「开始日报」, and unspecified-period
standard reports. Spec:
`docs/superpowers/specs/2026-12-07-pastdue-daily-live-pair-design.md`.

## Semantics

| Side | Source |
|---|---|
| T | Read-only aggregate of `past_due_detail_view`, isomorphic to NiFi snapshot INSERT SELECT (`from_acct_no IS NOT NULL`) |
| P | Previous WEEKDAYS `vendor_past_due_daily` date (`snapshot_date <` today LA; Monday → Friday) |

`time-basis=LIVE_PAIR`. `target-snapshot-date` is sentinel `1970-01-01` — **never**
print it as period T. User-facing pair:
`{previous-snapshot-date} → 实时({queried-at-local})`.

## Procedure

1. Discover entities `pastdue.live-pair-monitor-query` /
   `pastdue.live-pair-report-query`. If absent → disclose `LIVE_PAIR_UNAVAILABLE`
   and **stop**. Do **not** fall back to dual completed-snapshot monitor/report
   as if it were live-pair.
2. Run [live-pair-monitor-query.eql](live-pair-monitor-query.eql) for requested
   Countries (default US/CA independently).
3. DAILY: drill only `TRIGGERED` / `ZERO_BASELINE_INCREASE` with `data_status=OK`.
   TEST: keep real `business_status`, force drill (`TEST_FORCED`).
   Manual requested report: full modules when data valid; trigger not required.
4. For each drilled Country, run [live-pair-report-query.eql](live-pair-report-query.eql)
   with the same selection modes as classic report (`POSITIVE_TOP_N`, etc.).
5. Assemble with [report-format.md](report-format.md). `INSUFFICIENT_PREVIOUS` /
   monitor `INSUFFICIENT` → no Vendor drill; disclose gap.
6. Never INSERT into `vendor_past_due_daily` from this path.

## Not this path

| Request | Path |
|---|---|
| Explicit historical P/T dates | `report-query` / `report-v2` / explore PAIR |
| 「目前／今日」overview without comparison | [live-current.md](live-current.md) |
| History event list | `history-query` |
