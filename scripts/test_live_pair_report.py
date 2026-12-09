#!/usr/bin/env python3
"""Live-pair report SQL fixtures (local chdb only; not Atlas JDBC)."""
import json
import re
import tempfile
import unittest
from pathlib import Path

from edn_io import read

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

    def test_sql_text_has_no_insert(self):
        q = self.doc[':execution'][':bindings'][RID + '-sql'][':binding/implementation'][':query']
        self.assertNotIn('INSERT', q.upper())
        self.assertIn('LIVE_PAIR', q)
        self.assertIn('from_acct_no IS NOT NULL', q)
        self.assertIn("'1970-01-01'", q)
        self.assertIn('formatDateTime', q)
        mon = self.doc[':execution'][':bindings'][MID + '-sql'][':binding/implementation'][':query']
        self.assertIn('toString(previous_snapshot_date_raw)', mon)
        attrs = self.doc[':vocabulary'][':attributes']
        self.assertEqual(attrs[':pastdue.live-pair-monitor-fact/previous-snapshot-date'][':attribute/type'], ':string')
        self.assertEqual(attrs[':pastdue.live-pair-monitor-fact/queried-at-local'][':attribute/type'], ':string')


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
        self.assertIn(ca['business_status'],
                      ('NORMAL', 'TRIGGERED', 'ZERO_BASELINE_INCREASE'))
        self.assertEqual(ca['data_status'], 'OK')


if __name__ == '__main__':
    unittest.main()
