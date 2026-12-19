# Automated test suites

Counts of the automated tests of the repository. Last checked on 17 December 2026.

| Suite | Folder | Tests | Source of the count |
|---|---|---|---|
| API | `services/api/tests` | 615 passed | Full run on 17 December 2026, 111 s. Needs PostgreSQL |
| Scheduler | `services/scheduler/tests` | 602 passed | Full run on 17 December 2026, 26 s. Needs PostgreSQL |
| Media worker | `services/media-worker/tests` | 59 passed | Run on 9 December 2026 for this archive, 8.2 s |
| Backup | `services/backup/tests` | 62 passed | Run on 9 December 2026 for this archive, 2.2 s |
| Load generator | `tools/loadgen/tests` | 11 passed | Run on 9 December 2026 for this archive, 0.04 s |
| Portal | `apps/dashboard` | no unit tests | `npm run lint`, `tsc` and `vite build` clean |
| Mobile app | `apps/mobile` | no unit tests | `tsc --noEmit` and `npm run lint` clean |

The earlier counts in the documents (API 361, scheduler 429, media worker 37, backup 12) predate waves 1 to 3 and are
out of date.

## Reproduce

```sh
cd services/media-worker && uv run pytest -q
cd services/backup && uv run pytest -q
cd tools/loadgen && uv run pytest -q

# API and scheduler need a PostgreSQL the tests may create a throwaway database on
cd services/api
FIELDNOTE_DATABASE_URL=postgresql+psycopg://fieldnote:fieldnote@127.0.0.1:5432/fieldnote uv run pytest -q
cd services/scheduler
FIELDNOTE_TEST_DATABASE_URL=postgresql+psycopg://fieldnote:fieldnote@127.0.0.1:5432/fieldnote_test uv run pytest -q
```

The credentials above are the local development defaults of the repository.

## Load generator

`tools/loadgen` sends entries with media through the gateways. Its measurements are the two entry-load fault scenarios
over four runs each on the three-VM cluster (`infra/chaos/results/20261210-vm-per-node-repeats/summary-runs1-4.md`):
FS5 (322 entries sent, 322 confirmed across four runs — 61, 120, 26 and 115 — while a storage node was killed, 0 lost,
0 duplicated) and FS10 (480 sent, 480 confirmed — 120 per run — while a gateway was stopped, 0 lost, 0 duplicated). On
the earlier single-VM cluster the four-run totals were 119/119 for FS5 (45/45 in run 1) and 480/480 for FS10 (120/120
in run 1). See [fault-runs](fault-runs/README.md). No stand-alone throughput benchmark was run.
