# Contract patterns

EDN for the modelling choices in SKILL.md §5. Each pattern is taken from a graph that is published
and in use. Start a new contract from the complete example in `get_contract_guide` (quickstart),
then add these pieces. For anything not here, read `get_contract_guide` with `part: contract`.

Contents: 1 Where every id goes · 2 Entity and attributes · 3 Lookup by key · 4 Child rows under a
link · 5 Compound keys · 6 To-one links · 7 Entry points · 8 Derived attributes · 9 Metrics ·
10 Saved queries · 11 Capabilities · 12 Query forms · 13 Refusals you will meet

## 1. Where every id goes

A contract that validates lists each piece in several places. When you add one, add it everywhere:

| You add | Also list it in |
|---|---|
| an entity `"ns.thing"` | `:graph/entities`, `:ownership :entities` (value: the graph id) |
| an attribute `:ns.thing/field` | the entity's `:entity/attributes` |
| a resolver `"thing_by_key"` | `:graph/resolvers`, `:ownership :resolvers`, `:execution :selection` (`[:resolver "thing_by_key"] "thing_by_key-sql"`) |
| a binding `"thing_by_key-sql"` | `:execution :bindings`, and the selection entry above |
| a source `"warehouse-db"` | `:execution :sources` (`{:source/kind "sql" :source/effects #{:read}}`); its connection is declared once in the workspace with `declare_source` |
| a term | `:graph/terms`, `:ownership :terms` |

Attribute keys are qualified keywords (`:sales.order/id`); entity, resolver, binding, source and
metric ids are strings.

## 2. Entity and attributes

```edn
;; :vocabulary :entities
"cis.order" {:entity/label "Order"
             :entity/description "A CIS order header: a sales order, a back order or a purchase order to a vendor. Its key is order_no AND order_type: the same number can be a sales order and a PO. Lines, cartons and ETA are linked."
             :entity/identity [:cis.order/order_no :cis.order/order_type]
             :entity/attributes [:cis.order/order_no :cis.order/order_type :cis.order/status ...]
             :entity/synonyms ["SO" "sales order" "PO" "订单" "销售单" "采购单"]}

;; :vocabulary :attributes
:cis.order/order_type {:attribute/label "Order type"
                       :attribute/description "1 sales order, 8 back order, 2 PO, 91 ISG PO, 87 consignment PO."
                       :attribute/type :integer
                       :attribute/nullable? false}
:cis.order/total_order {:attribute/label "Order total"
                        :attribute/description "USD, including freight, excluding tax."
                        :attribute/type :decimal
                        :attribute/nullable? true}
```

Types: `:string :integer :decimal :boolean :date :datetime :json :ref`. `describe_source` reports
each column's `class`; when it says `unknown` (a database domain type), go by its `sql-type`. A
`:ref` attribute also has `:attribute/target` (an entity id) and `:attribute/cardinality`
(`:one` or `:many`).

The description is the only place an agent learns what a code means, which unit an amount is in,
or which way a scale runs. "Status" tells it nothing; "open: in the current tables; closed: moved
to history (shipped, invoiced or deleted)" lets it answer.

## 3. Lookup by key, batched

Every entity gets one resolver that reads its fields from its key. Batched, so a page of fifty
parents costs one query.

```edn
;; :execution :resolvers
"customer_by_key" {:label "Customer"
                   :description "A customer's fields by number (batched)."
                   :effect :read
                   :input [:cis.customer/cust_no]
                   :result/cardinality :one
                   :output [:cis.customer/cust_name :cis.customer/cust_type :cis.customer/discontinued]
                   :batch? true}

;; :execution :bindings
"customer_by_key-sql" {:binding/for [:resolver "customer_by_key"]
                       :binding/source "cis"
                       :binding/effect :read
                       :binding/implementation
                       {:query "select cust_no, cust_name, cust_type, discontinued from v_customer where cust_no in (:ids)"
                        :batch {:parent-key :cis.customer/cust_no :child-fk "cust_no" :placeholder "ids"}}
                       :binding/input-map {:cis.customer/cust_no "ids"}
                       :binding/output-map {:cis.customer/cust_name "cust_name"
                                            :cis.customer/cust_type "cust_type"
                                            :cis.customer/discontinued "discontinued"}}
```

`:batch? true` on the resolver and the `:batch` block on its binding go together; one without the
other is refused (`:execution/batch-mismatch`). The query selects the key column too (`cust_no`),
because that is how the rows are matched back to their parents (`:child-fk`).

