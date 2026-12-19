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

## Method and other tests

Each test calls the live API on the three-VM cluster and queries PostgreSQL for the resulting `prompt_request`, `prompt`
and scheduler lease timestamps (see [scheduler.md](../../../04_Documentacao_Tecnica/scheduler.md) for the immediate-request
and lease design):

- **T1, new participant on the same day:** a test participant joins a running study and declares availability for the
  current day; the scheduler detects the change on its replan poll (10 s) and creates the same-day plan 19.3 s after
  availability is set.
- **T2, participant without a push token:** a scheduled prompt for a participant with no Expo push token is still marked
  `sent` 2.9 s after its scheduled time, so the app fetches it on open.
- **T3, send now:** `POST /studies/{id}/prompt-requests` returns 202; the scheduler leader picks up the pending request,
  places it in the first feasible 15-minute slot and marks it `planned` and `sent`.
- **T4a / T4b, leader failover:** with a pending immediate request, the active scheduler leader is stopped with
  `docker stop` (T4a, clean lease release) or killed with `docker kill` (T4b, standby waits for the 15 s lease TTL); the
  standby acquires the lease and processes the request once.
- **Minimum-gap check (`GAP` in `rep_results.jsonl`):** two immediate requests sent 11 s apart for the same participant
  with a 60-minute minimum gap; the first becomes `planned` (`occurrence` 1000) and the second becomes `unplanned` with
  reason `min_gap_infeasible`.
