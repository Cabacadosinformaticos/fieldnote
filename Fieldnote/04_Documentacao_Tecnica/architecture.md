# Architecture

Status: implemented, 17 December 2026. The system described here runs on the team's Proxmox host as three virtual machines, one per node. The
architecture and the technology stack were approved by the Distributed Systems lecturer on
5 October 2026 and by the Projeto de Desenvolvimento de Software lecturer in a review of the
whole repository. What is not done is listed in [what is not done](#what-is-not-done).

## Why the system is distributed

An entry recorded in the moment cannot be collected again later. If the platform loses it, the
data point is gone, and in a two-week diary study a lost day can invalidate a participant. The
design follows from that and from four other facts:

- When an activity goes out to every participant at the same time, the answers arrive in a
  burst, many of them carrying photos, audio or video of several MB.
- A study runs for days or weeks without a maintenance window.
- The platform runs several studies at once, and researchers follow them in real time.
- Participants are out in the street with intermittent connectivity, so the phone has to keep
  entries and resend them, and the server has to accept resends without creating duplicates.

## Deployment

![Component architecture](diagrams/system-architecture.svg)

*Figure 1. Component architecture and data flows. Each box is a service type; the number of instances is in its label.*

![Deployment on three virtual machines](diagrams/deployment.svg)

*Figure 2. Deployment on three virtual machines, one per node. Blue boxes are stateful cluster members; horizontal lines are replication between nodes.*

The stack runs on three virtual machines, one per logical node, on the team's Proxmox host:
`fieldnote-n1` (192.168.1.26), `fieldnote-n2` (192.168.1.27) and `fieldnote-n3`
(192.168.1.28). Each is Ubuntu 24.04 with 3 cores, 3.5 GiB of memory and a 40 GB thin disk,
and starts on boot. Each VM runs its own Docker daemon and the containers of one node. The Compose
file of each node (`compose.node1.yaml`, `compose.node2.yaml`, `compose.node3.yaml`) is generated
from `compose.cluster.yaml` by `gen-node-compose.py` (`--check` fails when they are stale).
`cluster.sh` (`init`, `up`, `status`, `smoke`, `sync`, `stop`, `stop-node N`, `start-node N`,
`roles`, `tunnels`) drives the three VMs over SSH, and `start-node.sh <n>` orders the start inside
one VM.

The VMs form a Docker Swarm used only for networking (all three are managers). It provides two
attachable overlay networks, `fieldnote_cluster` (172.30.0.0/16) and `fieldnote_edge`
(172.31.0.0/16), so cluster members find each other by Compose service name and alias, never by IP
address, as they do on one host. The VMs talk to each other on the Swarm ports 2377/tcp, 7946/tcp
and udp, and 4789/udp. The overlay is not encrypted; its traffic stays on one Proxmox bridge. The
single-host file `compose.cluster.yaml` remains as the one-host variant and as the source of the
node files, and the earlier single-host VM only keeps the `fn-testpg` test database. The laptop fallback
is the development stack (`compose.yaml`, one instance of each service).

Stopping a VM is the failure unit of the [fault model](fault-model.md) (scenario 12); stopping the
containers of one node (scenario 2) also works on both topologies. The three VMs share one physical
machine, so the Proxmox host, its disk and its power are a declared single point of failure. The
protection for that case is the off-host copy of the backups (see
[Off-host backups](#off-host-backups)).

![Components of the system as built](diagrams/components.svg)

*Figure 3. Components as built and the node each one runs on. Services connect to all three
members of a cluster (database host list, `rabbitmq` alias, Garage peers); the edges inside a node
show the local member.* Editable Mermaid source is kept outside the repository.

| Node | Containers |
|---|---|
| 1 | `etcd1`, `pg1`, `rabbitmq1`, `garage1`, `api1`, `outbox-relay1`, `scheduler1`, `erasure-job1`, `backup1`, `traefik1`, `ts-gw1`, `mailpit-cluster`; one-shot `migrate` (schema upgrade) and `garage-cluster-init` (layout and bucket) |
| 2 | `etcd2`, `pg2`, `rabbitmq2`, `garage2`, `api2`, `outbox-relay2`, `scheduler2`, `media-worker2`, `traefik2`, `ts-gw2` |
| 3 | `etcd3`, `pg3`, `rabbitmq3`, `garage3`, `api3`, `media-worker3`, `prometheus`, `grafana` |

Node 3 has no gateway. Prometheus, Grafana, Mailpit, the erasure job and the backup run once, so
they are not replicated. Mailpit, the erasure job and the backup are on node 1, Prometheus and Grafana on node 3.

Access is only through Tailscale, a private network built on WireGuard. Each gateway is a
Tailscale container (`ts-gw1`, `ts-gw2`) beside a Traefik instance, with its own address on the
tailnet (`fieldnote-gw1.<tailnet>.ts.net` and `fieldnote-gw2.<tailnet>.ts.net`) and an HTTPS
certificate issued by Tailscale for that name. `ts-gw1` serves Traefik on port 443, Mailpit on
8443 and Grafana on 10000; `ts-gw2` serves Traefik on 443. No port is open to the Internet and
the containers publish ports on the loopback of their VM only. Traefik is published on `127.0.0.1:8090` (node 1) and
`127.0.0.1:8092` (node 2); the laptop reaches it through an SSH tunnel on the port plus 10000. The Tailscale
gateways kept their identities, because their state volumes were copied from the old VM. Only the team's devices signed in to the
tailnet can reach the platform, a declared limitation of a proof of concept. A public deployment
would put one public hostname in front of the gateways and keep Tailscale for administration (see
`06_Dados_Investigacao/07-network-access-options.md`). The Tailscale containers run in userspace
mode and keep their login in a volume; the first login needs a link opened once by the owner of
the tailnet. The Tailscale coordination service is outside the fault model.

### Gateway failover

Entry failover is on the client. The app builds its requests against the list of gateway
addresses in `FIELDNOTE_API_BASE_URLS`, set at build time (`apps/mobile/src/api/failover.ts`). It
sends each request to the preferred gateway, the first of the list at start. On a network error
or an HTTP 502, 503 or 504 it sends the same request once to the next gateway, with 10 s per
attempt; the gateway that answers becomes the preferred one. A caller that cancelled the request
is not retried. The load generator uses the same rule. The dashboard has no failover of its own:
the API serves it through whichever gateway the browser opened, so after a gateway failure the
user opens the other address.

Signed media URLs follow the gateway the request came through. The API reads the gateway host from
`X-Forwarded-Host` (or `Host`) and looks it up in two allow-lists, `FIELDNOTE_MEDIA_PUBLIC_ENDPOINTS` for
phone uploads and `FIELDNOTE_MEDIA_DASHBOARD_ENDPOINTS` for portal reads and field-note uploads, each
holding both gateways. On a match it signs the URL for that configured origin; any other host falls back
to the default endpoint, so a forged header can only pick a gateway that is already trusted. When
gateway 1 is down, the app switches its API calls to gateway 2, gets upload tickets signed for gateway 2
and keeps sending media; the portal opened on gateway 2 gets its image links there too. The API itself
reaches object storage through the `s3-gateway` alias that both Traefik instances answer to.

### Dashboard

The dashboard is a React single-page application built into the API image. The API replicas serve
its files, with a fallback to `index.html` for client routes, and Traefik sends every path that is
not `/api` or `/media` to the API. Hashed asset names are cached for a year and `index.html` is
not cached.

### Networks

| Network | Members | Purpose |
|---|---|---|
| `edge` | Overlay network across the three VMs: the two Traefik instances, `ts-gw2`, the API replicas, the media workers, Prometheus | Traffic from the clients and to object storage through the gateways |
| `cluster` | Overlay network across the three VMs: every API, relay, scheduler, worker and cluster member of the three nodes, `ts-gw1`, Mailpit, Grafana, Prometheus | Traffic between nodes: database, etcd, RabbitMQ, Garage replication |

A network partition is simulated by disconnecting every container of one node from `cluster`.
The isolated node can no longer reach the other two, its API replica fails its health check and
Traefik stops sending it requests. Only a split of one node against two is tested; packet loss and latency are not simulated. The partition test
(scenario 7) passed four times on the single-VM cluster and four times with one VM per node (node 3 isolated, 16.8 s on average to rejoin, 14.7 to 19.3 s; the first attempt failed because the script left the storage node on the `edge` network, which was fixed).
A `backups` route of Traefik to Garage has an `ipAllowList` of `172.18.0.0/16` (the Docker `docker_gwbridge`), so
only traffic that came in through the published loopback port is allowed; a request through the Tailscale gateways gets 403.

## Components

| Component | Technology | Instances | Role |
|---|---|---|---|
| Participant app | React Native with Expo, TypeScript | One per phone | Receives activities, records entries, keeps an offline queue in SQLite |
| Researcher and admin portal | React with Vite, TypeScript | Served by the API replicas | Studies, activities, participants, entries, export, administration |
| Access | Tailscale | 2 containers, one beside each Traefik, on nodes 1 and 2 | Encrypted access for the team's devices without opening ports to the Internet, and an HTTPS certificate for each gateway address. The app knows both addresses and switches to the second when the first fails |
| Gateway | Traefik | 2, on nodes 1 and 2 | Routes `/api` and the dashboard to the API replicas and `/media` to object storage, load balancing and health checks. Hides `/api/v1/metrics`. Limits requests per client address (50 per second on the API with a burst of 200, 100 on media with a burst of 400) and adds `nosniff` to media files. The API limits failed invite lookups per client address, 20 per 10 minutes, counted in the database (`invite_attempt`) so the three replicas share the count |
| API | Python 3.12, FastAPI | 3, one per node | REST API, signed upload URLs, server-sent events to dashboards, the dashboard files, the researcher notebook and activity templates. It sends `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer` on every response and a Content-Security-Policy on the dashboard files. The outbox relay runs as its own container on nodes 1 and 2, and the erasure job on node 1 (see [Erasure job](#erasure-job)) |
| Scheduler | Python | 2, on nodes 1 and 2, one active (lease in the database) | Plans activity prompts with a constraint solver (see [scheduler](scheduler.md)) and sends push notifications |
| Media worker | Python with ffmpeg | 2, on nodes 2 and 3 | Retries transient errors and reconciles stuck files (see [Media worker](#media-worker)). Thumbnails, conversion of videos to one common format, removal of metadata (including GPS) from photos, videos and audio. ffmpeg is an open-source command-line tool that reads and converts audio and video files; phones record video in different formats and sizes, and converting them to H.264 MP4 at a smaller resolution makes every video play in the dashboard and take less storage |
| Database | PostgreSQL 17 with Patroni and etcd | 3 of each, one per node | Relational data, automatic failover. Each service connects with its own role (see [Database roles](#database-roles)) |
| Message broker | RabbitMQ with quorum queues | 3, one per node | Jobs for the media worker, events for dashboards |
| Object storage | Garage (S3 compatible) | 3, one per node | Photos, audio and video, 3 copies of every file. Each logical node is its own zone in the Garage layout, so the 3 copies land on 3 logical nodes. The 3 zones run on 3 VMs of one physical host, so Garage does not protect against losing that host, a declared single point of failure |
| Backup | Python, AES-256-GCM, RSA-OAEP | 1, on node 1 | Once a day writes an encrypted archive of a database dump and of the media bucket to the `backups` bucket in Garage, and prunes archives older than the retention (see [Backup](#backup)). It leaves out participants whose erasure is pending and reads Garage on node 1 directly. A separate machine pulls the archives (see [Off-host backups](#off-host-backups)) |
| Monitoring | Prometheus and Grafana | 1 each, on node 3 | Metrics and one provisioned Grafana dashboard, reached on the tailnet through gateway 1 (port 10000). Nine alert rules, shown at the top of the dashboard. Not replicated |
| Mail server | Mailpit in the course project, any SMTP server in production | 1, on node 1, not replicated | Sends the 6-digit codes of the optional participant account and the single-use links for team accounts by SMTP. Mailpit is a local mail catcher: it keeps the mail and delivers none, so no real mail is sent and no paid service is used. The API reaches it on the `cluster` network and its web page is served on the tailnet through gateway 1 (port 8443). Account emails are the only mail the platform sends. A mail failure stops email sign-in and nothing else |
| Push notifications | Expo Push (FCM underneath) | External service | Delivers activity notifications to phones |
| Weather | Open-Meteo | External service | The phone, not the server, calls `api.open-meteo.com` with the position rounded to 2 decimals (about 1 km) to store the weather of an entry; 3 s timeout, silent on failure |

### Backup

Once a day the backup service writes an archive of a database dump and of the media bucket to the
`backups` bucket in Garage. Each archive is encrypted with a fresh AES-256-GCM data key (1 MiB
chunks, header and chunk index authenticated), wrapped with RSA-OAEP (SHA-256) for a recipient
public key (format `FNBACKUP2`, 3072 or 4096-bit RSA). The cluster holds only the public key
(`secrets/backup_public.pem`, mounted read-only). The private key was generated on a separate container on a second Proxmox server (the recovery
machine) and never left it; it is needed only to restore
(`python -m backup restore ARCHIVE --private-key FILE`; old `FNBACKUP1` archives need
`--legacy-key`). A compromise of the cluster cannot decrypt the archives.

Archives older than the retention (`FIELDNOTE_RETENTION_DAYS`, default 6, maximum 7, below the 7-day
erasure wait) are pruned after every run, also after a failed run, and by `python -m backup prune`.
The compose files pass the variable under that name (fixed in commit 53fb8e2). Stale
`fieldnote_backup_*` scratch databases older than one hour are dropped at the start of a run,
SIGTERM stops the job cleanly (exit 143), and production refuses development credentials.

### Off-host backups

The offsite backup runs in a separate container (`fieldnote-offsite`, 192.168.1.29) on a second Proxmox server, which opens an
SSH tunnel to the loopback Traefik of node 1. The key is restricted with
`restrict,port-forwarding,permitopen="127.0.0.1:8090",command="/bin/false"`. Through the tunnel it pulls the
`backups` bucket with a read-only Garage key using rclone every 6 hours (`20 */6 * * *`), checks the
header of each archive, deletes local copies older than `FN_OFFSITE_KEEP_DAYS` (7, matching the 7-day
erasure window) and logs one summary line. That container is also the recovery machine and holds the private key.
The restore drill is `infra/chaos/fs9-restore-backup.sh` and the "Restore drill" section of
`infra/backup-offsite/README.md`.

### Media worker

Photos are re-encoded as JPEG without metadata. A PNG stays PNG with its alpha channel, because a
drawing is a transparent layer of strokes that the dashboard lays over the background photo; its
thumbnail is flattened on white. Videos become H.264 MP4 and audio AAC in M4A.

Transient errors go through three TTL retry queues, `media.process.retry.1`, `.2` and `.3` (5 s,
30 s and 120 s, quorum queues with no consumer, dead-lettered back to `media.process`, header
`x-attempt`). After the third retry the row is marked failed (`infrastructure: ...`) and the message goes to
the dead-letter queue; permanent errors fail at once. Every 10 minutes when idle
(`FIELDNOTE_RECONCILE_INTERVAL_SECONDS`, 600), rows still `uploaded` after 1 hour
(`FIELDNOTE_STALE_UPLOADED_SECONDS`, 3600) are marked `failed` ("lost by the queue") so the
dashboard offers a retry. Long ffmpeg jobs run on a worker thread so the AMQP heartbeats continue
(`FIELDNOTE_RABBITMQ_HEARTBEAT_SECONDS`, 60). `ffprobe` and `ffmpeg` run with
`-protocol_whitelist file,pipe` and a whitelist of demuxers. A redelivery does not re-encode: the
processed object carries the S3 metadata `processed=1`.

### Erasure job

The `erasure-job` container runs the maintenance tasks in one loop: due erasures, retry of pending
file deletions, removal of unconfirmed accounts after 24 hours, `close_expired_studies` (a running
study whose `ends_on` has passed in its own time zone closes; audit `study_closed`, reason
`ends_on_passed`), `decline_expired_code_participants` (waiting entries of an ended study code,
reason `code_ended`), `delete_stale_pending_media`, `prune_published_outbox`,
`delete_expired_email_codes` and `expire_pool_invitations`. Each task commits per row with
`FOR UPDATE SKIP LOCKED`, and the failure of one task does not stop the others. The job takes an
advisory lock instead of locking audit rows, because the API role has no UPDATE on `audit_log`.

### Database roles

Four login roles replace the single database user:

- `fieldnote_api` (API, outbox relay, erasure job): all application tables; `audit_log` is select and insert only; no DDL; `alembic_version` read only.
- `fieldnote_scheduler`: select on the scheduling columns of `study`, `activity`, `availability` and `participant`; select, insert and update on `prompt`, `prompt_request`, `plan_run` and `leader_lease`; insert only on `audit_log`. No access to `device_salt`, identities or entries.
- `fieldnote_media_worker`: select and update on `media_object`, select on `entry(id, participant_id)` and `participant(id, alias)`, insert only on `audit_log`.
- `fieldnote_backup`: select on everything, and `CREATEDB` for scratch copies.

Migrations and restore use the owner role (`FIELDNOTE_MIGRATION_DATABASE_URL`). `cluster.sh init`
generates the passwords into `.env`, and `cluster.sh roles` runs `infra/deploy/postgres/roles.sql`
on the Patroni leader.

### Researcher notebook

`/field-notes` is an owner-scoped CRUD with `media/upload-url`, at most 10 media per note, using the
same presigned uploads and media worker as entries. `/activity-templates` stores up to 50 templates
per owner, with save-as-template and create-from-template.

### Team diary

A study of kind `team` (`study.kind`) is a shared notebook for the researchers of a project, with no participants, activities or plan. It runs on the same API replicas, database, broker, media worker and object storage as the rest of the platform, with no new service. It is implemented in the repository, installed on the cluster since 15 December 2026 (checked through the API there), and tested on the Android emulator (not yet on a physical phone).

Components:

- The API has two routers. `/studies/{id}/diary` serves the portal, with the researcher's normal login and study role. `/team` serves the paired phones, with the device token `Authorization: Team <token>`.
- The portal pages are `diario` and `telemoveis` of a study (see the requirements, "Portal pages").
- The app keeps the diary in its own SQLite tables (`diary_tabs`, `diary_notes`, `diary_media_local`, `diary_sync_state`) and a sync engine that runs one pass at a time for each study.

Pairing: a member asks the portal for a code. The API stores only its hash in `team_pairing`, with a 10-minute expiry. The QR code holds `fieldnote-team:<code>`. The phone sends the code and the model of the phone to `POST /team/pair`, after the same per-IP limit as the invite lookups. The API marks the code used, creates a `team_device` row, returns a device token once and creates the default tab "Notas". The login of the portal is not involved, and the token is valid for one study and one researcher.

Sync protocol, built on the rules of "Client-generated identifiers":

- The phone generates the UUIDs of tabs and notes, and sends each with `PUT` (create or update) or `DELETE`. The `PUT` carries `base_version`, the version the phone last saw.
- The API locks the row. A matching version is accepted and the version rises by 1. A different one gives `409 diary_conflict` with the current row in the error details. A repeated create with the same content returns the existing row, so a resend after a lost reply is safe.
- The phone answers a conflict by keeping its own text as a new note marked as a conflict copy and taking the server row for the original. A note deleted on the server gives `410 diary_deleted` and the phone keeps its text as a recovered copy.
- A delete sets `deleted_at` and raises the version (a tombstone), so that other phones learn of it. A tab with live notes cannot be deleted.
- The phone sends tabs first, then notes, then note deletions, then tab deletions, so that every note finds its tab and an emptied tab can be deleted.
- `GET /team/diary/changes?since=<cursor>` returns every tab and note updated after the cursor, deleted ones included, and a new cursor 120 s before the time of the reply, so that a row committed late is not missed. The phone also makes a full pull at least every 8 minutes, because the signed media URLs in the reply last 10 minutes.

Media path: for each attachment the phone asks `POST /team/diary/media/upload-url` and gets a presigned `PUT` URL for the gateway it used, for the key `diary/<study>/<note>/<media>`. It uploads the file to object storage. When the note is saved with the `media_ids`, the API checks that each object belongs to the note, is not attached elsewhere and was uploaded (at most 20 per note), links it in `diary_note_media` and puts it on the `media.process` queue through the outbox, as for entries. The media worker then handles it as in "Media worker". The limits are 25 MiB for an image, 100 MiB for audio and 500 MiB for video.

Reading: every member reads every tab and note of the study. The portal reads and writes through the same functions as the phones, with the same versions, so an edit in the portal reaches the phones at their next pull and a clash is a normal `diary_conflict`.

## Language

The interface of the app and of the dashboard, and the consent text, are in European Portuguese only. The column `participant.locale` and its `pt` and `en` values remain in the schema (default `pt`), but no English interface exists (see [data model](data-model.md)).

## How each layer tolerates failure

| Layer | Replication | Failure detection | Recovery |
|---|---|---|---|
| Client | Every phone is independent | The app sees a network error or a timeout | The entry stays in the local queue and is resent with the same UUID |
| Entry | 2 gateways, each with Tailscale and Traefik | The client's request fails with a network error, a 502, 503 or 504, or after 10 s | The app repeats the request once on the other gateway |
| API | 3 stateless replicas | Traefik calls `/api/v1/health/ready` every 2 s with a 1 s timeout. It answers 503 if the replica cannot reach the database primary or a broker | Traefik stops routing to the failed replica. Docker restarts a crashed container |
| Scheduler | 2 replicas, one leader | The leader renews a lease row in the database every 5 s. A lease not renewed for 15 s has expired | The standby takes the expired lease and continues from the plan stored in the database. Measured takeover: 13.5 s on average over four runs (12.3 to 15.2 s) |
| Database | 1 primary, 1 synchronous replica, 1 asynchronous replica | The primary stops renewing its leader key in etcd (TTL 30 s) | Patroni promotes the synchronous replica. The old primary rejoins as a replica. With one VM per node: new leader after 27.9 s on average over four runs when the primary is killed (23.7 to 31.6 s), 36.0 s and 42.8 s when the VM holding it is powered off (single runs) |
| Broker | 3 nodes, quorum queues | The RabbitMQ cluster loses a member | Queues keep working with 2 of 3 members. Unacknowledged messages are delivered again |
| Object storage | 3 copies, one per zone, writes confirmed after 2 | Garage nodes stop seeing the member | Reads and writes continue with 2 nodes. The returning node catches up |

![Database failover](diagrams/database-failover.svg)

*Figure 4. Automatic failover of the PostgreSQL primary.*

## Consistency decisions

### Client-generated identifiers

Every entry gets a UUID on the phone before it is sent, together with a SHA-256 hash of its
content. The API inserts with `ON CONFLICT DO NOTHING`. When the UUID already exists, the API
checks that the existing row belongs to the same participant and has the same hash: if it does,
the resend was a duplicate and the API answers 200; if it does not, the API answers 409 and the app
keeps the entry in its queue and reports the problem. Entries that arrive late from the offline
queue are accepted with their original `recorded_at`; they are never rejected for arriving after
the activity window. Delivery is at least once and the stored
result is exactly once.

### File first, metadata second

When the app asks for an upload URL, the API creates a `media_object` row with status `pending`
and returns a signed URL valid for 10 minutes, which also signs the maximum size and the content
type, so object storage enforces them. The app sends the file straight to object storage through
the `/media` route of the gateway. If the
upload fails, the app asks for a new URL. When the app confirms the entry, the API checks that the
object exists before committing. Objects whose `media_object` has stayed `pending` for 7 days, long
enough for a phone that stays offline for several days, are deleted by the erasure job: the object first, then the row; a storage failure is retried on the next run (audit `pending_media_deleted`). Video entries are limited to 2 minutes.

### Synchronous replication

The database runs Patroni with `synchronous_mode: true`, `synchronous_mode_strict: true` and one
synchronous standby. The API only confirms an entry after it is written on two database nodes. In
synchronous mode Patroni only promotes a replica recorded as synchronous, so a failover never
picks a replica that could be missing confirmed entries. If the synchronous replica fails, Patroni
makes the other replica synchronous; with strict mode, writes wait during that switch instead of
being confirmed on one node only.

Patroni's documentation warns that a transaction can still be lost in strict mode if the wait
for the replica is cancelled, because the commit is already written on the primary. The API
therefore confirms an entry only after the commit has returned successfully, sets no timeout that
could cancel that wait, and reports any other outcome to the app as a failure. The app resends with
the same UUID, which the idempotent insert resolves either way (see
`06_Dados_Investigacao/05-fault-tolerance-foundations.md`).

### Row locks between the API and the scheduler

API paths that must not race, such as accepting an invitation, adding a participant or uploading an
entry, lock the study or participant row with `SELECT ... FOR NO KEY UPDATE`. That serialises those
paths but does not conflict with the `FOR KEY SHARE` locks that foreign-key checks take when the
scheduler inserts prompts and `plan_run` rows. A plain `FOR UPDATE` deadlocked with the scheduler
on 10/12/2026, when the demo seed joined participants in quick succession.

### Transactional outbox

The API writes the entry and an `entry.created` event in the same database transaction. A relay, its own container next to the API replicas on nodes 1 and 2, claims unpublished events with `SELECT ... FOR UPDATE SKIP LOCKED`,
publishes them to RabbitMQ with publisher confirms and marks them as published. If the broker is
down, events wait in the database. A relay that publishes and crashes before marking the event
publishes it again, so consumers treat events as at least once and ignore ids they have already
processed. Events can be published out of order across relays; nothing depends on their order.
Published events older than 7 days are deleted by the erasure job, with one audit row `outbox_events_pruned` each.

### Database connections

The API connects with the host list `pg1,pg2,pg3` and `target_session_attrs=read-write` (a standard PostgreSQL
client option), with a 3 s connect timeout, so after a failover it finds the new primary without
a proxy in front of the database. The connection pool checks connections before use and is
emptied when a write fails with a connection error. The API does not retry a failed transaction itself. When a
connection drops or the primary has turned read-only, the pool is disposed (`services/api/app/db.py`) and the
request fails; the first write after a failover fails and the app resends the entry with the same UUID,
which the idempotent insert resolves. With one VM per node the database URL also carries TCP keepalives and
`tcp_user_timeout` (10 s), so a powered-off VM does not hang connections for minutes. A primary cut off from etcd demotes
itself to read-only when its leader key expires, so it stops accepting writes.

A multi-host connection string with `target_session_attrs` is a libpq feature, which psycopg 3 supports. On the single-VM cluster a failover of the primary took 27.2 s on average over four runs (23.8 to 31.4 s), inside the Patroni target of 45 s. With one VM per node, killing the primary gave a new leader after 27.9 s on average over four runs (23.7 to 31.6 s) and three members again after 35.9 s (27.1 to 42.3 s); powering off `fieldnote-n1`, which held the leader, the gateway and the scheduler lease, gave a new leader with a synchronous standby after 36.0 s, and `fieldnote-n2` after 42.8 s (single runs).

### Real time

Each API replica serves the server-sent event streams of the dashboards connected to it. The stream is an
asynchronous loop that polls the database every second (`routers/events.py`), holds no worker thread while idle
and sends only what changed. The events tell the dashboard what changed; the data comes from the REST API. The outbox
relay still publishes events to a fan-out exchange (`events`) for future consumers; no API replica consumes it. When a connection drops, because a replica or a gateway failed,
the dashboard reconnects after a random delay of 1 to 5 s and reloads the entries received since
the last one it showed, removing duplicates by entry id. The API sends a comment line every 20 s
so that idle connections are not closed, with `Cache-Control: no-store` and no compression.

### Notifications

Push notifications depend on an external service that delivers on a best-effort basis, without a
service level agreement. The app has a local fallback: it fetches `GET /participation/me/plan` (the next 24 hours), schedules up to 60 local
notifications with the neutral text "Tem uma nova atividade disponível." and cancels each by prompt id when the push
arrives or the prompt is answered, and all of them when the participant leaves, is removed or schedules erasure. The Today
screen shows due prompts from the local plan when offline. The API accepts an entry for a `planned` prompt up to 2 minutes
before its time and refuses unplanned, far-future or already answered prompts with `409 prompt_not_open` or
`409 prompt_already_answered`. Push is also used for a decided join request and for a pool invitation. Delivery of
local notifications on Android 12 and later is best effort. When a push does not arrive, participants still get their activities,
because the app asks the API for pending prompts every time it opens. Push with the app closed passed on the two authors' phones on 14 December 2026; delivery times were not measured.

![Entry submission](diagrams/entry-submission.svg)

*Figure 5. Recording and sending an entry with media, including the offline queue and the outbox.*

## What is not done

- Scenario 8 of the fault model (phone in airplane mode) passed on the Android emulator and, on 14 December 2026, on the two authors' phones (no timings measured).
- The rate limit of each gateway (50 requests per second per address on the API with a burst of 200, 100 on media with a burst of 400) is not shared between the two gateways. The API also throttles logins, account sign-in codes, failed invite lookups and team pairing attempts (20 per IP address in 10 minutes).
- The alerts of Prometheus show only in Grafana: there is no Alertmanager and nothing is sent by e-mail.
- The media worker, the backup and the third-party containers keep the default Docker capabilities and writable filesystems. The API, outbox relay, scheduler and erasure job drop all capabilities and have a read-only root filesystem.
- The overlay network between the VMs is not encrypted.
- The Open-Meteo weather lookup is an external dependency of the phone.
- The team diary sync was not made a scenario of the fault model: it was tested with the API tests and the phone tests, not under node failures.
- The fixed-time baseline of the scheduler is not a service feature; it lives in the evaluation (see [scheduler](scheduler.md)).

## Related documents

- [Fault model](fault-model.md)
- [Data model](data-model.md)
- [Scheduler](scheduler.md)
- [Security](security.md)