## 4. Child rows under a link, batched

A `:many` `:ref` attribute on the parent, and a resolver that returns the children under it. The
list is paged and sorted by Semalith: declare `:pagination` and `:sort`, and do not write
`ORDER BY` or `LIMIT` in the query.

```edn
;; :vocabulary :attributes
:cis.cpo/lines {:attribute/label "Lines"
                :attribute/description "The customer PO's lines."
                :attribute/type :ref
                :attribute/target "cis.cpo_line"
                :attribute/cardinality :many
                :attribute/nullable? true}

;; :execution :resolvers
"cpo_lines" {:label "Customer PO lines"
             :description "A CPO's lines (batched)."
             :effect :read
             :input [:cis.cpo/cpo_id]
             :result/cardinality :many
             :pagination {:default 200 :max 2000}
             :sort {:allowed [:cis.cpo_line/cpo_line_no] :default [:cis.cpo_line/cpo_line_no :asc]}
             :output [{:cis.cpo/lines [:cis.cpo_line/cpo_id :cis.cpo_line/cpo_line_no :cis.cpo_line/qty]}]
             :batch? true}

;; :execution :bindings
"cpo_lines-sql" {:binding/for [:resolver "cpo_lines"]
                 :binding/source "cis"
                 :binding/effect :read
                 :binding/implementation
                 {:query "select cpo_id, cpo_line_no, qty from v_cpo_line where cpo_id in (:cpo_ids)"
                  :batch {:parent-key :cis.cpo/cpo_id :child-fk "cpo_id" :placeholder "cpo_ids"}}
                 :binding/input-map {:cis.cpo/cpo_id "cpo_ids"}
                 :binding/output-map {:cis.cpo/lines "rows"
                                      :cis.cpo_line/cpo_id "cpo_id"
                                      :cis.cpo_line/cpo_line_no "cpo_line_no"
                                      :cis.cpo_line/qty "qty"}}
```

The output map names the ref (`:cis.cpo/lines "rows"`) as well as each child field. A list with no
`:input` at all (every territory, every product on sale) has the same shape with
`:binding/input-map {}` and no batch.

**Batch only when each parent has a page or so of children.** On the batch path the connector
fetches every child of every parent in one query and then cuts each parent's page, so `LIMIT` never
reaches the database. That is right for an order's lines; for a vendor's parts (hundreds of
thousands for a large vendor) it reads all of them to show five. For such a link drop `:batch? true`
and the `:batch` block, and bind the parent key by name instead:

```edn
:binding/implementation {:query "select sku_no, part_no, mfg_partno from part where vend_no = :vend_no"}
:binding/input-map {:sup.vendor/vend_no "vend_no"}
```

Semalith then appends `ORDER BY` and `LIMIT` to that query for each parent. Nesting such a list
under many parents costs one query per parent, so keep it for the parent a question names.

A list that leaves records out (only active products, only the last 90 days) says so in its
description and names where the rest are. An API list declares that in its `:collection` block:

```edn
:collection {:ordering :source-defined
             :paging :none
             :completeness :not-guaranteed
             :bounds {:max-items 10000 :max-response-bytes 4194304 :timeout-ms 30000}
             :scope "Finished products on sale only. Excludes products no longer sold; to find one of those by name, read erp.product/search."}
```

Answers repeat `:scope`, so an empty list tells the agent what was searched.

## 5. Compound keys

When the key has two parts (an order is `order_no` + `order_type`), batch on both. The parent key
and child key are vectors, each key part is passed under its own name, and the placeholder is the
batch of pairs:

```edn
"order_lines-sql" {:binding/for [:resolver "order_lines"]
                   :binding/source "cis"
                   :binding/effect :read
                   :binding/implementation
                   {:query "select order_no, order_type, order_line_no, sku_no, order_qty from v_order_line where (order_no, order_type) in (:keys)"
                    :batch {:parent-key [:cis.order/order_no :cis.order/order_type]
                            :child-fk ["order_no" "order_type"]
                            :placeholder "keys"}}
                   :binding/input-map {:cis.order/order_no "order_no" :cis.order/order_type "order_type"}
                   :binding/output-map {:cis.order/lines "rows"
                                        :cis.order_line/order_no "order_no"
                                        :cis.order_line/order_type "order_type"
                                        :cis.order_line/order_line_no "order_line_no"
                                        :cis.order_line/sku_no "sku_no"
                                        :cis.order_line/order_qty "order_qty"}}
```

