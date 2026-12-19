# Development deployment

Single-node development stack run with Docker Compose: Traefik, PostgreSQL,
RabbitMQ, Garage, Mailpit, the API, the outbox relay, the media worker, the
erasure job, the scheduler, the backup job, Prometheus and Grafana. Every
service is in the `dev` profile.

## Start

```sh
cp .env.example .env
mkdir -p secrets
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -out backup_private.pem   # keep this file off the cluster
openssl pkey -in backup_private.pem -pubout -out secrets/backup_public.pem
docker compose --profile dev up -d --build --wait
```

## Stop and reset

```sh
docker compose --profile dev down          # stop, keep volumes
docker compose --profile dev down -v       # stop and delete all data
```

## URLs and ports

| Service | URL / port |
|---|---|
| Traefik gateway | http://127.0.0.1:8080 |
| API health | http://127.0.0.1:8080/api/v1/health |
| Media (Garage, path-style) | http://127.0.0.1:8080/media/ |
| Traefik dashboard (dev only) | http://127.0.0.1:8081/dashboard/ |
| Mailpit UI | http://127.0.0.1:8025 |
| Mailpit SMTP | `mailpit:1025` on the `cluster` network |
| RabbitMQ management | http://127.0.0.1:15672 |
| Prometheus | http://127.0.0.1:9090 |
| Grafana | http://127.0.0.1:3000 |
| PostgreSQL | `127.0.0.1:5432`, user and database `fieldnote` |

`garage-init` is a one-shot service. It assigns the single-node layout, applies
it, creates the `media` bucket, imports the S3 key from `.env` and grants it
read/write access. It is idempotent, so restarting the stack is safe.

## Background services

These services run after `migrate` and are restarted by Docker if they exit.

| Service | What it does |
|---|---|
| `erasure-job` | runs `python -m app.erasure_job` every `ERASURE_JOB_INTERVAL_SECONDS` (default 300) to settle the erasures that are due |
| `scheduler` | runs `python -m scheduler.main`, which loops and holds the scheduler lease |
| `backup` | runs `python -m backup run` once at start and then every `BACKUP_INTERVAL_SECONDS` (default 86400) |

## Backups

`backup` writes one encrypted archive per run to the `backups` Garage bucket.
The archive contains a `pg_dump -Fc` of the database and a copy of every object
in the `media` bucket, packed in a tar stream and encrypted with AES-256-GCM in
1 MiB chunks with a random nonce per chunk. Each archive uses a fresh data key
wrapped for the configured RSA public key (FNBACKUP2). Archives older than
`BACKUP_RETENTION_DAYS` (default 6, maximum 7) are removed after each run.

Generate the RSA key pair on a trusted machine outside the cluster. Keep the
private key there for restores; only the public key is copied to
`infra/deploy/secrets/backup_public.pem`, which Compose mounts read-only at
`/run/secrets/backup_public.pem`. The public key never enters the image or
`.env`, and the private key must never be placed on the cluster:

```sh
umask 077
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -out backup_private.pem
openssl pkey -in backup_private.pem -pubout -out infra/deploy/secrets/backup_public.pem
```

`infra/deploy/secrets/` and `*.pem` are gitignored (`git status --ignored
infra/deploy/secrets` shows `!!`). Keep the private key in a separate protected
location; do not copy it with the cluster deployment.

Participants whose erasure is pending (`erasure_scheduled`) are left out of the
dump together with their dependent rows, and their objects under
`entries/<participant id>/` are skipped. This keeps NFR-13 intact: restoring a
backup never brings back data that was on its way to erasure, and the 7-day
retention is never longer than the 7-day erasure window.

On-demand run and inspection:

```sh
docker compose -f infra/deploy/compose.yaml exec -T backup python -m backup run
docker compose -f infra/deploy/compose.yaml exec -T backup python -m backup stats
docker compose -f infra/deploy/compose.yaml exec -T backup \
  python -m backup download <archive-name> archive.fnb
docker compose -f infra/deploy/compose.yaml cp backup:/app/archive.fnb ./archive.fnb
```

`python -m backup restore <archive> --private-key <file>` restores into an
**empty** database: it runs `pg_restore --no-owner --no-acl --exit-on-error`,
uploads the bucket objects with their content types and prints the entry,
media-record and bucket-object counts. Point `FIELDNOTE_DATABASE_URL` and the
S3 variables at the target stack; `infra/chaos/fs9-restore-backup.sh` does
exactly that against a clean throwaway PostgreSQL and Garage and checks the
counts. Use `infra/backup-offsite/` to pull the encrypted archives onto a
separate machine and follow its restore drill.

## Monitoring

