---
status: proposed
---

# Normalize durable Eval evidence outside `eval_runs.results`

Keep `eval_runs.results` as a backward-compatible projection, but store logical Trials, execution Attempts, Score Artifacts, Scan Findings, and Assurance Reports as separately addressable records. The current opaque JSON is effective for progressive runner state, but append-only rescoring, scan queries, retry history, evidence provenance, and indexed failure attribution would otherwise force every caller to understand and rewrite the whole blob. This adds migrations and projection logic, in exchange for a stable evidence model that can evolve without rewriting trajectories or historical decisions.