The resolver's `:input` is `[:cis.order/order_no :cis.order/order_type]`.

## 6. To-one links

Declare a ref on the parent and resolve it by the parent's foreign key, batched:

```edn
;; :vocabulary :attributes (and list it in the order entity's :entity/attributes)
:cis.order/customer {:attribute/label "Customer"
                     :attribute/description "The customer of a sales or back order."
                     :attribute/type :ref
                     :attribute/target "cis.customer"
                     :attribute/cardinality :one
                     :attribute/nullable? true}

;; :execution :resolvers
"order_customer" {:label "Customer of an order"
                  :description "The order's customer (batched)."
                  :effect :read
                  :input [:cis.order/cust_no]
                  :result/cardinality :one
                  :output [{:cis.order/customer [:cis.customer/cust_no :cis.customer/cust_name]}]
                  :batch? true}

;; :execution :bindings
"order_customer-sql" {:binding/for [:resolver "order_customer"]
                      :binding/source "cis"
                      :binding/effect :read
                      :binding/implementation
                      {:query "select cust_no, cust_name from v_customer where cust_no in (:ids)"
                       :batch {:parent-key :cis.order/cust_no :child-fk "cust_no" :placeholder "ids"}}
                      :binding/input-map {:cis.order/cust_no "ids"}
                      :binding/output-map {:cis.order/customer "rows"
                                           :cis.customer/cust_no "cust_no"
                                           :cis.customer/cust_name "cust_name"}}
```

Agents ask for `{:cis.order/customer [:cis.customer/cust_name]}`. Output only the target's key
inside the link (`{:cis.order/customer [:cis.customer/cust_no]}`) and the target's own lookup by key
(§3) supplies the rest of its fields.

Do not put another entity's attributes, its key included, directly on this entity's rows (an order
resolver that outputs `:cis.customer/cust_no`). A single record looked up by its key may answer, and
so does the Builder's draft `execute_eql`, but on the data plane a record inside a list may carry
only its own entity's attributes, and the query is refused with `record/unknown-attribute`.
`semantic_draft` with `action: query` shows the refusal before you publish.

## 7. Entry points

Users start from what they have: a code, a number, a name with a typo. An entry point is a
resolver with no `:input`, with `:params`, returning a list. Mark it `:curated? true`: the shape is
intended, which also clears the `cut.resolver/unsigned-named-query` warning.

```edn
"ship_method_find" {:label "Ship method by code"
                    :description "A ship method by its code (FG …)."
                    :effect :read
                    :input []
                    :result/cardinality :many
                    :pagination {:default 50 :max 500}
                    :sort {:allowed [:cis.ship_method/ship_method] :default [:cis.ship_method/ship_method :asc]}
                    :output [{:cis.ship_method/find [:cis.ship_method/ship_method :cis.ship_method/carrier_name :cis.ship_method/scac]}]
                    :params {:ship_method {:type :string :description "The ship method code." :required? true}}
                    :curated? true}

"ship_method_find-sql" {:binding/for [:resolver "ship_method_find"]
                        :binding/source "cis"
                        :binding/effect :read
                        :binding/implementation
                        {:query "select ship_method, carrier_name, scac from v_ship_method where ship_method = upper(:ship_method)"}
                        :binding/input-map {}
                        :binding/output-map {:cis.ship_method/find "rows"
                                             :cis.ship_method/ship_method "ship_method"
                                             :cis.ship_method/carrier_name "carrier_name"
                                             :cis.ship_method/scac "scac"}
                        :binding/parameter-map {:ship_method "ship_method"}}
```

Queried as `[{(:cis.ship_method/find {:ship_method "fg"}) [:cis.ship_method/carrier_name]}]`. The
`:binding/parameter-map` keys equal the `:params` keys, and each value equals its key. An API
resolver cannot have both `:params` and `:batch? true`.

**Optional parameters and filters on SQL.** Write each condition into the query yourself, for
example `where (cast(:carrier as text) is null or upper(official_carrier_name) like '%' || upper(:carrier) || '%')`,
with the parameter declared in `:params` without `:required?`: an omitted parameter is bound as
null. Do not rely on a resolver's
`:filters` on a SQL source: a filter that is also listed in `:binding/parameter-map` (required as
soon as the resolver has `:params`) is passed only as a named value, and when the query has no
`:name` for it nothing narrows the rows and no error is raised. Whatever you write, run the entry
point with and without the parameter and compare the `:statements`.

