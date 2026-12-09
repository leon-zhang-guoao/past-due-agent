"""Test the shipped Vendor search binding with synthetic CURRENT detail."""
import json
import unittest

from build_vendor_name_search import CHILD, FIELDS, INPUTS, PARENT, RID
from edn_io import read
import test_sql_fixtures as fixtures


class SearchContract(unittest.TestCase):
    def test_example_matches_shipped_resolver(self):
        example = read(fixtures.ROOT / 'skill/pastdue-analysis/references/vendor-name-search-query.eql')
        graph = read(fixtures.ROOT / 'atlas/charts/pastdue.edn')
        resolver = graph[':execution'][':resolvers'][RID]
        self.assertEqual(set(example[':entity']), set(resolver[':input']))
        self.assertEqual(example[':query'], resolver[':output'])
        self.assertEqual(resolver[':effect'], ':read')
        self.assertEqual(set(resolver[':input']), {f':{PARENT}/{name}' for name, _ in INPUTS})
        self.assertEqual(set(resolver[':output'][0][f':{PARENT}/rows']),
                         {f':{CHILD}/{name}' for name, _ in FIELDS})


@unittest.skipIf(fixtures.session is None, 'chdb missing; SQL NOT VERIFIED')
class SearchSQL(unittest.TestCase):
    setUpClass = classmethod(fixtures.SQLFixtures.setUpClass.__func__)
    tearDownClass = classmethod(fixtures.SQLFixtures.tearDownClass.__func__)
    sql = fixtures.SQLFixtures.sql

    @classmethod
    def setUpClass(cls):
        fixtures.SQLFixtures.setUpClass.__func__(cls)
        cls.db.query("""INSERT INTO past_due.past_due_detail_view VALUES
            ('CA',100,'Lenovo Canada - Commercial','NR','EDI',1,'LATE'),
            ('CA',100,'LENOVO COMMERCIAL','SH','EDI',0,'OPEN'),
            ('CA',101,'Lenovo Canada - Consumer','RQ','EDI',1,'LATE'),
            ('CA',102,'Lenovo Global Technology (Canada) Inc.','SH','EDI',1,'LATE'),
            ('US',100,'Lenovo US - Commercial','NR','EDI',1,'LATE'),
            ('CA',0,'Lenovo unassigned','NR','EDI',1,'LATE'),
            ('CA',110,'ACME—Commercial Distribution','NS','EDI',1,'LATE'),
            ('CA',111,'Acme Industrial','DD','EDI',1,'LATE'),
            ('CA',112,'MegaAcme Commercial','NR','EDI',1,'LATE'),
            ('CA',113,'ACME','NR','EDI',1,'LATE'),
            ('CA',115,'Jin 联想','NR','EDI',1,'LATE'),
            ('CA',116,'Acme Commercial Distribution','NS','EDI',1,'LATE'),
            ('CA',117,'Acme Commercial-Services','NR','EDI',1,'LATE'),
            ('CA',118,'Lenova Canada - Commercial','NR','EDI',1,'LATE'),
            ('CA',120,'Lenova Canada - Consumer','NR','EDI',1,'LATE'),
            ('US',201,'HP INC.','NR','EDI',1,'LATE'),
            ('CA',202,'HP Canada','SH','EDI',1,'LATE'),
            ('CA',203,'HPE Canada','SH','EDI',1,'LATE')""".replace('\n', ' '))

    def search(self, names, mode='WORDS', countries=('CA',), **params):
        return self.sql(RID, countries_json=json.dumps(countries, ensure_ascii=False),
                        vendor_names_json=json.dumps(names, ensure_ascii=False),
                        search_mode=mode, _atlas_narrow=True,
                        **{'page_size': 50, **params})

    def test_any_vendor_name_and_all_qualifiers(self):
        rows = self.search(['LENOVO', 'acme Commercial', '联想', 'Unknown Brand'])
        hits = [(r['requested_token'], int(r['vendor_code']), int(r['candidate_count']))
                for r in rows[1:]]
        self.assertEqual(hits, [('LENOVO', 100, 3), ('LENOVO', 101, 3), ('LENOVO', 102, 3),
                               ('acme Commercial', 110, 3), ('acme Commercial', 116, 3),
                               ('acme Commercial', 117, 3), ('联想', 115, 1)])
        self.assertEqual(int(rows[0]['requested_input_count']), 4)
        self.assertEqual(rows[1]['country_code'], 'CA')
        self.assertEqual([int(r['vendor_code']) for r in self.search(['meacme'])[1:]], [])

    def test_normalized_punctuation_and_exact_match_does_not_hide_group(self):
        rows = self.search(['ACME', 'lenovo commercial'])
        self.assertEqual([(int(r['vendor_code']), r['match_kind']) for r in rows[1:]],
                         [(113, 'NORMALIZED_NAME'), (110, 'ALL_WORDS'), (111, 'ALL_WORDS'),
                          (116, 'ALL_WORDS'), (117, 'ALL_WORDS'), (100, 'NORMALIZED_NAME')])
        self.assertEqual(rows[-1]['vendor_name'], 'LENOVO COMMERCIAL')

    def test_country_and_code_are_identity_together(self):
        rows = self.search(['Lenovo Commercial'], countries=('CA', 'US'))
        self.assertEqual({(r['country_code'], int(r['vendor_code'])) for r in rows[1:]},
                         {('CA', 100), ('US', 100)})

    def test_original_hp_request_returns_whole_word_candidates(self):
        countries = ('US', 'CA')
        exact = self.sql('pastdue_v3_vendor_identity_query_rows',
                         countries_json=json.dumps(countries), vendor_names_json='["hp"]',
                         page_size=50, _atlas_narrow=True)
        self.assertEqual([r['scope_status'] for r in exact], ['OK', 'NO_READABLE_MATCH'])
        rows = self.search(['hp'], countries=countries)
        self.assertEqual(rows[0]['scope_status'], 'OK')
        self.assertEqual([(r['country_code'], int(r['vendor_code']), r['match_kind'])
                          for r in rows[1:]], [('CA', 202, 'ALL_WORDS'), ('US', 201, 'ALL_WORDS')])

    def test_suggestions_are_marked_and_respect_the_other_words(self):
        for spelling in ('Lenvo', 'Lenvoo', 'Lenovoo', 'lenovp'):
            with self.subTest(spelling=spelling):
                rows = self.search([spelling + ' Commercial'], mode='SUGGESTIONS')
                codes = {int(r['vendor_code']) for r in rows[1:]}
                self.assertIn(100, codes)
                self.assertNotIn(101, codes)
                self.assertEqual({r['match_kind'] for r in rows[1:]}, {'SPELLING_SUGGESTION'})
        self.assertEqual(len(self.search(['Lenvo Commercial'])), 1)
        self.assertEqual(len(self.search(['Acne'], mode='SUGGESTIONS')), 1)

    def test_paging_keeps_count_fingerprint_and_scope(self):
        full = self.search(['ACME'])
        first = self.search(['ACME'], page_size=2)
        second = self.search(['ACME'], page_size=3, page_after_ordinal=first[0]['next_after_ordinal'])
        self.assertTrue(first[0]['has_more'])
        self.assertFalse(second[0]['has_more'])
        for key in ('result_fingerprint', 'scope_key', 'expected_record_count'):
            self.assertEqual(first[0][key], second[0][key])
        self.assertEqual([r['vendor_code'] for r in first + second[1:]],
                         [r['vendor_code'] for r in full])

    def test_invalid_requests_never_expand_scope(self):
        base = dict(countries_json='["CA"]', vendor_names_json='["Lenovo"]',
                    search_mode='WORDS', page_size=50, _atlas_narrow=True)
        for key, value in (('countries_json', '[]'), ('countries_json', '[null]'),
                           ('vendor_names_json', '[]'), ('vendor_names_json', '[" "]'),
                           ('vendor_names_json', '[1]'), ('vendor_names_json', 'bad'),
                           ('vendor_names_json', json.dumps([str(i) for i in range(21)])),
                           ('search_mode', 'INVALID'), ('page_size', 200)):
            with self.subTest(key=key, value=value):
                rows = self.sql(RID, **{**base, key: value})
                self.assertEqual(len(rows), 1)
                self.assertTrue(rows[0]['scope_status'].startswith('INVALID_'))
        self.assertEqual(len(self.search(['%_.*', '100', 'a'])), 1)

    def test_candidates_feed_the_same_current_metrics_as_known_codes(self):
        candidates = self.search(['Lenovo Commercial'])[1:]
        args = dict(country_code='CA', denominator_scope='WITHIN_VENDOR', page_size=50)
        measure = 'pastdue_v3_current_v2_query_rows'
        by_name = self.sql(measure, vendor_codes_json=json.dumps(
            [int(row['vendor_code']) for row in candidates]), **args)
        by_code = self.sql(measure, vendor_codes_json='[100]', **args)
        for rows in (by_name, by_code):
            for row in rows:
                row.pop('queried_at_local')
        self.assertEqual(by_name, by_code)
        buckets = {r['eta_code']: int(r['past_due_count']) for r in by_name if r['record_type'] == 'FACT'}
        self.assertEqual(buckets, {'NR': 1, 'SH': 0})


if __name__ == '__main__':
    unittest.main()