Prometheus scrapes the API metrics endpoint, Traefik, RabbitMQ and Garage. In
the cluster profile it also scrapes the Patroni REST API. The targets are listed
at http://127.0.0.1:9090/api/v1/targets.

Grafana provisions its Prometheus data source and the `Fieldnote` dashboard
from `grafana/`. Anonymous access is read-only (Viewer); the administrator logs
in with `GRAFANA_ADMIN_USER` and `GRAFANA_ADMIN_PASSWORD`.

The API serves Prometheus metrics at `/api/v1/metrics` on port 8000. Traefik
does **not** forward that path: `traefik/dynamic*.yml` routes it to the built-in
`noop@internal` service, so it answers 418 from the public gateway and is only
reachable by Prometheus inside the Compose network.

The media worker does not expose metrics and is not scraped.

The alert rules are in `prometheus/alerts.yml`. The `Fieldnote` dashboard shows the alerts that are
firing at the top; nothing is sent by e-mail. Check the rules with `promtool check rules alerts.yml`
and run their tests with `promtool test rules alerts.test.yml`, both from `prometheus/`.

Each Traefik limits the requests of one address: 50 per second on the API with a burst of 200, and
100 per second on media files with a burst of 400. The excess gets 429.

## Cluster

`compose.cluster.yaml` runs the stack from `architecture.md` as three logical
nodes on one Docker host. It is a separate Compose project (`fieldnote-cluster`)
with its own network and volumes, so it can run beside the dev stack.

### Start

```sh
docker compose -f compose.cluster.yaml --profile cluster up -d --build --wait
```

The `cluster` profile starts all three nodes. Each node also has its own
profile (`node1`, `node2`, `node3`), so a single node can be started alone.

### Tailscale gateways

`ts-gw1` and `ts-gw2` put each Traefik on the tailnet as `fieldnote-gw1` and
`fieldnote-gw2`, with HTTPS certificates from Tailscale (`tailscale/gw1.json`
and `gw2.json` are the serve configs). They hold no auth key, so each one is
logged in once by hand. An interactive login inside the running container gives
up after 60 seconds and restarts with a new link, so log in with `tailscaled`
alone on the same state volume, then start the gateways:

```sh
docker compose -f compose.cluster.yaml run --rm --entrypoint sh ts-gw1 -c \
  'tailscaled --tun=userspace-networking --statedir=/var/lib/tailscale & sleep 2;
   tailscale up --hostname=fieldnote-gw1 --accept-dns=false'
```

Open the printed link, approve the device, stop the command with Ctrl+C and do
the same for `ts-gw2` with `--hostname=fieldnote-gw2`. In the Tailscale admin
console, turn off key expiry for both devices and enable HTTPS for the tailnet.
The state stays in the `ts-gw1-state` and `ts-gw2-state` volumes, so later
restarts need no login.

### Stop

```sh
docker compose -f compose.cluster.yaml --profile cluster down
docker compose -f compose.cluster.yaml --profile cluster down -v   # delete data
```

### Stop and restart one node

```sh
docker compose -f compose.cluster.yaml stop etcd2 pg2 rabbitmq2 garage2 api2 outbox-relay2 media-worker2 traefik2
# Add scheduler2 and ts-gw2 as well to stop every container on node 2.
docker compose -f compose.cluster.yaml --profile node2 up -d --wait
```

After a restart, check that the node rejoined:

```sh
docker compose -f compose.cluster.yaml exec pg2 patronictl -c /etc/patroni.yml list
docker compose -f compose.cluster.yaml exec rabbitmq2 rabbitmqctl cluster_status
docker compose -f compose.cluster.yaml exec garage1 /garage status
```

### Ports

| Service | URL / port |
|---|---|
| Traefik gateway, node1 | http://127.0.0.1:8090 |
| Traefik gateway, node2 | http://127.0.0.1:8092 |
| API health (through either gateway) | http://127.0.0.1:8090/api/v1/health |
| Media, Garage path-style | http://127.0.0.1:8090/media/ |
| RabbitMQ management, node1 only | http://127.0.0.1:15673 |
| Prometheus, node3 | http://127.0.0.1:9091 |
| Grafana, node3 | http://127.0.0.1:3001 |

The three Patroni members also publish PostgreSQL on the loopback only, for the
demonstration seed (`tools/demo-data/seed.py history` and `reset`): `127.0.0.1:5441`
(pg1), `127.0.0.1:5442` (pg2) and `127.0.0.1:5443` (pg3). They are never reachable
off the server; `SEED_DATABASE_URL` lists all three with `target_session_attrs=read-write`
so libpq follows the leader. Apart from those loopback ports, etcd, RabbitMQ AMQP,
Garage S3 and the Garage admin API are reachable only inside the project network.

