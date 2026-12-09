# Vendor name search

Use this for current Vendor identities and measurements. Keep the user's
Country, Vendor qualifiers and metric filters throughout the request.

1. Route explicit group searches, such as asking which Vendor numbers match a
   name, straight to [vendor-name-search-query.eql](vendor-name-search-query.eql)
   in WORDS mode. For ordinary names start with live-current.md's exact lookup.
   Send only name tokens with a verified NO_READABLE_MATCH to WORDS. A query
   error or incomplete read needs its own recovery. Use the specific EQL example
   once the resolver is known. Keep exact matches and handle exact ambiguities
   independently.
2. Send the original name text and the same Country list as the exact lookup.
   WORDS treats spaces and punctuation as separators and folds ASCII case.
   Every complete input word must occur in the Vendor name. NORMALIZED_NAME
   means the word sequences agree. ALL_WORDS permits additional words in the
   Vendor name. Both are name candidates from readable current rows.
3. For identity questions, list candidate names, countries and numbers. For
   metrics, use a single candidate or, for group/open-ended wording, all of a
   small clear set of up to five candidates within the requested Country
   scope. Identify the selection and report per Vendor. If the user means a
   specific account or the Country is unclear and multiple countries match,
   ask which one before resolving that token. With a broad match,
   show a few options and ask for a qualifier, or read all pages
   when the user explicitly requests all matching identities. Keep countries
   separate. Continue with unrelated resolved Vendors while asking.
4. Batch the names still unmatched after a complete WORDS search into
   SUGGESTIONS to offer names with one nearby spelling. It works on
   ASCII words of at least five letters and retains the other query words.
   Require user selection for every suggestion. If neither search finds a
   candidate, ask for a distinguishing word or Vendor number. Report an
   unavailable search as such, including when the capability is absent. If Atlas
   fails, state that the candidate query failed, keep any independently verified
   results, and include the Atlas reference when available.
5. Batch the selected Country + Vendor codes in current-v2. Use the result's
   coverage to distinguish a known Vendor with no readable metrics from a
   measured zero. For follow-ups such as "the commercial one", narrow the
   previously returned candidates and keep the requested metrics and Country.
   Compute a total only for an explicitly requested, verified set.

Inputs are JSON strings for nonempty countries and up to 20 distinct name
tokens per call. Batch larger lists and retain the input-to-result mapping.
Each input needs at least one whole word of two or more characters with a letter.
Use page-after-ordinal 0 and page-size 50 initially. Every page repeats
CONTROL at ordinal 0. Reconcile scope, fingerprint, returned counts and unique
ordinals before judging completeness. Use next-after-ordinal while has-more
is true. Each candidate-count covers the whole result for that original name.
An OK control with a complete result and no candidate for a token means no
readable match in that Country scope. The resolver reads Vendor names from
current detail, so results establish name matches within that data. They do
not establish corporate affiliation or a complete Vendor registry.
