runs: run1, run2, run3, run4
| metric (s) | run1 | run2 | run3 | run4 | mean | min | max | n |
|---|---|---|---|---|---|---|---|---|
| FS1 gateway 1 healthy again | 2.6 | 1.8 | 1.8 | 2.5 | 2.2 | 1.8 | 2.6 | 4 |
| FS1 gateway 2 healthy again | 1.8 | 2.0 | 1.8 | 1.8 | 1.8 | 1.8 | 2.0 | 4 |
| FS1 all 3 API replicas healthy | 13.0 | 12.6 | 12.8 | 13.0 | 12.9 | 12.6 | 13.0 | 4 |
| FS2 node rejoined every cluster | 13.9 | 14.1 | 13.4 | 48.8 | 22.6 | 13.4 | 48.8 | 4 |
| FS3 new leader elected | 23.7 | 25.5 | 31.6 | 30.6 | 27.9 | 23.7 | 31.6 | 4 |
| FS3 cluster complete again | 27.1 | 32.9 | 42.3 | 41.3 | 35.9 | 27.1 | 42.3 | 4 |
| FS4 new sync standby | 11.7 | 6.2 | 8.7 | 8.7 | 8.8 | 6.2 | 11.7 | 4 |
| FS5 Garage 3/3 again | 5.9 | 2.9 | 2.6 | 5.8 | 4.3 | 2.6 | 5.9 | 4 |
| FS6 broker left the running set | 2.9 | 2.8 | 2.6 | 2.6 | 2.7 | 2.6 | 2.9 | 4 |
| FS6 broker rejoined | 12.6 | 12.7 | 12.0 | 11.9 | 12.3 | 11.9 | 12.7 | 4 |
| FS7 node rejoined after reconnection | 14.7 | 19.3 | 18.3 | 14.7 | 16.8 | 14.7 | 19.3 | 4 |
| FS10 gateway 1 healthy again | 2.6 | 2.7 | 2.5 | 2.5 | 2.6 | 2.5 | 2.7 | 4 |
| FS11 standby took the lease | 18.5 | 14.7 | 19.7 | 14.7 | 16.9 | 14.7 | 19.7 | 4 |

FS5 entries sent / confirmed             61/61  120/120  26/26  115/115
FS10 entries sent / confirmed            120/120  120/120  120/120  120/120

fs1-kill-api               4/4 PASS
fs2-stop-node              4/4 PASS
fs3-kill-primary           4/4 PASS
fs4-kill-sync-replica      4/4 PASS
fs5-kill-storage-node      4/4 PASS
fs6-kill-broker            4/4 PASS
fs7-partition-node         4/4 PASS
fs10-stop-gateway          4/4 PASS
fs11-kill-scheduler        4/4 PASS
