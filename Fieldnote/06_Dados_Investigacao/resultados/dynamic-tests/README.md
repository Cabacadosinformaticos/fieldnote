# Dynamic scheduler tests

Measurements of the scheduler on the running cluster, repeated five times each. Run on 9 December 2026 on the three-VM
cluster (three API replicas, two schedulers), with a test study and test participants created for the purpose. No real
person took part. Scheduler cycle: tick 5 s, replan poll 10 s, lease TTL 15 s, renewal 5 s.

Raw data: [rep_results.jsonl](rep_results.jsonl), one JSON line per run (16 lines: 5 x T3, 5 x T4a, 5 x T4b and one minimum
gap check). The identifiers are random UUIDs of test rows.

| Test | What is measured | n | Median | Minimum | Maximum |
|---|---|---|---|---|---|
| T3, send now | request until the prompt is sent | 5 | 3.8 s | 1.1 s | 4.2 s |
| T4a, `docker stop` of the scheduler leader | stop until the pending request is processed | 5 | 2.5 s | 2.1 s | 5.7 s |
| T4b, `docker kill` of the scheduler leader | kill until the standby takes the lease and processes the request | 5 | 13.9 s | 12.2 s | 15.4 s |

In every run the request ended as `planned` with one prompt, and no run was raced by the other scheduler. T4a is fast
because a clean stop releases the lease; T4b waits for the 15 s lease TTL to expire.

Not in this table:

- Four earlier attempts made while no standby scheduler was running were discarded as invalid and are not copied.
- The load test (T5, `tools/loadgen` against the scheduler) was not executed in this series.

The method, scripts and the other tests (T1 new participant on the same day: plan created 19.3 s after the availability was
set; T2 participant without a push token: prompt sent 2.9 s after its time) are described in
`_private/entregas/ia-m3/testes-dinamicos.md` of the repository, which is in Portuguese.
