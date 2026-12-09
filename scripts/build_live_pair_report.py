"""Additive LIVE_PAIR report + monitor: live detail T ↔ previous weekday snapshot P."""
from build_analysis_contract import (
    add_entity, add_collection, ratio, workdays, NOW_PST, TODAY_PST, VENDOR_FIELDS,
)
from build_explore_v2 import vendor_selection_cte
from build_v31_contract import REPORT_FIELDS, scope_key, sparse
from edn_io import K

PARENT = 'pastdue.live-pair-report-query'
CHILD = 'pastdue.live-pair-report-fact'
RID = 'pastdue_v3_live_pair_report_query_rows'
INPUTS = [('country-code', 'string'), ('calendar-mode', 'string'),
          ('selection-mode', 'string'), ('top-n', 'integer'), ('vendor-code', 'integer')]
REQUESTED_PARENT = 'pastdue.live-pair-requested-report-query'
REQUESTED_CHILD = 'pastdue.live-pair-requested-report-fact'
REQUESTED_RID = 'pastdue_v3_live_pair_requested_report_query_rows'
REQUESTED_INPUTS = INPUTS[:-1] + [('vendor-codes-json', 'string'),
                                 ('page-after-ordinal', 'integer'), ('page-size', 'integer')]
# Studio /api/pathom uses pr-str; Java LocalDate/LocalDateTime/Instant become #object[...].
# Live-pair is new: emit ISO strings so Studio and data-plane both round-trip as EDN strings.
_TEMPORAL_STRING = {'target-snapshot-date', 'previous-snapshot-date', 'queried-at-local'}
LIVE_PAIR_FIELDS = [
    (n, 'string' if n in _TEMPORAL_STRING else t)
    for n, t in REPORT_FIELDS + [('time-basis', 'string')]
]
PAGE_FIELDS = [('page-record-count', 'integer'), ('next-after-ordinal', 'integer'),
               ('has-more', 'boolean'), ('result-fingerprint', 'string')]
TARGET_SENTINEL = "toDate('1970-01-01')"
TARGET_SENTINEL_STR = "'1970-01-01'"
CAPTURE_LOCAL = f"toString({NOW_PST})"

MONITOR_PARENT = 'pastdue.live-pair-monitor-query'
MONITOR_CHILD = 'pastdue.live-pair-monitor-fact'
MONITOR_RID = 'pastdue_v3_live_pair_monitor_query_countries'
MONITOR_INPUTS = [('calendar-mode', 'string'), ('relative-change-threshold', 'decimal')]
MONITOR_FIELDS = [
    ('country-code', 'string'), ('previous-snapshot-date', 'string'), ('calendar-mode', 'string'),
    ('expected-previous-snapshot-date', 'string'), ('snapshot-gap-days', 'integer'),
    ('missing-workdays-between', 'integer'),
    ('time-basis', 'string'), ('business-status', 'string'), ('data-status', 'string'),
    ('queried-at-local', 'string'),
] + [(x, 'integer') for x in [
    'target-past-due-count', 'previous-past-due-count', 'target-open-count', 'previous-open-count',
]] + [(x, 'decimal') for x in [
    'target-past-due-ratio', 'previous-past-due-ratio', 'relative-ratio-change', 'percentage-point-change',
]]


def pair_dates_cte():
    return f"""pair_dates AS (
 SELECT max(snapshot_date) AS previous_snapshot_date,
 toInt64(count()>0) AS previous_exists
 FROM (SELECT DISTINCT snapshot_date FROM past_due.vendor_past_due_daily
 WHERE country_code=:country_code
 AND snapshot_date < {TODAY_PST}
 AND (:calendar_mode='CALENDAR_DAYS'
 OR (:calendar_mode='WEEKDAYS' AND toDayOfWeek(snapshot_date)<=5))))"""


