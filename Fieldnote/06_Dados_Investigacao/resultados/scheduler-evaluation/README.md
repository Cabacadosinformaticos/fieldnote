# Scheduler evaluation

Offline evaluation of the constraint satisfaction scheduler against a fixed-hours baseline, on generated studies of 10, 50
and 100 participants (seed 2026).

| File | Content |
|---|---|
| [results.md](results.md) | Tables: baseline, load, capacity shared by two studies, fairness, coverage over 7 days, quality against the optimum (300 studies), scale, robustness (10 seeds), ablation of the pruning techniques |
| [results.json](results.json) | The same numbers as JSON, with the run parameters under `meta` |

Reproduce, from `services/scheduler`:

```sh
uv run python -m scheduler.evaluation_suite
```

Every number is deterministic for the same command except the times in milliseconds, which depend on the machine. A run
marked `Finished = no` was cut by its node budget (20000 nodes per study) and reports the best plan found, not a proven
optimum.

Headline results (see the tables for the units):

- The scheduler plans 38, 157 and 332 prompts for 10, 50 and 100 participants with 0 violations of availability, daily cap,
  slot cap and minimum gap. The fixed-hours baseline breaks the slot cap on 10, 85 and 173 prompts and the minimum gap on
  22, 126 and 246 pairs.
- Over 300 generated studies, the plan reached the optimum count and score in all 300.
- With a 20000-node budget the search finishes in 0 to 3 of 10 seeds per size, so most plans are best-found plans.
