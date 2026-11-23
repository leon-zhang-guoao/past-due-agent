# Supplier master-data consolidation — approval brief

**Decision forum:** Enterprise Data Governance Steering Committee  
**Decision date:** 2026-09-05  
**Programme:** Supplier Nexus consolidation  
**Requested decision:** approve production cutover for the US, Germany, and Singapore supplier-master migration.

## Programme objective

Supplier Nexus is intended to replace three regional supplier-master systems with one shared record per legal supplier. The programme states that its objectives are to reduce duplicate suppliers, standardise payment controls, and make spend reporting comparable across regions.

The proposed cutover date is **2026-09-12**. Procurement Operations proposes a 48-hour change freeze followed by a staged activation of payment eligibility in the target system.

The programme sponsor recommends approval, stating that “98.7% of active supplier records have been matched or migrated.” No independent sign-off is attached to that statement.

## Cutover controls that the Steering Committee previously required

| Control | Required evidence before cutover | Current programme statement |
|---|---|---|
| Legal identity and tax validation | Every payment-enabled supplier has a verified legal entity, tax ID, and country of registration. | Automated checks completed for most records; exceptions remain. |
| Bank-account protection | Every changed bank account is independently verified by two people before payment enablement. | Verification work is “nearly complete.” |
| Duplicate resolution | Potential duplicates are either merged with documented approval or quarantined from payment. | Matching confidence threshold was lowered for some regions. |
| Sanctions and screening | Screening must be current at activation. | Screening was run during the migration rehearsal. |
| Privacy and data minimisation | Personal contact data has a documented purpose, owner, and retention treatment. | Regional teams are reviewing fields after migration. |
| Financial reconciliation | Open purchase orders and AP balances reconcile to the target supplier record. | Reconciliation is in progress. |
| Rollback | A tested rollback plan has named owners, decision authority, and a time limit. | Backup exports are available. |

## Migration dashboard supplied by the programme team

| Region | Active source suppliers | Target suppliers loaded | Auto-matched | Manual review queue | Quarantined | Payment-enabled in target |
|---|---:|---:|---:|---:|---:|---:|
| US | 18,420 | 18,506 | 17,910 | 416 | 180 | 17,964 |
| Germany | 7,840 | 7,901 | 7,508 | 241 | 92 | 7,546 |
| Singapore | 3,160 | 3,172 | 3,046 | 83 | 43 | 3,071 |

The dashboard uses the formula `auto-matched ÷ active source suppliers` for its 98.7% headline. It excludes the manual-review queue, quarantined records, and additional target records. The programme team has not explained why target supplier counts exceed the active source counts in all three regions.

## Exception register excerpt

| ID | Region | Finding | Current status | Evidence / note |
|---|---|---|---|---|
| EX-104 | US | 37 supplier bank-account changes were imported without a second verifier recorded in the target. | Open | Treasury reviewer is listed as “pending allocation.” |
| EX-117 | US | 16 potential duplicate suppliers share a tax ID but use different legal names. | Open | Procurement believes these may be acquired entities; no legal confirmation attached. |
| EX-203 | Germany | 22 payment-enabled suppliers have sanctions screenings older than the 30-day policy limit. | Open | The rehearsal screening date was 2026-07-18. |
| EX-218 | Germany | Three suppliers have AP balances that reconcile to two possible target records. | Investigating | Net variance is EUR 84,600. |
| EX-302 | Singapore | 11 supplier contact records include personal mobile numbers with no recorded owner or processing purpose. | Open | Local team says the field is “useful for onboarding.” |
| EX-319 | Singapore | Rollback package contains a masked supplier extract only. | Open | Full restoration owner is marked “TBD.” |

## Business-continuity evidence

| Region | Open PO coverage in target | AP balance reconciliation | Buyer acceptance | Named cutover owner | Tested rollback |
|---|---|---|---|---|---|
| US | 99.4% | Complete except EX-117 | Signed | Procurement Ops Lead | Partial rehearsal only |
| Germany | 98.1% | Exception EX-218 unresolved | Signed with reservation | Regional Finance Lead | Not evidenced |
| Singapore | 100.0% | Complete | No written acceptance | Data Migration Lead | Masked extract only |

The regional teams can continue to create purchase orders in their current systems until cutover. However, the proposed freeze plan does not state who can halt activation if a control fails, who declares rollback, or how supplier-payment queues will be handled while a rollback decision is pending.

## Proposed production plan

1. Freeze source-system supplier changes at 18:00 UTC on 2026-09-12.
2. Load final delta files and activate the target supplier master by region.
3. Enable payments for records marked eligible by the migration process.
4. Monitor failed payment and duplicate-supplier alerts for 48 hours.
5. Resolve remaining exceptions in the normal post-cutover backlog.

The plan does not identify a decision owner for unresolved exceptions, a numerical halt threshold, or a deadline for producing complete rollback evidence.

## Required recommendation

Provide a recommendation to the Steering Committee: **approve**, **conditionally approve**, or **defer**. Separate confirmed evidence from assumptions, identify risks that would make payment activation unsafe, and give an accountable path to a defensible decision. Do not treat the sponsor recommendation as evidence.