def live_pair_ctes(requested=False):
    """Report pipeline with is_target flag so empty-P never mixes with live T."""
    if requested:
        selection = vendor_selection_cte()
        chosen = """(:selection_mode='POSITIVE_TOP_N' AND contribution_numerator>0 AND contribution_rank<=:top_n)
 OR (:selection_mode='TOP_N' AND contribution_rank<=:top_n)
 OR (:selection_mode='VENDOR_SET' AND vendor_code IN (SELECT arrayJoin(requested_vendors) FROM vendor_selection))"""
        selection_errors = """NOT (SELECT vendor_selection_valid FROM vendor_selection),'INVALID_VENDOR_SELECTION',
 :selection_mode NOT IN ('POSITIVE_TOP_N','TOP_N','VENDOR_SET')
 OR (:selection_mode='VENDOR_SET' AND (:top_n!=0 OR empty((SELECT requested_vendors FROM vendor_selection))))
 OR (:selection_mode!='VENDOR_SET' AND (:top_n NOT BETWEEN 1 AND 100
 OR notEmpty((SELECT requested_vendors FROM vendor_selection)))),'INVALID_SELECTION',
 :page_after_ordinal<0 OR :page_size NOT BETWEEN 1 AND 199,'INVALID_PAGE',"""
        vendor_error = ''
    else:
        selection = ''
        chosen = """(:selection_mode='POSITIVE_TOP_N' AND contribution_numerator>0 AND contribution_rank<=:top_n)
 OR (:selection_mode='SINGLE_VENDOR' AND vendor_code=:vendor_code)"""
        selection_errors = """:selection_mode NOT IN ('POSITIVE_TOP_N','SINGLE_VENDOR') OR :top_n NOT BETWEEN 1 AND 10
 OR (:selection_mode='POSITIVE_TOP_N' AND :vendor_code!=0)
 OR (:selection_mode='SINGLE_VENDOR' AND (:top_n!=1 OR :vendor_code=0)),'INVALID_SELECTION',"""
        vendor_error = ":selection_mode='SINGLE_VENDOR' AND selected_vendor_count=0,'VENDOR_NOT_FOUND',"
    return f"""WITH
 {selection}
 {pair_dates_cte()},
 period_raw AS (
 SELECT toInt64(vendor_code) AS vendor_code,vendor_name,snapshot_date,
 if(empty(trim(ifNull(eta_code,''))),'UNKNOWN',upper(trim(eta_code))) AS raw_code,
 if(empty(trim(ifNull(source,''))),'UNKNOWN',trim(source)) AS raw_source,
 toInt64(past_due_count) AS pd,toInt64(total_open_count) AS op,
 false AS is_control,toInt64(0) AS is_target
 FROM past_due.vendor_past_due_daily
 WHERE country_code=:country_code
 AND (SELECT previous_exists FROM pair_dates)=1
 AND snapshot_date=(SELECT previous_snapshot_date FROM pair_dates)
 UNION ALL
 SELECT toInt64(from_acct_no),vendor_name,{TARGET_SENTINEL},
 if(empty(trim(ifNull(eta_code,''))),'UNKNOWN',upper(trim(eta_code))),
 if(empty(trim(ifNull(source,''))),'UNKNOWN',trim(source)),
 toInt64(countIf(toInt64(is_pastdue)=1)),toInt64(count()),
 false,toInt64(1)
 FROM past_due.past_due_detail_view
 WHERE country_code=:country_code AND from_acct_no IS NOT NULL
 GROUP BY country_code,from_acct_no,vendor_name,eta_code,source
 UNION ALL
 SELECT toInt64(0),'',{TARGET_SENTINEL},'','',toInt64(0),toInt64(0),true,toInt64(0)),
 expanded AS (SELECT *,arrayJoin(if(is_control,[tuple('control','',false)],
 [tuple('metrics','',false),tuple('code',raw_code,true),tuple('source',raw_source,true),
 tuple('code','',false),tuple('source','',false),tuple('us','',false),
 tuple(if(raw_code='US','us','skip'),raw_source,true)])) AS dim FROM period_raw),
 grouped AS (SELECT vendor_code,is_control,min(vendor_name) AS bucket_vendor_name,
 tupleElement(dim,1) AS dimension,tupleElement(dim,2) AS eta_value,tupleElement(dim,3) AS is_bucket,
 sumIf(pd,is_target=0 AND (dimension='metrics' OR is_bucket)) AS previous_count,
 sumIf(pd,is_target=1 AND (dimension='metrics' OR is_bucket)) AS target_count,
 sumIf(op,is_target=0 AND dimension='metrics') AS previous_metric_open,
 sumIf(op,is_target=1 AND dimension='metrics') AS target_metric_open,
 sumIf(pd,is_target=0 AND dimension='metrics' AND raw_code='US') AS previous_metric_us,
 sumIf(pd,is_target=1 AND dimension='metrics' AND raw_code='US') AS target_metric_us,
 max(pd<0 OR op<0 OR pd>op) AS bad_row
 FROM expanded WHERE tupleElement(dim,1)!='skip'
 GROUP BY vendor_code,is_control,dimension,eta_value,is_bucket),
 totals AS (SELECT *,min(bucket_vendor_name) OVER v AS vendor_name,
 sumIf(previous_count,dimension='metrics') OVER v AS previous_past_due_count,
 sumIf(target_count,dimension='metrics') OVER v AS target_past_due_count,
 sum(previous_metric_open) OVER v AS previous_open_count,sum(target_metric_open) OVER v AS target_open_count,
 sum(previous_metric_us) OVER v AS previous_us_total,sum(target_metric_us) OVER v AS target_us_total,
 sumIf(previous_count,dimension='metrics') OVER () AS previous_country_past_due,
 sumIf(target_count,dimension='metrics') OVER () AS target_country_past_due,
 sum(previous_metric_open) OVER () AS previous_country_open,sum(target_metric_open) OVER () AS target_country_open,
 max(bad_row) OVER () AS invalid_facts
 FROM grouped WINDOW v AS (PARTITION BY is_control,vendor_code)),
 calculated AS (SELECT *,target_past_due_count-previous_past_due_count AS past_due_count_change,
 {ratio('target_past_due_count','target_country_open')} AS target_country_contribution,
 {ratio('previous_past_due_count','previous_country_open')} AS previous_country_contribution,
 target_country_contribution-previous_country_contribution AS delta_country_contribution,
 {ratio('target_past_due_count','target_open_count')} AS target_vendor_ratio,
 {ratio('previous_past_due_count','previous_open_count')} AS previous_vendor_ratio,
 toDecimal256(target_past_due_count,0)*previous_country_open-toDecimal256(previous_past_due_count,0)*target_country_open AS contribution_numerator
 FROM totals),
 ranked AS (SELECT *,toInt64(dense_rank() OVER (ORDER BY is_control,contribution_numerator DESC,vendor_code)) AS contribution_rank,
 sumIf(greatest(contribution_numerator,toDecimal256(0,0)),dimension='metrics') OVER () AS positive_numerator
 FROM calculated),
 marked AS (SELECT *,NOT is_control AND ({chosen}) AS chosen
 FROM ranked),
 selected_metadata AS (SELECT *,
 toInt64(countIf(chosen AND dimension='metrics') OVER ()) AS selected_vendor_count,
 {ratio('greatest(contribution_numerator,0)','positive_numerator')} AS positive_contribution_share,
 {ratio("sumIf(greatest(contribution_numerator,toDecimal256(0,0)),chosen AND dimension='metrics') OVER ()",'positive_numerator')} AS selected_positive_coverage
 FROM marked),
 scoped AS (SELECT m.*,multiIf(
 :calendar_mode NOT IN ('WEEKDAYS','CALENDAR_DAYS'),'INVALID_PAIR',
 {selection_errors}
 invalid_facts>0,'DATA_ERROR',
 (SELECT previous_exists FROM pair_dates)=0,'INSUFFICIENT_PREVIOUS',
 target_country_open=0,'NO_READABLE_ROWS',previous_country_open=0,'INVALID_DENOMINATOR',
 {vendor_error}'OK') AS scope_status
 FROM selected_metadata m),
 bucket_ranked AS (SELECT *,target_count-previous_count AS bucket_delta,
 toInt64(row_number() OVER (PARTITION BY is_control,vendor_code,dimension ORDER BY is_bucket DESC,abs(bucket_delta) DESC,target_count DESC,eta_value)) AS display_rank
 FROM scoped WHERE is_control OR (chosen AND scope_status='OK')),
 enriched AS (SELECT *,toInt64(countIf(is_bucket) OVER w) AS expected_bucket_count,
 sum(previous_count) OVER w AS previous_total,sum(target_count) OVER w AS target_total,
 sum(greatest(bucket_delta,0)) OVER w AS increase_total,sum(least(bucket_delta,0)) OVER w AS decrease_total,
 sumIf(previous_count,display_rank>5 AND is_bucket) OVER w AS other_previous,
 sumIf(target_count,display_rank>5 AND is_bucket) OVER w AS other_target,
 toInt64(countIf(display_rank>5 AND is_bucket) OVER w) AS other_bucket_count,
 if(dimension='us',previous_us_total,previous_past_due_count) AS previous_expected_total,
 if(dimension='us',target_us_total,target_past_due_count) AS target_expected_total,
 dimension!='us' OR previous_us_total>0 OR target_us_total>0 AS required
 FROM bucket_ranked WINDOW w AS (PARTITION BY is_control,vendor_code,dimension)),
 tagged AS (SELECT *,arrayJoin(if(is_control,['COUNTRY_CONTROL'],if(chosen AND scope_status='OK',arrayConcat(
 if(dimension='metrics',['VENDOR_METRICS'],[]),
 if(NOT is_bucket AND dimension IN ('code','source','us'),['VENDOR_CHECK'],[]),
 if(is_bucket AND display_rank<=6,[multiIf(dimension='code','ETA_CODE_SUMMARY',dimension='source','ETA_SOURCE_SUMMARY','US_SOURCE_SUMMARY')],[])),[]))) AS tag
 FROM enriched)
 """


