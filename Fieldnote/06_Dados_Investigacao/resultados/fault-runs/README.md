# Fault scenario runs

Logs and timings of the failure-injection scenarios (`infra/chaos`, described in
`04_Documentacao_Tecnica/fault-model.md`). Times are in seconds. Each row of the table is one metric measured
by the scenario scripts; each column is one run.

## Runs kept here

| Run folder | Date | Cluster | Scenarios with a log |
|---|---|---|---|
| `20261109-2016` | 9 November 2026 | one VM, three nodes as containers | FS1 to FS7, FS10, FS11 |
| `20261209-vm-per-node` | 9 December 2026 | three VMs, one node each | FS1, FS2, FS3, FS12 (node 1 and node 2 powered off) |

The three-VM run was still in progress when this archive was assembled: further scenarios (FS4, FS6, FS7, FS11) were being
executed on the server and are not copied here. Add them, and the final `summarize.py` table, once the run has ended.

The documentation reports four runs of scenarios 1 to 7, 10 and 11 on the single-VM cluster (36 of 36 passed). Only the
logs of the first run were versioned, so the mean, minimum and maximum below cover the runs that have a log (n = 1 or 2),
not the four. The other three runs are not reproducible from this archive. FS8 (airplane mode, run on the Android emulator)
and FS9 (restore of a backup on a throwaway stack) have no log here.

## Timings

| metric (s) | 20261109-2016 | 20261209-vm-per-node | mean | min | max | n |
|---|---|---|---|---|---|---|
| FS1 gateway 1 healthy again | 1.1 | 2.6 | 1.8 | 1.1 | 2.6 | 2 |
| FS1 gateway 2 healthy again | 1.7 | 1.8 | 1.7 | 1.7 | 1.8 | 2 |
| FS1 all 3 API replicas healthy | 9.3 | 13.0 | 11.2 | 9.3 | 13.0 | 2 |
| FS2 node rejoined every cluster | 9.3 | 13.9 | 11.6 | 9.3 | 13.9 | 2 |
| FS3 new leader elected | 23.8 | 23.7 | 23.8 | 23.7 | 23.8 | 2 |
| FS3 cluster complete again | 27.0 | 27.1 | 27.0 | 27.0 | 27.1 | 2 |
| FS4 new sync standby | 9.9 |  | 9.9 | 9.9 | 9.9 | 1 |
| FS5 Garage 3/3 again | 4.7 |  | 4.7 | 4.7 | 4.7 | 1 |
| FS6 broker left the running set | 0.7 |  | 0.7 | 0.7 | 0.7 | 1 |
| FS6 broker rejoined | 5.6 |  | 5.6 | 5.6 | 5.6 | 1 |
| FS7 node rejoined after reconnection | 4.3 |  | 4.3 | 4.3 | 4.3 | 1 |
| FS10 gateway 1 healthy again | 1.9 |  | 1.9 | 1.9 | 1.9 | 1 |
| FS11 standby took the lease | 15.2 |  | 15.2 | 15.2 | 15.2 | 1 |

Entries sent and confirmed by the load generator (`tools/loadgen`) while the failure was injected:

- FS5 (storage node killed): 45 sent, 45 confirmed.
- FS10 (gateway stopped): 120 sent, 120 confirmed.

PASS count per scenario over the logs kept here:

```
fs1-kill-api               2/2 PASS
fs2-stop-node              2/2 PASS
fs3-kill-primary           2/2 PASS
fs4-kill-sync-replica      1/1 PASS
fs5-kill-storage-node      1/1 PASS
fs6-kill-broker            1/1 PASS
fs7-partition-node         1/1 PASS
fs10-stop-gateway          1/1 PASS
fs11-kill-scheduler        1/1 PASS
fs12-stop-vm-node1         1/1 PASS
fs12-stop-vm-node2         1/1 PASS
```

## How to reproduce

```sh
# one VM, three nodes (needs Docker, run from Git Bash)
bash infra/chaos/fs3-kill-primary.sh
# three VMs
FIELDNOTE_TARGET=nodes bash infra/chaos/fs3-kill-primary.sh
# summary table
python infra/chaos/summarize.py infra/chaos/results --md
```

The raw logs are the files next to this README. `infra/chaos/results` in the repository holds the same logs.
