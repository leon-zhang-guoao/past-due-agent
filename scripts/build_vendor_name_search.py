"""Find Vendor name candidates in the readable CURRENT detail scope."""
from build_analysis_contract import NOW_PST, add_collection, add_entity
from build_live_current import string_array_cte
from build_v31_contract import scope_key
from edn_io import K

PARENT = 'pastdue.vendor-name-search-query'
CHILD = 'pastdue.vendor-name-search-fact'
RID = 'pastdue_v3_vendor_name_search_query_rows'
INPUTS = [('countries-json', 'string'), ('vendor-names-json', 'string'),
          ('search-mode', 'string'), ('page-after-ordinal', 'integer'), ('page-size', 'integer')]
FIELDS = [
    ('scope-key', 'string'), ('record-type', 'string'), ('scope-status', 'string'),
    ('requested-token', 'string'), ('country-code', 'string'), ('vendor-code', 'integer'),
    ('vendor-name', 'string'), ('match-kind', 'string'), ('candidate-count', 'integer'),
    ('requested-input-count', 'integer'), ('expected-record-count', 'integer'),
    ('row-ordinal', 'integer'), ('page-record-count', 'integer'), ('next-after-ordinal', 'integer'),
    ('has-more', 'boolean'), ('result-fingerprint', 'string'), ('queried-at-local', 'string'),
]


