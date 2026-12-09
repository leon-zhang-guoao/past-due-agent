#!/usr/bin/env python3
"""Live-pair report SQL fixtures (local chdb only; not Atlas JDBC)."""
import json
import re
import tempfile
import unittest
from pathlib import Path

from edn_io import read
from build_live_pair_report import (
    CHILD, INPUTS, MONITOR_CHILD, MONITOR_FIELDS, MONITOR_INPUTS, MONITOR_PARENT,
    LIVE_PAIR_FIELDS, PAGE_FIELDS, PARENT, REQUESTED_CHILD, REQUESTED_INPUTS,
    REQUESTED_PARENT, REQUESTED_RID,
)

try:
    from chdb import session
except ImportError:
    session = None

ROOT = Path(__file__).resolve().parents[1]
RID = 'pastdue_v3_live_pair_report_query_rows'
MID = 'pastdue_v3_live_pair_monitor_query_countries'


class LivePairReportContract(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.doc = read(ROOT / 'atlas/charts/pastdue.edn')

    def test_resolver_binding_exists(self):
        self.assertIn(RID + '-sql', self.doc[':execution'][':bindings'])
        self.assertIn(MID + '-sql', self.doc[':execution'][':bindings'])
        self.assertIn(REQUESTED_RID + '-sql', self.doc[':execution'][':bindings'])

    def test_bindings_are_read_only_and_temporal_fields_are_strings(self):
        for rid in (RID, MID, REQUESTED_RID):
            binding = self.doc[':execution'][':bindings'][rid + '-sql']
            self.assertEqual(binding[':binding/effect'], ':read')
            self.assertNotIn('INSERT', binding[':binding/implementation'][':query'].upper())
        attrs = self.doc[':vocabulary'][':attributes']
        for child in (CHILD, MONITOR_CHILD, REQUESTED_CHILD):
            for field in ('previous-snapshot-date', 'queried-at-local'):
                self.assertEqual(attrs[f':{child}/{field}'][':attribute/type'], ':string')

    def test_published_eql_projections_match_the_graph(self):
        refs = ROOT / 'skill/pastdue-analysis/references'
        for parent, child, inputs, fields, join in (
            (MONITOR_PARENT, MONITOR_CHILD, MONITOR_INPUTS, MONITOR_FIELDS, 'countries'),
            (PARENT, CHILD, INPUTS, LIVE_PAIR_FIELDS, 'rows'),
            (REQUESTED_PARENT, REQUESTED_CHILD, REQUESTED_INPUTS, LIVE_PAIR_FIELDS + PAGE_FIELDS, 'rows'),
        ):
            with self.subTest(parent=parent):
                example = read(refs / f"{parent.split('.')[1]}.eql")
                self.assertEqual(set(example[':entity']), {f':{parent}/{name}' for name, _ in inputs})
                self.assertEqual(set(example[':query'][0][f':{parent}/{join}']),
                                 {f':{child}/{name}' for name, _ in fields})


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
        cls.db.query(
            "INSERT INTO past_due.vendor_past_due_daily VALUES "
            "('CA','2026-10-23',10,'Acme','NR','EDI',5,50),"
            "('CA','2026-10-23',10,'Acme','SH','EDI',5,50),"
            "('CA','2026-10-26',10,'Acme','NR','EDI',8,50),"
            "('CA','2026-10-26',10,'Acme','SH','EDI',2,50),"
            "('CA','2026-10-24',10,'Acme','NR','EDI',99,50)")
        cls.db.query(
            'CREATE TABLE past_due.past_due_detail_view ('
            'country_code String, from_acct_no Nullable(Int64), vendor_name String, '
            'eta_code String, source String, is_pastdue Int64, alert_type String) '
            'ENGINE=Memory')
        cls.db.query(
            "INSERT INTO past_due.past_due_detail_view VALUES "
            "('CA',10,'Acme','NR','EDI',1,'LATE'),"
            "('CA',10,'Acme','NR','EDI',1,'LATE'),"
            "('CA',10,'Acme','NR','EDI',1,'LATE'),"
            "('CA',10,'Acme','NR','EDI',0,'OPEN'),"
            "('CA',10,'Acme','SH','EDI',1,'LATE'),"
            "('CA',10,'Acme','SH','EDI',0,'OPEN'),"
            "('CA',NULL,'Ghost','NR','EDI',1,'LATE')")

    @classmethod
    def tearDownClass(cls):
        del cls.db
        cls.tmp.cleanup()

    def sql(self, rid, today='2026-10-27', *, atlas_order=True, **overrides):
        b = self.doc[':execution'][':bindings'][rid + '-sql']
        params = {
            'country_code': 'CA', 'calendar_mode': 'WEEKDAYS',
            'selection_mode': 'POSITIVE_TOP_N', 'top_n': 10, 'vendor_code': 0,
            'relative_change_threshold': '0.10',
            'vendor_codes_json': '[]', 'page_after_ordinal': 0, 'page_size': 50,
        }
        params.update(overrides)

        def replace(m):
            x = params[m.group(1)]
            if m.group(1) in ('top_n', 'vendor_code', 'page_after_ordinal', 'page_size'):
                return str(x)
            if m.group(1) == 'relative_change_threshold':
                return 'toDecimal128(' + repr(str(x)) + ',18)'
            return "'" + str(x).replace("'", "''") + "'"

        q = b[':binding/implementation'][':query']
        q = re.sub(
            r"'(?:''|[^'])*'|:([a-zA-Z_][a-zA-Z0-9_]*)",
            lambda m: m.group(0) if m.group(1) is None else replace(m), q)
        q = q.replace("toDate(now('America/Los_Angeles'))", f"toDate('{today}')")
        if atlas_order:
            sort_key, direction = self.doc[':execution'][':resolvers'][rid][':sort'][':default']
            column = b[':binding/output-map'][sort_key]
            limit = self.doc[':execution'][':resolvers'][rid][':pagination'][':default']
            q += f" ORDER BY {column} {direction[1:].upper()} LIMIT {limit}"
        return json.loads(str(self.db.query(q + ' FORMAT JSON', 'CSV')))['data']

    def test_monday_previous_is_friday(self):
        rows = self.sql(RID, today='2026-10-26')
        control = next(r for r in rows if r['record_type'] == 'COUNTRY_CONTROL')
        self.assertEqual(str(control['previous_snapshot_date'])[:10], '2026-10-23')
        self.assertEqual(str(control['target_snapshot_date'])[:10], '1970-01-01')
        self.assertEqual(control.get('time_basis') or control.get('time-basis'), 'LIVE_PAIR')

    def test_t_buckets_match_isomorphic_select(self):
        rows = self.sql(RID, today='2026-10-27', selection_mode='SINGLE_VENDOR',
                        vendor_code=10, top_n=1)
        metrics = next(r for r in rows if r['record_type'] == 'VENDOR_METRICS')
        self.assertEqual(int(metrics['target_past_due_count']), 4)
        self.assertEqual(int(metrics['target_open_count']), 6)
        self.assertEqual(int(metrics['previous_past_due_count']), 10)
        control = next(r for r in rows if r['record_type'] == 'COUNTRY_CONTROL')
        self.assertEqual(int(control['target_country_past_due_count']), 4)

    def test_missing_previous_insufficient(self):
        self.db.query(
            "INSERT INTO past_due.vendor_past_due_daily VALUES "
            "('XX','2026-10-26',1,'Only','NR','EDI',1,10)")
        rows = self.sql(RID, today='2026-10-20', country_code='XX')
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['scope_status'], 'INSUFFICIENT_PREVIOUS')

    def test_monitor_trigger_fields(self):
        rows = self.sql(MID, today='2026-10-27')
        ca = next(r for r in rows if r['country_code'] == 'CA')
        self.assertEqual(str(ca['previous_snapshot_date'])[:10], '2026-10-26')
        self.assertEqual(ca['time_basis'], 'LIVE_PAIR')
        self.assertEqual(int(ca['target_past_due_count']), 4)
        self.assertEqual(int(ca['previous_past_due_count']), 10)
        self.assertEqual(ca['business_status'], 'TRIGGERED')
        self.assertEqual(ca['data_status'], 'OK')
        self.assertRegex(ca['queried_at_local'], r'^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$')

    def test_weekend_is_not_a_missing_weekday(self):
        expected = {
            '2026-10-25': ('2026-10-23', '2026-10-23', 2, 0),
            '2026-10-26': ('2026-10-23', '2026-10-23', 3, 0),
            '2026-10-28': ('2026-10-26', '2026-10-27', 2, 1),
        }
        for today, dates in expected.items():
            with self.subTest(today=today):
                row = next(r for r in self.sql(MID, today=today) if r['country_code'] == 'CA')
                self.assertEqual((row['previous_snapshot_date'], row['expected_previous_snapshot_date'],
                                  int(row['snapshot_gap_days']), int(row['missing_workdays_between'])), dates)

    def test_no_readable_live_rows_are_not_a_zero_pair(self):
        self.db.query("INSERT INTO past_due.vendor_past_due_daily VALUES "
                      "('EMPTY','2026-10-26',1,'Empty','NR','EDI',1,10)")
        control = next(r for r in self.sql(MID) if r['country_code'] == 'EMPTY')
        self.assertEqual((control['data_status'], control['business_status']),
                         ('NO_READABLE_ROWS', 'NOT_EVALUABLE'))
        for rid in (RID, REQUESTED_RID):
            rows = self.sql(rid, country_code='EMPTY')
            self.assertEqual([r['scope_status'] for r in rows], ['NO_READABLE_ROWS'])

    def test_bad_buckets_do_not_cancel_out_in_country_totals(self):
        self.db.query("INSERT INTO past_due.vendor_past_due_daily VALUES "
                      "('BAD','2026-10-26',1,'One','NR','EDI',5,4),"
                      "('BAD','2026-10-26',2,'Two','NR','EDI',0,10)")
        monitor = next(r for r in self.sql(MID) if r['country_code'] == 'BAD')
        self.assertEqual(monitor['data_status'], 'DATA_ERROR')
        self.assertEqual(monitor['business_status'], 'NOT_EVALUABLE')
        self.assertEqual(self.sql(RID, country_code='BAD')[0]['scope_status'], 'DATA_ERROR')

    def test_requested_top_n_includes_an_improving_vendor_and_preserves_rank(self):
        self.db.query("INSERT INTO past_due.vendor_past_due_daily VALUES "
                      "('REQ','2026-10-26',21,'One','NR','EDI',1,10),"
                      "('REQ','2026-10-26',22,'Two','NR','EDI',1,10)")
        self.db.query("INSERT INTO past_due.past_due_detail_view VALUES "
                      "('REQ',21,'One','NR','EDI',1,'LATE'),"
                      "('REQ',22,'Two','NR','EDI',0,'OPEN')")
        rows = self.sql(REQUESTED_RID, country_code='REQ', selection_mode='TOP_N', top_n=2)
        vendors = [r for r in rows if r['record_type'] == 'VENDOR_METRICS']
        self.assertEqual([(int(r['vendor_code']), int(r['contribution_rank'])) for r in vendors],
                         [(21, 1), (22, 2)])
        self.assertLess(float(vendors[1]['delta_country_contribution']), 0)
        subset = self.sql(REQUESTED_RID, country_code='REQ', selection_mode='VENDOR_SET',
                          top_n=0, vendor_codes_json='[22,999,22]')
        vendor = next(r for r in subset if r['record_type'] == 'VENDOR_METRICS')
        self.assertEqual((int(vendor['vendor_code']), int(vendor['contribution_rank']),
                          int(vendor['target_country_open'])), (22, 2, 2))
        self.assertEqual(int(subset[0]['selected_vendor_count']), 1)

    def test_vendor_set_validation_and_paging(self):
        for raw, scope_status in (('[]', 'INVALID_SELECTION'),
                                  ('["10"]', 'INVALID_VENDOR_SELECTION')):
            with self.subTest(raw=raw):
                rows = self.sql(REQUESTED_RID, selection_mode='VENDOR_SET', top_n=0,
                                vendor_codes_json=raw)
                self.assertEqual([r['scope_status'] for r in rows], [scope_status])
        args = dict(selection_mode='VENDOR_SET', top_n=0, vendor_codes_json='[10]')
        full = self.sql(REQUESTED_RID, **args)
        first = self.sql(REQUESTED_RID, page_size=2, **args)
        second = self.sql(REQUESTED_RID, page_after_ordinal=2, **args)
        self.assertEqual([int(r['row_ordinal']) for r in first], [0, 1, 2])
        self.assertEqual(int(first[0]['next_after_ordinal']), 2)
        self.assertTrue(first[0]['has_more'])
        self.assertFalse(second[0]['has_more'])
        self.assertEqual(first[0]['result_fingerprint'], second[0]['result_fingerprint'])
        self.assertEqual([r['row_ordinal'] for r in first + second[1:]],
                         [r['row_ordinal'] for r in full])


if __name__ == '__main__':
    unittest.main()