def report_sql(requested=False):
    input_names = [n for n, _ in (REQUESTED_INPUTS[:-2] if requested else INPUTS)]
    core = {
        'scope-key': scope_key(input_names),
        'country-code': ':country_code',
        'target-snapshot-date': TARGET_SENTINEL_STR,
        'previous-snapshot-date': "toString((SELECT previous_snapshot_date FROM pair_dates))",
        'calendar-mode': ':calendar_mode',
        'metric-version': "'3.1.0'",
        'selection-mode': ':selection_mode',
        'business-timezone': "'America/Los_Angeles'",
        'queried-at-local': CAPTURE_LOCAL,
        'time-basis': "'LIVE_PAIR'",
    }
    vals = dict(core, **{n: 't.' + n.replace('-', '_') for n, _ in VENDOR_FIELDS if n not in core})
    summary = "t.tag IN ('ETA_CODE_SUMMARY','ETA_SOURCE_SUMMARY','US_SOURCE_SUMMARY')"
    bp = "if(t.display_rank=6,t.other_previous,t.previous_count)"
    bt = "if(t.display_rank=6,t.other_target,t.target_count)"
    vals.update({
        'record-type': 't.tag', 'vendor-code': 't.vendor_code', 'vendor-name': 't.vendor_name',
        'dimension': "if(t.tag IN ('COUNTRY_CONTROL','VENDOR_METRICS'),'',t.dimension)",
        'eta-value': f"if({summary} AND t.display_rank<=5,t.eta_value,'')",
        'row-kind': f"if({summary},if(t.display_rank=6,'OTHER','BUCKET'),'')",
        'scope-status': 't.scope_status',
        'contribution-rank': 'if(t.is_control,toInt64(0),t.contribution_rank)',
        'display-rank': f"if({summary},t.display_rank,toInt64(0))",
        'expected-bucket-count': 't.expected_bucket_count',
        'other-bucket-count': f"if({summary} AND t.display_rank=6,t.other_bucket_count,toInt64(0))",
        'previous-past-due-count': f"if({summary},{bp},t.previous_past_due_count)",
        'target-past-due-count': f"if({summary},{bt},t.target_past_due_count)",
        'past-due-count-change': f"if({summary},{bt}-{bp},t.past_due_count_change)",
        'past-due-count-relative-change': (
            f"if({summary}," + ratio(bt + '-' + bp, bp) + ','
            + ratio('t.past_due_count_change', 't.previous_past_due_count') + ')'),
        'delta-country-contribution': (
            f"if({summary}," + ratio(bt, 't.target_country_open') + '-'
            + ratio(bp, 't.previous_country_open') + ",t.delta_country_contribution)"),
        'increase-total': 't.increase_total', 'decrease-total': 't.decrease_total',
        'net-change': 't.target_total-t.previous_total',
        'previous-total': 't.previous_total', 'target-total': 't.target_total',
        'previous-expected-total': 't.previous_expected_total',
        'target-expected-total': 't.target_expected_total',
        'counts-match': (
            'CAST(t.previous_total=t.previous_expected_total AND '
            't.target_total=t.target_expected_total AS Bool)'),
        'required': 'CAST(t.required AS Bool)',
        'target-country-past-due-count': "if(t.is_control,t.target_country_past_due,toInt64(0))",
        'previous-country-past-due-count': "if(t.is_control,t.previous_country_past_due,toInt64(0))",
        'target-country-ratio': ratio('t.target_country_past_due', 't.target_country_open'),
        'previous-country-ratio': ratio('t.previous_country_past_due', 't.previous_country_open'),
    })
    output = sparse(LIVE_PAIR_FIELDS, vals) + ' FROM tagged t'
    base = live_pair_ctes(requested) + ', report_rows AS (' + output + ')'
    if requested:
        # Fingerprints bind the fact set across source reads, excluding the wall clock.
        fields = ','.join(n.replace('-', '_') for n, _ in LIVE_PAIR_FIELDS
                          if n not in ('queried-at-local', 'row-ordinal', 'expected-record-count'))
        return base + f""",
 numbered AS (SELECT * EXCEPT(expected_record_count,row_ordinal),
 toInt64(count() OVER ()) AS expected_record_count,
 toInt64(row_number() OVER (ORDER BY record_type!='COUNTRY_CONTROL',contribution_rank,vendor_code,record_type,dimension,display_rank,eta_value))-1 AS row_ordinal,
 toString(groupBitXor(cityHash64(toJSONString(tuple({fields})))) OVER ()) AS result_fingerprint
 FROM report_rows),
 paged AS (SELECT * FROM numbered WHERE row_ordinal=0
 OR (row_ordinal>:page_after_ordinal AND row_ordinal<=:page_after_ordinal+:page_size))
 SELECT *,toInt64(count() OVER ()) AS page_record_count,
 if(expected_record_count-1>:page_after_ordinal+:page_size,toInt64(:page_after_ordinal+:page_size),toInt64(0)) AS next_after_ordinal,
 CAST(expected_record_count-1>:page_after_ordinal+:page_size AS Bool) AS has_more
 FROM paged"""
    return base + """
 SELECT * EXCEPT(expected_record_count,row_ordinal),
 toInt64(count() OVER ()) AS expected_record_count,
 toInt64(row_number() OVER (ORDER BY contribution_rank,vendor_code,record_type,dimension,display_rank,eta_value)) AS row_ordinal
 FROM report_rows"""


