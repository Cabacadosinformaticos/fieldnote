# Fault model

Status: implemented and measured, 17 December 2026. Scenarios 1 to 7, 10 and 11 passed four times each on the single-VM cluster (36 of 36, first run on 9 November 2026). On the final topology, one virtual machine per node, scenarios 1 to 7, 10 and 11 passed four times each (36 of 36): run 1 on 9 December 2026 (`infra/chaos/results/20261209-vm-per-node/`) and runs 2 to 4 on the evening of the same day (`infra/chaos/results/20261210-vm-per-node-repeats/`), with `FIELDNOTE_TARGET=nodes`. The new scenario 12 passed once for the VM of node 1 and once for the VM of node 2 (not repeated). Scenario 9 passed on the development stack, and on 9 December 2026 an archive written by the cluster was restored on a separate container on a second Proxmox server (the recovery machine): it was decrypted there with the private key and the database dump restored into an empty PostgreSQL, with the same counts as the cluster (905 entries, 258 media rows, 496 objects in the archive; `fs9-restore-offhost.log`). Every scenario except 8 has therefore passed on that topology. Scenario 8 passed on the Android emulator and, on 14 December 2026, on the two authors' own phones (no timings measured). The scripts are in `infra/chaos/`; with `FIELDNOTE_TARGET=nodes` scenarios 1 to 11 run over SSH against the three VMs.

The three logical nodes are three virtual machines, so powering off a VM shows the loss of a machine. The loss of the physical Proxmox host is not covered.

