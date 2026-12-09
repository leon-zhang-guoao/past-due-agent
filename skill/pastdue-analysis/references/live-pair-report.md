# LIVE_PAIR daily report — CURRENT vs previous weekday

Use for undated daily and test runs, undated standard reports, and comparisons
of the current detail with the previous workday.

## Semantics

| Side | Source |
|---|---|
| T | Read-only aggregate of `past_due_detail_view`, isomorphic to NiFi snapshot INSERT SELECT (`from_acct_no IS NOT NULL`) |
| P | Previous WEEKDAYS `vendor_past_due_daily` date (`snapshot_date <` today LA; Monday → Friday) |

Use `queried-at-local` for the live period and [report-format.md](report-format.md)
for language and labels. The original report interface carries an internal
`target-snapshot-date` placeholder for compatibility.

## Procedure

1. Discover the monitor and the report interface needed for this request. If
   a required capability is missing, report `LIVE_PAIR_UNAVAILABLE` for that scope.
2. Run [live-pair-monitor-query.eql](live-pair-monitor-query.eql) for requested
   Countries (default US/CA independently).
3. Drill only Countries with `data-status=OK`. DAILY requires `TRIGGERED` or
   `ZERO_BASELINE_INCREASE`. TEST forces selection and retains actual business
   status. An on-demand report can run with any evaluated business status.
   For missing or invalid data, account for each requested Country with its
   actual status; a Country absent from the result has no verified comparison.
   A delayed baseline with valid data stays comparable, with the actual and expected
   dates and missing weekdays disclosed.
4. Use [live-pair-report-query.eql](live-pair-report-query.eql) for the daily
   and test positive Top 10, or a single known Vendor (`SINGLE_VENDOR`, top-n=1).
   Use [live-pair-requested-report-query.eql](live-pair-requested-report-query.eql)
   for `TOP_N` (all signs), larger `POSITIVE_TOP_N`, or an exact `VENDOR_SET`.
5. Check each report's Country control against the monitor using the actual
   previous date, Country totals and capture metadata. When live data changes
   between calls, present independently verified facts with their own capture
   and disclose the mismatch before attributing any change to Vendors.
6. Assemble with [report-format.md](report-format.md).

## Requested report selection and paging

- `TOP_N` and `POSITIVE_TOP_N` take top-n 1–100 and vendor-codes-json `"[]"`.
- `VENDOR_SET` takes top-n 0 and a nonempty JSON array of positive Int64 codes
  as a string. Resolve names to codes first and retain the full deduplicated set.
- Start with page-after-ordinal 0 and page-size 50 (range 1–199). Each source
  page contains control at ordinal 0 and returns next-after-ordinal and has-more.
  Bind every retained result to its own call. Reconcile the same scope, previous
  date, fingerprint and expected-record-count across pages, counting control once.
  Retain each page's capture time; matching fingerprints establish equal returned
  facts across the reads. Follow [result-reader.md](result-reader.md) for bounded
  recapture on drift.
- When the control is OK and all rows are verified, account for requested codes
  absent from VENDOR_METRICS as having no readable rows in the pair. Report
  incomplete reads separately. Country denominators and global ranks precede
  selection.

## Not this path

| Request | Path |
|---|---|
| Explicit historical P/T dates | `report-query` / `report-v2` / explore PAIR |
| 「目前／今日」overview without comparison | [live-current.md](live-current.md) |
| History event list | `history-query` |