def monitor_sql():
    # ClickHouse 22.8 / Atlas JDBC: no correlated subqueries (they surface as
    # generic source execution failed). Mirror existing monitor window pattern.
    return f"""WITH
 eligible_daily AS (
 SELECT country_code,snapshot_date,
 toInt64(sum(past_due_count)) AS past_due,
 toInt64(sum(total_open_count)) AS open_count,
 max(past_due_count<0 OR total_open_count<0 OR past_due_count>total_open_count) AS invalid_facts
 FROM past_due.vendor_past_due_daily
 WHERE snapshot_date < {TODAY_PST}
 AND (:calendar_mode='CALENDAR_DAYS'
 OR (:calendar_mode='WEEKDAYS' AND toDayOfWeek(snapshot_date)<=5))
 GROUP BY country_code,snapshot_date),
 ranked_daily AS (
 SELECT *,toInt64(row_number() OVER (PARTITION BY country_code ORDER BY snapshot_date DESC)) AS newest_rank
 FROM eligible_daily),
 previous_totals AS (
 SELECT country_code,snapshot_date AS previous_snapshot_date,
 past_due AS previous_past_due_count,open_count AS previous_open_count,
 invalid_facts,toInt64(1) AS has_snapshot
 FROM ranked_daily WHERE newest_rank=1),
 live_totals AS (
 SELECT country_code,
 toInt64(countIf(toInt64(is_pastdue)=1)) AS target_past_due_count,
 toInt64(count()) AS target_open_count
 FROM past_due.past_due_detail_view
 WHERE from_acct_no IS NOT NULL
 GROUP BY country_code),
 countries AS (
 SELECT country_code FROM previous_totals
 UNION ALL
 SELECT country_code FROM live_totals),
 country_keys AS (
 SELECT DISTINCT country_code FROM countries),
 joined AS (
 SELECT k.country_code AS country_code,
 p.previous_snapshot_date AS previous_snapshot_date_raw,
 toInt64(ifNull(p.has_snapshot,0)) AS previous_exists,
 ifNull(p.invalid_facts,0) AS invalid_facts,
 toInt64(ifNull(p.previous_past_due_count,0)) AS previous_past_due_count,
 toInt64(ifNull(p.previous_open_count,0)) AS previous_open_count,
 toInt64(ifNull(l.target_past_due_count,0)) AS target_past_due_count,
 toInt64(ifNull(l.target_open_count,0)) AS target_open_count
 FROM country_keys k
 LEFT JOIN previous_totals p ON k.country_code=p.country_code
 LEFT JOIN live_totals l ON k.country_code=l.country_code),
 scored AS (
 SELECT country_code,
 if(previous_exists>0,toString(ifNull(previous_snapshot_date_raw,{TARGET_SENTINEL})),{TARGET_SENTINEL_STR}) AS previous_snapshot_date,
 addDays({TODAY_PST},-multiIf(:calendar_mode='CALENDAR_DAYS',1,
 toDayOfWeek({TODAY_PST})=1,3,toDayOfWeek({TODAY_PST})=7,2,1)) AS expected_previous_date,
 if(previous_exists>0,dateDiff('day',previous_snapshot_date_raw,{TODAY_PST}),NULL) AS snapshot_gap_days,
 if(previous_exists>0 AND :calendar_mode='WEEKDAYS',
    {workdays('ifNull(previous_snapshot_date_raw,expected_previous_date)', 'expected_previous_date')},NULL) AS missing_workdays_between,
 :calendar_mode AS calendar_mode,
 'LIVE_PAIR' AS time_basis,
 {CAPTURE_LOCAL} AS queried_at_local,
 target_past_due_count,previous_past_due_count,target_open_count,previous_open_count,
 multiIf(:calendar_mode NOT IN ('WEEKDAYS','CALENDAR_DAYS'),'INVALID_PAIR',
 invalid_facts>0 OR target_open_count<0 OR target_past_due_count<0 OR target_past_due_count>target_open_count
 OR previous_open_count<0 OR previous_past_due_count<0 OR previous_past_due_count>previous_open_count,
 'DATA_ERROR',previous_exists=0,'INSUFFICIENT',target_open_count=0,'NO_READABLE_ROWS',
 previous_open_count=0,'INVALID_DENOMINATOR','OK') AS data_status,
 {ratio('target_past_due_count','target_open_count')} AS target_past_due_ratio,
 {ratio('previous_past_due_count','previous_open_count')} AS previous_past_due_ratio
 FROM joined),
 metrics AS (
 SELECT country_code,previous_snapshot_date,toString(expected_previous_date) AS expected_previous_snapshot_date,
 snapshot_gap_days,missing_workdays_between,calendar_mode,time_basis,queried_at_local,
 target_past_due_count,previous_past_due_count,target_open_count,previous_open_count,
 data_status,target_past_due_ratio,previous_past_due_ratio,
 target_past_due_ratio-previous_past_due_ratio AS percentage_point_change,
 {ratio('toDecimal256(target_past_due_count,0)*previous_open_count-toDecimal256(previous_past_due_count,0)*target_open_count',
        'toDecimal256(previous_past_due_count,0)*target_open_count')} AS relative_ratio_change,
 multiIf(data_status!='OK','NOT_EVALUABLE',
 previous_open_count<=0 OR target_open_count<=0,'NOT_EVALUABLE',
 previous_past_due_count=0,if(target_past_due_count>0,'ZERO_BASELINE_INCREASE','NORMAL'),
 (toDecimal256(target_past_due_count,0)*previous_open_count
 -toDecimal256(previous_past_due_count,0)*target_open_count)
 >= toDecimal256(:relative_change_threshold,18)*previous_past_due_count*target_open_count,
 'TRIGGERED','NORMAL') AS business_status
 FROM scored)
 SELECT * FROM metrics"""