def search_sql():
    # Fold ASCII case like the exact resolver, leaving non-ASCII text intact.
    # Use bounded ASCII edit checks for suggestions on older ClickHouse builds.
    return 'WITH '+string_array_cte('countries_json', 'countries', True)+string_array_cte(
        'vendor_names_json', 'names')+r"""
 (s -> extractAll(translate(s,'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz'),
 '[\\p{L}\\p{M}\\p{N}]+')) AS name_words,
 ((s,i) -> concat(substring(s,1,i-1),substring(s,i+1))) AS remove_letter,
 ((s,i) -> concat(substring(s,1,i-1),substring(s,i+1,1),substring(s,i,1),substring(s,i+2))) AS swap_letters,
 ((a,b) -> multiIf(length(a)=length(b),
     arrayExists(i -> remove_letter(a,i)=remove_letter(b,i) OR swap_letters(a,i)=b,
                 range(1,length(a)+1)),
   length(a)=length(b)+1, arrayExists(i -> remove_letter(a,i)=b,range(1,length(a)+1)),
   length(b)=length(a)+1, arrayExists(i -> remove_letter(b,i)=a,range(1,length(b)+1)),
   false)) AS one_edit,
 input_control AS (
 SELECT multiIf(NOT (SELECT valid FROM countries) OR empty((SELECT values FROM countries)),
                'INVALID_COUNTRIES',
 NOT (SELECT valid FROM names) OR empty((SELECT values FROM names))
 OR length((SELECT values FROM names))>20
 OR NOT arrayAll(s -> length(s)<=256,(SELECT values FROM names)),
 'INVALID_NAMES',
 :search_mode NOT IN ('WORDS','SUGGESTIONS'),'INVALID_SEARCH_MODE',
 :page_after_ordinal<0 OR :page_size NOT BETWEEN 1 AND 199,'INVALID_PAGE','OK') AS input_status),
 requests AS (
 SELECT arrayMap(s -> tuple(s,name_words(s)),(SELECT values FROM names)) AS requested),
 vendor_names AS (
 SELECT DISTINCT country_code,toInt64(ifNull(from_acct_no,0)) AS vendor_code,
        ifNull(vendor_name,'') AS vendor_display_name
 FROM past_due.past_due_detail_view
 WHERE (SELECT input_status FROM input_control)='OK'
 AND country_code IN (SELECT arrayJoin(values) FROM countries)
 AND toInt64(ifNull(from_acct_no,0))>0 AND notEmpty(ifNull(vendor_name,''))),
 comparisons AS (
 SELECT country_code,vendor_code,vendor_display_name,name_words(vendor_display_name) AS words,
 arrayJoin((SELECT requested FROM requests)) AS original,
 original.1 AS requested_token,original.2 AS terms,
 arrayFilter(t -> NOT has(words,t),terms) AS missing,
 multiIf(empty(missing) AND words=terms,1,empty(missing),2,3) AS match_priority
 FROM vendor_names
 WHERE notEmpty(terms) AND arrayExists(t -> lengthUTF8(t)>=2 AND match(t,'\\p{L}'),terms)
 AND if(:search_mode='WORDS',empty(missing),
        length(missing)=1 AND match(missing[1],'^[a-z]{5,32}$')
        AND arrayExists(w -> match(w,'^[a-z]{4,33}$')
        AND abs(toInt64(length(w))-toInt64(length(missing[1])))<=1
        AND one_edit(missing[1],w),words))),
 candidates AS (
 SELECT requested_token,country_code,vendor_code,min(tuple(match_priority,vendor_display_name)) AS hit
 FROM comparisons GROUP BY requested_token,country_code,vendor_code),
 ranked AS (
 SELECT requested_token,country_code,vendor_code,hit.2 AS vendor_name,
 multiIf(hit.1=1,'NORMALIZED_NAME',hit.1=2,'ALL_WORDS','SPELLING_SUGGESTION') AS match_kind,
 toInt64(count() OVER (PARTITION BY requested_token)) AS candidate_count,
 toInt64(row_number() OVER (ORDER BY requested_token,hit.1,country_code,vendor_code)) AS row_ordinal
 FROM candidates),
 result_rows AS (
 SELECT 'CANDIDATE' AS record_type,'OK' AS scope_status,requested_token,
 country_code,vendor_code,vendor_name,match_kind,candidate_count,row_ordinal FROM ranked
 UNION ALL
 SELECT 'CONTROL',input_status,'','',toInt64(0),'','',toInt64(0),toInt64(0) FROM input_control),
 measured AS (
 SELECT *,toInt64(count() OVER ()) AS expected_record_count,
 toString(groupBitXor(cityHash64(toJSONString(tuple(record_type,scope_status,
 requested_token,country_code,vendor_code,vendor_name,match_kind,candidate_count)))) OVER ()) AS result_fingerprint
 FROM result_rows),
 paged AS (
 SELECT * FROM measured WHERE row_ordinal=0
 OR (row_ordinal>:page_after_ordinal AND row_ordinal<=:page_after_ordinal+:page_size))
 SELECT *,"""+scope_key([name for name, _ in INPUTS[:-2]])+f""" AS scope_key,
 toString({NOW_PST}) AS queried_at_local,
 toInt64(length((SELECT values FROM names))) AS requested_input_count,
 toInt64(count() OVER ()) AS page_record_count,
 if(expected_record_count-1>:page_after_ordinal+:page_size,toInt64(:page_after_ordinal+:page_size),toInt64(0)) AS next_after_ordinal,
 CAST(expected_record_count-1>:page_after_ordinal+:page_size AS Bool) AS has_more FROM paged"""


def add_vendor_name_search(doc):
    inputs = [name for name, _ in INPUTS]
    add_entity(doc, PARENT, INPUTS, inputs)
    add_entity(doc, CHILD, FIELDS, ['scope-key', 'row-ordinal'])
    add_collection(doc, PARENT, 'rows', CHILD, FIELDS, inputs, search_sql())
    description = ('Find readable CURRENT Vendor name candidates by complete words. '
                   'Spelling suggestions require a separate search mode and user selection. '
                   'Rows carry identity and match evidence only.')
    doc[':execution'][':resolvers'][RID][K(':description')] = description
    doc[':vocabulary'][':entities'][PARENT][K(':entity/description')] = description
    doc[':publication'][K(':release/version')] = '3.9.0'
    doc[':publication'][K(':source/revision')] = 13