Prometheus and Grafana run on node 3 only and are not replicated. Losing them
hides the metrics during a demonstration but does not affect the service. The
scheduler runs two replicas, on nodes 1 and 2; the erasure job and the single
`backup1` replica run on node 1.

### Memory use

Measured with `docker stats --no-stream` on an idle cluster: about 1 GiB in
total. Per member: etcd ~25 MiB, PostgreSQL ~75-110 MiB, RabbitMQ ~130 MiB,
Garage ~5 MiB, API ~70 MiB, Traefik ~20 MiB. The dev stack adds about 290 MiB.

## Cluster with one VM per node

`compose.cluster.yaml` keeps the three logical nodes on one Docker host. The deployment of the final
delivery runs **one VM per node** on one Proxmox host: `fieldnote-n1` (192.168.1.26),
`fieldnote-n2` (192.168.1.27) and `fieldnote-n3` (192.168.1.28). Each VM has its own
Compose file, `compose.node1.yaml`, `compose.node2.yaml` and `compose.node3.yaml`, generated from
`compose.cluster.yaml` by `gen-node-compose.py` (`python gen-node-compose.py --check` fails when
they are stale).

| Node | Services |
|---|---|
| 1 | etcd1, pg1, rabbitmq1, garage1, migrate, garage-cluster-init, api1, outbox-relay1, erasure-job1, scheduler1, backup1, traefik1, mailpit, ts-gw1 |
| 2 | etcd2, pg2, rabbitmq2, garage2, media-worker2, api2, outbox-relay2, scheduler2, traefik2, ts-gw2 |
| 3 | etcd3, pg3, rabbitmq3, garage3, media-worker3, api3, prometheus, grafana |

**Network.** The three VMs form a Docker Swarm used only for its networks (all three are managers, so
the control plane survives the loss of one VM). `cluster.sh init` creates two attachable overlay
networks, `fieldnote_cluster` on 172.30.0.0/16 (the subnet that the Patroni `pg_hba` rules allow)
and `fieldnote_edge` on 172.31.0.0/16. Container names and aliases resolve across the VMs exactly as
on one host, so `pg1`, `etcd2`, `garage3`, `rabbitmq` and `s3-gateway` keep working. The VMs talk to
each other on the LAN ports of Swarm: 2377/tcp, 7946/tcp and udp, 4789/udp. The overlay traffic is
not encrypted: it never leaves the Proxmox bridge of one host. Published ports stay on each VM's
loopback; the laptop reaches them through SSH tunnels.

**Differences from the single-VM file.**

* `depends_on` only keeps what is on the same VM. The order across VMs is `start-node.sh`: the data
  services first, then, once Patroni has a leader and a synchronous standby, RabbitMQ has three
  members and Garage three nodes, the applications (nodes 2 and 3 also wait for `api1`, so the
  schema is migrated).
* The PostgreSQL health check is `pg_isready` plus Patroni's `GET :8008/health`; it no longer needs a
  synchronous standby, so a node is healthy while the others are still down. The RabbitMQ check does not
  require the whole cluster either, and RabbitMQ keeps trying to find its peers for two minutes.
* No secret has a development default: `.env` is required (`${NAME:?...}`). `cluster.sh init`
  generates it once on node 1 with `openssl rand` and copies it to the other VMs. `api.env` (see
  `api.env.example`) and `secrets/backup_public.pem` are copied from the old deployment with
  `--secrets-from`, or by hand (the private key stays off the cluster, see `infra/backup-offsite`).
* The database URL of the applications has TCP keepalives and `tcp_user_timeout`: a VM that loses power
  sends no reset, and without them a connection to it hangs for minutes.
* `pg_hba` also allows 172.18.0.0/16 (docker_gwbridge): a port published on a VM's loopback reaches
  the container from that address, which is how the demo seed gets in through an SSH tunnel. On a
  cluster created before this rule, apply it with `patronictl edit-config`.

### Database roles

The cluster services use separate PostgreSQL logins. `fieldnote_api` serves the API, outbox relay
and erasure job (application table access, but append-only `audit_log`); `fieldnote_scheduler`
accesses scheduling data and its lease; `fieldnote_media_worker` reads only the media-related
identifiers and updates processing results; `fieldnote_backup` reads all tables and sequences and
can create its own temporary backup databases. `roles.sql` applies these grants and the passwords
are generated into `.env` by `cluster.sh init`.

Migrations must run first with the owner URL (`migrate` uses
`FIELDNOTE_MIGRATION_DATABASE_URL`). Then run `infra/deploy/cluster.sh roles` to apply the service
roles, and restart the services so they reconnect with their assigned logins (`cluster.sh stop`
then `cluster.sh up` is sufficient). Disaster-recovery restore is different from the read-only
backup job: run `python -m backup restore` with `FIELDNOTE_DATABASE_URL` set to the database-owner
URL.