**Sort on something unique.** `:sort :default` on a column with ties (a status rank, a date) can
return the same row on two pages; sort on the key, or offer the tied column only as an allowed
alternative.

**Searches that tolerate typos** belong in the source: a function such as
`search_customer(:q)` that compares names by similarity and returns candidates with a
`match_score`, the best first. The entry point is then a one-line `select ... from
search_customer(:q)`, and the score is an attribute whose description says how to read it. Agents
pick a candidate by its other fields and follow links by key.

## 8. Derived attributes

A rule that needs only the entity's own fields, computed in the graph by the `derived` connector
(a sandboxed, pure expression; a refusal names any symbol that is not allowed). It needs a
`derived` source in the contract, and no workspace source:

```edn
;; :execution :sources
"calc" {:source/kind "derived" :source/effects #{:read}}

;; :execution :resolvers
"order_cpo_id" {:label "CPO id of an order"
                :description "int_ref_no when int_ref_type is 8."
                :effect :read
                :input [:cis.order/int_ref_type :cis.order/int_ref_no]
                :result/cardinality :one
                :output [:cis.order/cpo_id]}

;; :execution :bindings
"order_cpo_id-derived" {:binding/for [:resolver "order_cpo_id"]
                        :binding/source "calc"
                        :binding/effect :read
                        :binding/implementation {:expr "(when (= int_ref_type 8) int_ref_no)"}
                        :binding/input-map {:cis.order/int_ref_type "int_ref_type"
                                            :cis.order/int_ref_no "int_ref_no"}
                        :binding/output-map {:cis.order/cpo_id "cpo_id"}}
```

Input and output names must equal the attributes' local names. A missing input is `nil`, so guard
arithmetic: `(when (and (number? list_price) (pos? list_price)) (/ (- list_price standard_cost) list_price))`.

## 9. Metrics

A metric aggregates a small summary entity whose list returns every row (aggregate in SQL with
`GROUP BY`, and set `:pagination :max` well above the row count). `:text` names attributes by
their local names.

```edn
;; :execution :metrics
"revenue" {:entity "erp.monthly_sales"
           :label "Revenue"
           :description "Sum of order subtotals (before tax and freight), USD. For a period, pass where with the months (YYYY-MM) on erp.monthly_sales/month."
           :expression {:contract :duckdb-spill/v1 :text "sum(revenue)"}
           :dimensions [:erp.monthly_sales/month :erp.monthly_sales/territory]
           :grain :month}
"gross_margin" {:entity "erp.product_sales"
                :label "Gross margin"
                :derived {:op :ratio :of ["gross_profit" "net_sales"]}
                :dimensions [:erp.product_sales/category]}
```

A derived metric (`:ratio`, `:difference`, `:sum` of other metrics) lets `compute_metric` explain a
change by its parts. Metrics also take `:filter` (a predicate such as `[:= :erp.x/status "open"]`),
`:variant-of` with `:variant-note`, and governance keys such as `:owner` and `:certified`: see the
contract, §10 and §11. Test every metric with `compute_metric` on the draft at its real size; past
20,000 rows or 16 MB it is refused.

## 10. Saved queries

A saved query is a question asked often, or one with a trap in it (a distinct count, a date basis,
a filter that is easy to forget). Save it with `save_saved_query`; the Builder runs it on the draft
with the examples before keeping it, and it is published with the next version.

```json
{"graph": "acme/sales",
 "name": "orders_of_customer_po",
 "description": "The sales orders made from one customer PO, open and closed. Use when an email quotes the customer's PO number. Knowledge: customer-po-number-spellings.",
 "params": [{"name": "po", "type": "string", "required": true,
             "description": "The customer's PO number as written.", "example": "PO-239932"}],
 "eql": "[{(:cis.cpo/by_number {:po ?po}) [:cis.cpo/cpo_id {:cis.cpo/orders [:cis.order/order_no :cis.order/status]}]}]"}
```

Parameters stand only where a value goes (`?po`); keys, attribute names and joins cannot be
parameters.

## 11. Capabilities

