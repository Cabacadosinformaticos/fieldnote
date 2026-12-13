# Automated test suites

Counts of the automated tests of the repository. Last checked on 9 December 2026.

| Suite | Folder | Tests | Source of the count |
|---|---|---|---|
| API | `services/api/tests` | 581 passed | Last full run, 9 December 2026 (wave 3 verification, log in `_private/entregas/final/auditoria/briefs/ondas/logs`). Needs PostgreSQL, so it was not re-run for this archive |
| Scheduler | `services/scheduler/tests` | 601 passed | Same run. `pytest --collect-only` lists 601 tests today. Needs PostgreSQL |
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

`tools/loadgen` sends entries with media through the gateways. Its measurements are the two entry-load fault scenarios:
FS5 (45 entries sent, 45 confirmed while a storage node was killed) and FS10 (120 sent, 120 confirmed while a gateway was
stopped). See [fault-runs](fault-runs/README.md). No stand-alone throughput benchmark was run.