**Commands, from the laptop** (`ssh fieldnote-n1`, `-n2` and `-n3` in `~/.ssh/config`, ProxyJump over
the Proxmox host):

```sh
infra/deploy/cluster.sh init --secrets-from fieldnote-vm   # once: code, Swarm, networks, .env, api.env
infra/deploy/cluster.sh up              # build everywhere, then start in order
infra/deploy/cluster.sh status          # containers, Patroni, RabbitMQ, Garage
infra/deploy/cluster.sh smoke           # smoke.sh --target nodes through both gateways
infra/deploy/cluster.sh sync            # ship new code (committed state plus uncommitted infra/ files)
infra/deploy/cluster.sh stop            # stop every container, keep the volumes
infra/deploy/cluster.sh stop-node 2     # one node down
infra/deploy/cluster.sh start-node 2    # and back: it rejoins by itself
infra/deploy/cluster.sh tunnels         # leave running for seed.py and the chaos scripts
```

On a VM, `./start-node.sh <n> [infra|apps|all]` does the start of one node. The containers restart
with the Docker daemon, so a VM that boots rejoins the cluster without a command.

Tunnels use the node port plus 10000, so they never collide with a stack on the laptop: gateway 1
`http://127.0.0.1:18090`, gateway 2 `:18092`, Mailpit `:18026`, PostgreSQL `127.0.0.1:15441-15443`,
Grafana `:13001`. The demo data is loaded from the laptop with `tools/demo-data/seed.py reset
--target nodes` (see its README); the load generator takes `FIELDNOTE_LOADGEN_BASE=http://127.0.0.1:18090`,
`FIELDNOTE_LOADGEN_SECOND_BASE=http://127.0.0.1:18092` and
`FIELDNOTE_LOADGEN_MAILPIT_URL=http://127.0.0.1:18026`.

**Tailscale.** `ts-gw1` and `ts-gw2` keep their tailnet identities: the state volumes were copied from
the single-VM deployment (`fieldnote_ts-gw1-state` and `fieldnote_ts-gw2-state`), so `fieldnote-gw1`
and `fieldnote-gw2` answer from nodes 1 and 2 with no new login. Only one deployment may run the
gateways at a time.

**Failure tests.** `FIELDNOTE_TARGET=nodes bash infra/chaos/fs<n>-*.sh` runs the scenarios against this
cluster, and `fs12-stop-vm.sh` powers off a whole VM (see `infra/chaos/README.md`).

## New variables for .env.example

The cluster file gives each of these a default, so it starts without a `.env`.
Set real values for anything shared with a deployed cluster.

```sh
RABBITMQ_ERLANG_COOKIE=fieldnote-cluster-cookie-dev
PATRONI_SUPERUSER_PASSWORD=patroni-superuser-dev
PATRONI_REPLICATION_PASSWORD=patroni-replication-dev
PATRONI_RESTAPI_PASSWORD=patroni-restapi-dev
GRAFANA_ADMIN_USER=admin
GRAFANA_ADMIN_PASSWORD=fieldnote-grafana-dev
```

| Variable | Default | Used for |
|---|---|---|
| `RABBITMQ_ERLANG_COOKIE` | `fieldnote-cluster-cookie-dev` | shared Erlang cookie that lets the three RabbitMQ nodes form one cluster |
| `PATRONI_SUPERUSER_PASSWORD` | `patroni-superuser-dev` | password of the PostgreSQL `postgres` superuser on the Patroni nodes |
| `PATRONI_REPLICATION_PASSWORD` | `patroni-replication-dev` | password of the `replicator` role used for streaming replication |
| `PATRONI_RESTAPI_PASSWORD` | `patroni-restapi-dev` | password of the Patroni REST API (`patroni` user) |
| `GRAFANA_ADMIN_USER` | `admin` | Grafana administrator account |
| `GRAFANA_ADMIN_PASSWORD` | `fieldnote-grafana-dev` | Grafana administrator password; change it outside the lab |
| `PROMETHEUS_PORT` | `9091` | host port of Prometheus in the cluster profile (dev uses 9090) |
| `GRAFANA_PORT` | `3001` | host port of Grafana in the cluster profile (dev uses 3000) |
| `ERASURE_JOB_INTERVAL_SECONDS` | `300` | how often the erasure job runs |
| `BACKUP_BUCKET` | `backups` | Garage bucket that holds the encrypted archives |
| `BACKUP_RETENTION_DAYS` | `6` | days an archive is kept (1-7; 7 is the erasure window) |
| `BACKUP_INTERVAL_SECONDS` | `86400` | how often the backup service writes an archive |