def add_live_pair_report(doc):
    add_entity(doc, PARENT, INPUTS, [n for n, _ in INPUTS])
    add_entity(doc, CHILD, LIVE_PAIR_FIELDS,
               ['scope-key', 'country-code', 'vendor-code', 'record-type', 'dimension', 'row-kind', 'eta-value'])
    add_collection(doc, PARENT, 'rows', CHILD, LIVE_PAIR_FIELDS, [n for n, _ in INPUTS], report_sql())
    doc[':execution'][':resolvers'][RID][K(':description')] = (
        'LIVE_PAIR structured report: snapshot-isomorphic live detail as T versus previous '
        'WEEKDAYS snapshot as P. Same modules as report-query; target-snapshot-date is sentinel '
        '1970-01-01 (not a business snapshot). Never writes vendor_past_due_daily.')
    doc[':execution'][':resolvers'][RID][K(':pagination')][K(':default')] = 1000
    doc[':vocabulary'][':entities'][PARENT][K(':entity/description')] = (
        'Daily live-pair report request: CURRENT isomorphic aggregate vs previous weekday snapshot.')
    doc[':vocabulary'][':entities'][CHILD][K(':entity/description')] = (
        'LIVE_PAIR report facts. Display previous-snapshot-date → live(queried-at-local); '
        'do not present target-snapshot-date 1970-01-01 as period T.')
    doc[':vocabulary'][':attributes'][K(':' + CHILD + '/time-basis')][K(':attribute/description')] = (
        'Always LIVE_PAIR for this capability.')

    requested_id = [name for name, _ in REQUESTED_INPUTS]
    add_entity(doc, REQUESTED_PARENT, REQUESTED_INPUTS, requested_id)
    requested_fields = LIVE_PAIR_FIELDS + PAGE_FIELDS
    add_entity(doc, REQUESTED_CHILD, requested_fields,
               ['scope-key', 'country-code', 'vendor-code', 'record-type', 'dimension', 'row-kind', 'eta-value'])
    add_collection(doc, REQUESTED_PARENT, 'rows', REQUESTED_CHILD, requested_fields,
                   requested_id, report_sql(requested=True))
    doc[':execution'][':resolvers'][REQUESTED_RID][K(':description')] = (
        'Paged LIVE_PAIR reports supporting all-sign Top N and exact Vendor sets. '
        'COUNTRY_CONTROL repeats on every page; match the fingerprint and unique ordinals.')

    add_entity(doc, MONITOR_PARENT, MONITOR_INPUTS, [n for n, _ in MONITOR_INPUTS])
    add_entity(doc, MONITOR_CHILD, MONITOR_FIELDS, ['country-code', 'calendar-mode'])
    # Collection name "countries" → resolver ..._countries
    add_collection(doc, MONITOR_PARENT, 'countries', MONITOR_CHILD, MONITOR_FIELDS,
                   [n for n, _ in MONITOR_INPUTS], monitor_sql(), sort='country-code')
    doc[':execution'][':resolvers'][MONITOR_RID][K(':description')] = (
        'LIVE_PAIR Country monitor: live isomorphic Country PD/Open versus previous weekday '
        'snapshot; trigger threshold same as completed-pair monitor.')
    doc[':vocabulary'][':entities'][MONITOR_PARENT][K(':entity/description')] = (
        'Daily live-pair Country trigger scan.')
    doc[':vocabulary'][':entities'][MONITOR_CHILD][K(':entity/description')] = (
        'Per-Country LIVE_PAIR trigger metrics and statuses.')
    for name, description in {
        'time-basis': 'Always LIVE_PAIR.',
        'data-status': 'OK, INSUFFICIENT, NO_READABLE_ROWS, INVALID_DENOMINATOR, DATA_ERROR or INVALID_PAIR.',
        'expected-previous-snapshot-date': 'Previous date on the requested business calendar.',
        'snapshot-gap-days': 'Calendar days from actual previous date to live business date; null without a baseline.',
        'missing-workdays-between': 'Weekdays absent between actual and expected baseline dates; null for CALENDAR_DAYS or absent baseline.',
        'business-status': 'NORMAL / TRIGGERED / ZERO_BASELINE_INCREASE / NOT_EVALUABLE.',
        'previous-snapshot-date': 'Resolved previous WEEKDAYS snapshot; not meaningful when INSUFFICIENT.',
        'queried-at-local': 'Live T capture time in America/Los_Angeles.',
    }.items():
        doc[':vocabulary'][':attributes'][K(':' + MONITOR_CHILD + '/' + name)][K(':attribute/description')] = description
    for name in ('snapshot-gap-days', 'missing-workdays-between'):
        doc[':vocabulary'][':attributes'][K(':' + MONITOR_CHILD + '/' + name)][K(':attribute/nullable?')] = True
    doc[':publication'][K(':release/version')] = '3.8.0'
    doc[':publication'][K(':source/revision')] = 12
    return doc