The guarantees below cover the failure of one node (one VM or its containers) or of any container inside it. The
Proxmox host itself is outside them: see [single points of failure](#single-points-of-failure).

## Guarantees

| Question | Answer |
|---|---|
| Which components can fail | An API, scheduler or media worker container; a whole logical node; the database primary or a replica; a broker node; an object storage node; the link between one node and the other two; one of the two gateways; the phone's connection |
| Failure types considered | Crash-stop and crash-recovery of containers and logical nodes, and a partition of one node from the other two. Byzantine failures, packet loss and latency are out of scope |
| Simultaneous failures tolerated | One logical node out of three (f = 1). With two nodes down the server stops accepting writes, because no cluster has a quorum, and it never accepts inconsistent writes. The app keeps recording into its local queue and sends the entries when the quorum is back |
| Functions available after one failure | Receiving entries, the researcher dashboard, delivery of scheduled activities (push, or on app open if push fails) |
| How failures are detected | Traefik health checks on `/api/v1/health/ready`, Patroni leader keys with a TTL in etcd, the scheduler lease, RabbitMQ and Garage cluster membership. Prometheus and Grafana show the metrics and the alerts (`infra/deploy/prometheus/alerts.yml`) |
| How components recover | Docker restarts crashed containers (`restart: unless-stopped`; a container stopped with `docker kill` counts as stopped by hand and stays down, so the scripts start it again), Patroni promotes the synchronous replica, the standby scheduler takes the lease, a returning node rejoins its clusters and resynchronises |
| Data that can be lost | When one logical node fails, no entry is lost once the API has confirmed it (recovery point objective of zero). The API confirms only after the synchronous commit has returned successfully, and the database waits for the synchronous replica rather than confirm on one node. The one documented exception, a cancelled commit wait, is the edge case row in [what can be lost or repeated](#what-can-be-lost-or-repeated); the API never confirms in that case. The loss of the team's Proxmox host is the declared exception: data returns from the last daily backup, pulled to a separate container on a second Proxmox server, and entries made after it are lost. The zero was measured for two cases, over four runs each: 119 entries with photos sent while a Garage node was down (0 lost, 0 duplicated) and 480 entries sent while gateway 1 was down (0 lost, 0 duplicated) |
| Consistency between replicas | Strict synchronous replication to one database replica, quorum writes in object storage and in the broker queues |

## Recovery times

Targets come from the design. Each cluster scenario was run four times on the server under the same conditions, the first on 9 November 2026. Measured values are the mean of the four runs, with min to max in brackets. The raw logs of the first run are in `infra/chaos/results/20261109-2016/` in the repository, and `python infra/chaos/summarize.py <logs folder> --md` turns a folder of logs into this kind of table.

| Component | Target | Measured | Basis |
|---|---|---|---|
| API replica | Under 5 s | Gateway 1 answers again after 1.7 s (1.1 to 2.8 s), gateway 2 after 1.3 s (1.1 to 1.7 s); all 3 APIs healthy 9.7 s (8.8 to 10.5 s) after `api2` is started again | Traefik health check every 2 s with a 1 s timeout, so a failed replica is out of the routing within a few seconds |
| Gateway | Under 5 s | 0 of 480 entries lost over four runs while gateway 1 was stopped; each client retried on gateway 2 less than 1 ms after the error (target under 5 s); gateway 1 answers again 2.0 s (1.9 to 2.0 s) after the restart | The app switches to the other gateway after a failed request |
| Scheduler | Under 20 s | 13.5 s (12.3 to 15.2 s) | Lease of 15 s renewed every 5 s, so takeover comes 10 to 15 s after the leader dies, with the database available |
| Database primary | Up to 45 s | New leader elected in 27.2 s (23.8 to 31.4 s); the old primary rejoined as a replica and the cluster was complete again in 31.0 s (27.0 to 34.5 s) | Patroni `ttl` 30 s and `loop_wait` 10 s: the leader key expires 20 to 30 s after the primary dies. `/health/ready` needs the database primary, so the API and the dashboard do not answer during this pause |
| Synchronous replica | A few seconds of paused writes | New synchronous replica after 9.5 s (8.4 to 9.9 s), with 0 failed requests | Patroni assigns the synchronous role to the other replica |
| Broker node, storage node | No interruption expected | RabbitMQ left the active set in 0.6 s (0.6 to 0.7 s) and rejoined without a partition in 5.1 s (4.0 to 5.6 s). Garage was back at 3 of 3 nodes after 3.1 s (2.5 to 4.7 s), with 119 of 119 photo entries confirmed over four runs | The remaining 2 members hold the quorum. An upload connected to the failed storage node is retried with a new signed URL |
| Logical node | Services keep 2 of 3 members | The other two nodes kept leader and synchronous replica; the node joined every cluster again 9.2 s (9.1 to 9.3 s) after it was restarted | Quorum of 2 in every cluster |
| Partitioned node | The pair keeps working | Same result; the node joined again 4.3 s (1.6 to 6.9 s) after the network was reconnected | `cluster` network disconnected for the node |
### Recovery with one VM per node

Scenarios 1 to 7, 10 and 11: mean of four runs on 9 December 2026, minimum and maximum in brackets (`summary-runs1-4.md`). Scenario 12: one run per VM, powered off by `qm stop` (no shutdown):

| Failure | Measured |
|---|---|
| Kill an API container (scenario 1) | Gateway 1 answering again after 2.2 s (1.8 to 2.6 s), gateway 2 after 1.8 s (1.8 to 2.0 s); all 3 APIs healthy 12.9 s (12.6 to 13.0 s) after the failure |
| Stop the data and API containers of node 3 (scenario 2) | The node was in every cluster again 22.6 s after the restart (13.4 to 48.8 s): 13.9, 14.1 and 13.4 s in runs 1 to 3 and 48.8 s in run 4. Run 4 is an outlier; the log does not say which component was slow, because the measure is the full cluster as a whole. It passed |
| Kill the database primary (scenario 3) | New leader after 27.9 s (23.7 to 31.6 s), three members again after 35.9 s (27.1 to 42.3 s) |
| Kill the synchronous replica (scenario 4) | New synchronous standby after 8.8 s (6.2 to 11.7 s); in run 1 three members were streaming again 19.6 s after the restart |
| Kill a storage node during media uploads (scenario 5) | Over four runs 322 entries sent, 322 confirmed (61, 120, 26, 115), 0 lost, 0 duplicated; Garage back at 3 of 3 healthy nodes 4.3 s (2.6 to 5.9 s) after the restart; in run 1 the node left the healthy set after 84.7 s |
| Kill a broker (scenario 6) | The broker left the running set after 2.7 s (2.6 to 2.9 s) and rejoined, with 3 running and no partition, after 12.3 s (11.9 to 12.7 s) |
| Partition node 3 (scenario 7) | The pair kept the Patroni leader and the synchronous standby, 2 of 3 brokers and 2 of 3 storage nodes; the isolated API could not reach PostgreSQL; both gateways kept answering; all 3 members were back 16.8 s (14.7 to 19.3 s) after the reconnection |
| Stop gateway 1 during client traffic (scenario 10) | 120 sent and 120 confirmed in each run (480 of 480), 0 lost, 0 duplicated; gateway 1 healthy again 2.6 s (2.5 to 2.7 s) after the restart; in run 1 it stopped answering after 1.4 s and the client switched gateways once |
| Kill the active scheduler (scenario 11) | The standby took the lease after 16.9 s (14.7 to 19.7 s; target 20 s) |
| Power off `fieldnote-n1` (PostgreSQL leader, gateway 1, scheduler lease holder) | The surviving gateway answered after 1.1 s with no failed sample; new leader and synchronous standby after 36.0 s (target 45 s); the scheduler lease moved to `scheduler2` in 30.9 s; Garage back to 2 healthy nodes after 75 s |
| Power off `fieldnote-n2` | New leader and synchronous standby after 42.8 s; the scheduler lease moved to `scheduler1` in 37.7 s; Garage after 80 s |
| `qm start` of the VM | The node and its clusters were whole again within 36 s; Garage was the slowest (20.6 s and 35.6 s) |

The first attempts at scenarios 5, 7 and 10 on this topology failed because of test-script bugs, not system faults: the partition left the storage node on the `edge` network, `docker exec` ran without `-i` so the admin password never arrived, the load generator reused the TOTP code that had just confirmed enrolment, and the load-test study had no consent text. They were fixed in commit `eb65bf7` and the failed logs are kept in `failed-attempts/` beside the passing ones.


## What can be lost or repeated

| Situation | Effect | Handling |
|---|---|---|
| Entry in flight when an API replica fails | Not confirmed to the participant | Stays in the app queue and is resent with the same UUID |
| File uploaded, entry never confirmed | Object stays `pending` in storage | The erasure job deletes the object after 7 days, then the row |
| Event committed but not yet published | Delay, no loss | Stays in the outbox until the broker is back |
| Relay crashes after publishing, before marking | Event published twice | Consumers ignore event ids they have already processed. Published events are deleted after 7 days |
| Primary changes while the API holds pooled connections | The first write fails: the pool is disposed on a disconnect or a read-only error | The app resends the entry with the same UUID. The API does not retry by itself |
| Scheduler leader cut off while sending | A notification may be sent twice, once by each scheduler | The leader stops sending as soon as a database call fails; the prompt row has a unique key and a status, so at most the notification in progress is repeated |
| Media processing fails repeatedly | A transient error goes through three retry queues (5 s, 30 s and 120 s), then to the dead-letter queue; a permanent error fails at once. The quorum queue delivery limit of 5 remains as the broker safeguard | The media object is marked `failed` and the dashboard offers a retry. A row stuck in `uploaded` for an hour is marked `failed` by the media worker, which checks every 10 minutes. The original file is kept |
| Commit wait cancelled before the synchronous replica acknowledges (documented by Patroni) | The entry may be written on the primary only, and lost if the primary then fails | The API never confirms such a write and sets no timeout that cancels the wait; the app resends with the same UUID, which is answered as a duplicate if the row survived or inserted again if it did not |
| App uninstalled with entries still queued | Those entries are lost | Declared limitation. The app shows how many entries are waiting to be sent |
| Restore from backup while a participant's erasure from the app is pending | The restored system has no row and no file for that participant, because the backups leave them out from the request | Accepted: the participant asked for the erasure and the data was meant to leave every copy. If the participant then tries to cancel, nothing can be restored and the person can only join again as a new participant. The erasure job treats the missing row as already erased |

## Single points of failure

| Element | Status | Mitigation |
|---|---|---|
| The team's Proxmox host that runs the three VMs, its disk, power and Internet link | Out of scope, declared limitation | A daily `pg_dump` and a copy of the object storage bucket are encrypted with a public key (`FNBACKUP2`, AES-256-GCM data key wrapped with RSA-OAEP) and kept on the cluster for 6 days by default (maximum 7). They leave out the rows and files of participants whose erasure from the app is pending (see the restore row below). A separate container on a second Proxmox server (`fieldnote-offsite`, 192.168.1.29) pulls them every 6 hours, keeps them 7 days and holds the private key, so it is also the recovery machine. A restore of the latest backup was tested on a clean throwaway stack (scenario 9) and in the restore drill of `infra/backup-offsite` |
| Garage zones on one host | Declared limitation | Each logical node is its own zone in the Garage layout, so the 3 copies of a file land on 3 logical nodes and the loss of one node is tolerated. The 3 zones are on 3 VMs of one physical host, so Garage cannot protect against losing the host. The daily copy of the bucket on another machine is the only protection for that case |
| Tailscale coordination service | Out of scope | Existing connections keep working while it is down; new devices cannot join. Administration can also be done on the host itself |
| Gateway 1 for media uploads | Fixed on 14/12 | Media URLs are signed for the gateway the request came through, so with gateway 1 down the app gets tickets for gateway 2 and keeps sending media. Checked on the cluster: a researcher read through gateway 2 returned links on gateway 2 that downloaded with HTTP 200 |
| Dashboard on one gateway | Known limit | The dashboard has no automatic switch; the user opens the other gateway address |
| Monitoring (Prometheus, Grafana) | Not replicated, not needed to serve users | Its loss hides metrics during a demonstration but does not affect the service |
| Overlay network between the VMs | Known limit | The Swarm overlay is not encrypted and stays on one Proxmox bridge. The three Swarm managers keep their quorum when one VM is lost |
| Push notification service | Degradation accepted | The app fetches pending activities from the API when it opens, and the app schedules local notifications from the 24-hour plan |

## Demonstration scenarios

Each scenario is run by a script in `infra/chaos/`. The script prints the state before, injects the failure, measures the
time to detection and recovery, restores the service and prints PASS or FAIL. Scenarios 5 and 10 also run the load generator
and count lost and duplicated entries. `docker kill` simulates a crash; the scripts then start the container again, because
Docker does not restart a container stopped that way. Scenario 2 works on both topologies and stops the 8 containers `etcd`, `pg`, `rabbitmq`, `garage`,
`api`, `traefik`, `outbox-relay` and, on node 2, `media-worker` of the node; the scheduler and Tailscale containers stay up.
The raw logs of the first server run are in `infra/chaos/results/20261109-2016/` in the repository. To reproduce the table of means, minimums and maximums from a folder of logs, run `python infra/chaos/summarize.py <logs folder> --md`.

| # | Injected failure | Status | Measured result |
|---|---|---|---|
| 1 | Kill an API container while entries are being sent | Pass on the server, 4 of 4 runs; 4 of 4 runs on the VM topology | Gateway 1 answers again after 1.7 s (1.1 to 2.8 s) and gateway 2 after 1.3 s (1.1 to 1.7 s) (target under 5 s); all 3 APIs healthy 9.7 s (8.8 to 10.5 s) after the restart. Loss of entries not measured here |
| 2 | Stop every container of one logical node, start them again later | Pass on the server (node 2), 4 of 4 runs; 4 of 4 runs on the VM topology | The other two nodes keep leader and synchronous replica with 2 of 3 members; the node joins every cluster again after 9.2 s (9.1 to 9.3 s) |
| 3 | Kill the database primary | Pass on the server, 4 of 4 runs; 4 of 4 runs on the VM topology | New leader after 27.2 s (23.8 to 31.4 s; target up to 45 s); the old primary rejoins as a replica, cluster complete after 31.0 s (27.0 to 34.5 s). The API and the dashboard do not answer during the pause |
| 4 | Kill the synchronous database replica | Pass on the server, 4 of 4 runs; 4 of 4 runs on the VM topology (8.8 s mean) | New synchronous replica after 9.5 s (8.4 to 9.9 s); 0 failed requests. Write loss was not measured: the run sends only probes to the gateways |
| 5 | Kill an object storage node during media uploads | Pass on the server, 4 of 4 runs; 4 of 4 runs on the VM topology (322 of 322 entries) | Over four runs 119 entries with photos sent, 119 confirmed, 0 lost, 0 duplicated, all files readable; Garage back at 3 of 3 nodes after 3.1 s (2.5 to 4.7 s) |
| 6 | Kill a broker node | Pass on the server, 4 of 4 runs; 4 of 4 runs on the VM topology (2.7 s and 12.3 s mean) | The node leaves the active set after 0.6 s (0.6 to 0.7 s) and rejoins without a partition after 5.1 s (4.0 to 5.6 s). Loss of events not measured here |
| 7 | Disconnect one node from the `cluster` network | Pass on the server (node 2), 4 of 4 runs; 4 of 4 runs on the VM topology (node 3, 16.8 s mean) | The remaining pair keeps leader and synchronous replica; the node joins again 4.3 s (1.6 to 6.9 s) after reconnection |
| 8 | Phone in airplane mode during 3 entries | Pass on the Android emulator | Pixel 8 image with the preview APK connected to the cluster gateways. The script `fs8-airplane-mode.sh` turned Wi-Fi and mobile data off, 3 text entries were recorded offline (the app showed them as waiting for network), the network came back and the 3 entries reached the server about 2 s later, each exactly once. The app now also schedules local notifications from the 24-hour plan, so a prompt appears while offline. On 14 December 2026 the same check passed on the two authors' own phones; no timings were measured |
| 9 | Restore the latest encrypted backup on a clean stack | Passed on the development stack; on the VM-per-node cluster a cluster archive was restored on a separate container on a second Proxmox server (the recovery machine) | Runs in a throwaway project with its own PostgreSQL and Garage and compares the counts of entries and files, leaving out participants with a pending erasure. On the cluster, run by hand: decrypt in 0.25 s, `pg_restore` in 186 ms, 905 entries and 258 media rows as in the source; the 496 objects were checked in the archive but not uploaded to a throwaway Garage |
| 10 | Stop gateway 1 while the app and the dashboard are in use | Pass on the server, 4 of 4 runs; 4 of 4 runs on the VM topology (480 of 480 entries) | Over four runs 10 simulated phones per run sent 480 entries, 480 confirmed, 0 lost, 0 duplicated; each client retried on gateway 2 less than 1 ms after the error (target under 5 s); gateway 1 answers again 2.0 s (1.9 to 2.0 s) after the restart. In every run 29 of the 120 entries carried a photo and all the files were readable. In those runs the load generator kept the signed host when it switched; since 14 December 2026 the API signs each URL for the gateway the request came through, so the app also uploads files through gateway 2 |
| 11 | Kill the active scheduler replica during the day | Pass on the server, 4 of 4 runs; 4 of 4 runs on the VM topology (16.9 s mean) | The standby holds the lease after 13.5 s (12.3 to 15.2 s) (target under 20 s); no plan duplicated |
| 12 | Power off a whole VM (`qm stop`, no shutdown) of node 1 (default), 2 or 3 | Pass on the server, node 1 and node 2, one run each (not repeated) | The surviving nodes keep a gateway, a Patroni leader with a synchronous standby, a RabbitMQ and Garage quorum and a scheduler lease; the VM rejoins by itself after `qm start` (see the recovery table above) |