`:publication :required-capabilities` must list what the contract uses; a missing one is refused
with its name (`:contract/capability-undeclared`). Always: `:semantic/core-v1`
`:graph/single-owner-v1` `:deployment/source-slot-v1` `:artifact/embedded-closure-v1`. Then:

| The contract uses | Add |
|---|---|
| a SQL source / an API source / a derived source | `:connector/sql` / `:connector/api` / `:connector/derived` |
| `:pagination` / `:sort` | `:query/pagination-v1` / `:query/sort-v1` |
| `:filters` on a resolver | `:query/filter-v1` |
| `:params` / `:batch? true` | `:execution/params-v2` / `:execution/batch-v2` |
| `:collection` | `:query/source-collection-v1` |
| metrics | `:metric/duckdb-spill-v1`, plus `:metric/filter-v1` / `:metric/derived-v1` when used |
| `:row-security` | `:execution/row-security-v2` |

`semantic_draft` `action: validate` tells you which one is missing; you do not need to get the
list right first time.

## 12. Query forms

`execute_eql` takes one argument, `query`: the whole map `{:entity <identity map> :query <EQL
vector>}` written as an EDN string, on the draft (with `graph`) and on the data plane alike. There
is no separate `entity` argument. Scalar fields of the entity itself go flat in `:query`; links and
lists use join syntax.

```edn
{:entity {:sales.territory/id 1} :query [:sales.territory/name]}                ; one record by its key
{:entity {:cis.order/order_no 179286283 :cis.order/order_type 1}
 :query [:cis.order/status {:cis.order/lines [:cis.order_line/sku_no]}]}      ; compound key, follow a link
{:entity {} :query [{(:cis.ship_method/find {:ship_method "FG"}) [:cis.ship_method/scac]}]} ; entry point
{:entity {} :query [{:sales.territory/all [:sales.territory/name]}]}           ; a list with no input
```

When a result is empty or odd, read `:statements` in the draft answer: the SQL that actually ran
separates "no data" from "wrong join" from "one filter too many".

`semantic_draft` with `action: query` runs the saved draft with the data plane's record checks. It
takes the two parts separately, each as an EDN string, with the revision you saved:

```json
{"graph": "acme/sales", "action": "query", "expected_revision": 5,
 "entity": "{:sup.vendor/vend_no 1}",
 "query": "[:sup.vendor/vend_name {(:sup.vendor/parts {:limit 5}) [:sup.part/part_no]}]"}
```

A JSON array or object there is refused with `semantic.studio/query-shape` and no message.

## 13. Refusals you will meet

| Finding | What it means | Fix |
|---|---|---|
| revision conflict on `upload_graph` | someone saved since you read | `get_graph` again, merge your change, upload with the new revision |
| `record/unknown-attribute` (data plane, or `semantic_draft` query) | a record carries another entity's attribute, usually a flat to-one relation | a named link (§6) |
| `not-permitted` from `get_graph` | the graph was named by UUID or bare name | use `<workspace>/<name>` |
| `:contract/capability-undeclared` | the contract uses a feature not in `:required-capabilities` | add the capability it names (§11) |
| `:execution/batch-mismatch` | `:batch? true` without a binding `:batch` block, or the reverse, or a `:parent-key` that is not an input | make both sides agree (§3) |
| `:execution/parameter-map` | `:binding/parameter-map` keys differ from `:params` (and `:filters`) | one entry per parameter, value = its name (§7) |
| `:semantic.compile/term-override` | an attribute bound to a term also has its own description | let the term carry the meaning; drop the attribute's own |
| `:credential/missing` | a `${VAR}` in a source entry the workspace does not hold | ask a person to enter it in Studio; it names the variable, never a value |
| `:cut.structure/empty-recipe` | the graph names no entity or resolver | list them in `:graph/entities` and `:graph/resolvers` |
| `:scope/mixed-output` | a resolver's output crosses the graph's selection boundary | output only attributes this graph owns, or add a dependency |
| `cut.resolver/unsigned-named-query` (warning) | a list or entry point is not marked as intended | `:curated? true` once you have checked its shape |
| `compute_metric` refused at the row limit | the metric reads detail rows | aggregate in SQL into a summary entity, raise `:pagination :max` above its row count |
| `:knowledge.article/person-required` | an agent tried to save a non-draft article or change an active one | save `:draft`; a person makes it active |
| `unknown_tool` | the tool is not offered to this key (read-only scope, or the wrong endpoint) | check §1 of SKILL.md |
