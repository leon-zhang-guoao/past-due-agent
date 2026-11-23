# Fulfillment recovery — incident evidence pack

**Decision:** approve, conditionally approve, or defer a regional fulfillment recovery release after a warehouse-routing incident.

## Release policy

- A release is blocked when any Severity 1 event lacks an accountable owner and verified mitigation.
- A release is blocked when shipment hold status and customer-notification status disagree for the same order population.
- A rollback requires an on-call incident commander and a tested route-reversal window of 30 minutes or less.

## Evidence timeline

| Time UTC | Source | Event |
|---|---|---|
| 08:02 | Routing service | Version 4.18 deployed to Dallas and Toronto. |
| 08:11 | Order monitor | 186 orders sent to a closed carrier lane; Severity 1 opened. |
| 08:19 | Warehouse dashboard | Dallas orders placed on hold; Toronto shown as normal. |
| 08:27 | Customer communications | 128 delayed-order notices queued for both sites. |
| 08:34 | Routing service | Version 4.18 rolled back in Dallas only. |
| 08:41 | Warehouse dashboard | Toronto reports 94 orders released, but carrier manifest still shows the closed lane. |
| 08:55 | Incident channel | Incident commander field is blank; Logistics Manager says mitigation is complete. |

## Reconciliation extracts

| Region | Orders affected | On hold | Carrier manifest closed lane | Customer notice queued | Verified owner |
|---|---:|---:|---:|---:|---|
| Dallas | 92 | 92 | 0 after rollback | 64 | Warehouse lead |
| Toronto | 94 | 0 | 94 | 64 | blank |

## Release proposal

The release manager proposes enabling the new routing rules for both sites at 10:00 UTC because Dallas recovered and Toronto's dashboard is green. No recorded route-reversal drill exists for Toronto. The order monitor has not produced a reconciled Severity 1 closure record.

Give a bounded remediation/go-no-go recommendation. Distinguish confirmed evidence, unresolved risks, and assumptions. Name accountable actions and the minimum evidence required before a safe release.
