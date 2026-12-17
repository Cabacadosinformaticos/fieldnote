#!/usr/bin/env bash
# Laptop-side control of the Fieldnote cluster that runs one VM per node.
#
#   cluster.sh init [--secrets-from <ssh host>] [--public-url <url>]
#                                                one-time setup of the three VMs
#   cluster.sh roles                            apply least-privilege PostgreSQL roles
#   cluster.sh sync                              ship the repository to the three VMs
#   cluster.sh up                                build, then start the whole cluster in order
#   cluster.sh stop                              stop every container (volumes stay)
#   cluster.sh start-node <1|2|3>                start one node again (it rejoins the others)
#   cluster.sh stop-node <1|2|3>                 stop the containers of one node
#   cluster.sh status                            containers and the state of Patroni, RabbitMQ, Garage
#   cluster.sh smoke                             end-to-end smoke test through both gateways
#   cluster.sh tunnels                           open the SSH tunnels used by the seed and the chaos scripts
#   cluster.sh ssh <1|2|3> [command...]          shell or command on a node
#
# The VMs are reached as `fieldnote-n1`, `fieldnote-n2` and `fieldnote-n3` (~/.ssh/config, with a
# ProxyJump over the Proxmox host). NODE_HOSTS overrides the three names. Nothing here deletes a
# volume, a container or a VM.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
read -ra HOSTS <<<"${NODE_HOSTS:-fieldnote-n1 fieldnote-n2 fieldnote-n3}"
REMOTE_REPO="${REMOTE_REPO:-/srv/fieldnote/repo}"
REMOTE_DEPLOY="$REMOTE_REPO/infra/deploy"
SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=10)
# LAN addresses of the three VMs, used to advertise the Swarm control plane.
read -ra ADVERTISE <<<"${NODE_IPS:-192.168.1.26 192.168.1.27 192.168.1.28}"

# Short timestamped section banner and node-lookup helpers.
log() { printf '== %s\n' "$*"; }
node_host() { printf '%s' "${HOSTS[$(($1 - 1))]}"; }
# Run a shell command on node <1|2|3> in batch mode.
run() { local n=$1; shift; ssh "${SSH_OPTS[@]}" "$(node_host "$n")" "$@"; }

# Run the same remote command on the three nodes at once; fail if any of them fails.
parallel() {
    local command=$1 n pid
    local -a pids=()
    for n in 1 2 3; do
        (run "$n" "$command" 2>&1 | sed "s/^/[n$n] /") &
        pids+=($!)
    done
    local failed=0
    for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
    return "$failed"
}

# Fail early with exit 2 when a subcommand receives a bad node number.
valid_node() { case "${1:-}" in 1 | 2 | 3) ;; *) echo "node must be 1, 2 or 3" >&2; exit 2 ;; esac; }

# Push committed main via git bundle plus any uncommitted infra/tools edits via tar.
cmd_sync() {
    log "shipping the repository (committed state plus uncommitted files under infra/ and tools/)"
    local bundle overlay
    bundle="$(mktemp -u).bundle"
    overlay="$(mktemp)"
    git -C "$REPO_ROOT" bundle create "$bundle" main >/dev/null 2>&1
    # Modified and new files that are not ignored: secrets and .env files are ignored by git, so
    # they never travel with the code.
    git -C "$REPO_ROOT" ls-files -m -o --exclude-standard -- infra tools/demo-data tools/loadgen |
        while read -r file; do [ -f "$REPO_ROOT/$file" ] && printf '%s\n' "$file"; done >"$overlay"
    local n
    for n in 1 2 3; do
        scp "${SSH_OPTS[@]}" -q "$bundle" "$(node_host "$n"):/tmp/fieldnote.bundle"
        run "$n" "set -e; mkdir -p $REMOTE_REPO; cd $REMOTE_REPO;
            [ -d .git ] || git init -q -b main .;
            git fetch -q /tmp/fieldnote.bundle main:refs/remotes/laptop/main;
            git checkout -q -f -B main refs/remotes/laptop/main; rm -f /tmp/fieldnote.bundle"
        if [ -s "$overlay" ]; then
            # Pipe tar directly over SSH so uncommitted edits land without rsync on the VMs.
            tar -C "$REPO_ROOT" -cf - -T "$overlay" | run "$n" "tar -C $REMOTE_REPO -xf -"
        fi
        run "$n" "chmod +x $REMOTE_DEPLOY/*.sh $REMOTE_REPO/infra/chaos/*.sh 2>/dev/null || true"
        echo "  node $n: $(run "$n" "git -C $REMOTE_REPO rev-parse --short HEAD") + $(wc -l <"$overlay") local files"
    done
    rm -f "$bundle" "$overlay"
}

# One-time VM setup: sync code, form Swarm overlay networks, generate/distribute .env and secrets.
cmd_init() {
    local secrets_from="" public_url=""
    while [ "$#" -gt 0 ]; do
        case "$1" in
            --secrets-from) secrets_from="${2:?ssh host}"; shift 2 ;;
            --public-url) public_url="${2:?url}"; shift 2 ;;
            *) echo "unknown option: $1" >&2; exit 2 ;;
        esac
    done
    # The origin the phones use for media. Without it, take it from the single-VM deployment.
    if [ -z "$public_url" ] && [ -n "$secrets_from" ]; then
        public_url="$(ssh "${SSH_OPTS[@]}" "$secrets_from"             "sed -n 's/^FIELDNOTE_MEDIA_PUBLIC_ENDPOINT=//p' $REMOTE_DEPLOY/.env" || true)"
    fi

    log "checking the three VMs"
    local n
    for n in 1 2 3; do run "$n" 'hostname; docker --version; cloud-init status || true' | sed "s/^/[n$n] /"; done

    cmd_sync

    log "Docker Swarm, used only for the overlay networks"
    if [ "$(run 1 "docker info --format '{{.Swarm.LocalNodeState}}'")" != active ]; then
        run 1 "docker swarm init --advertise-addr ${ADVERTISE[0]} --listen-addr ${ADVERTISE[0]}:2377 >/dev/null"
    fi
    local token
    token="$(run 1 'docker swarm join-token -q manager')"
    for n in 2 3; do
        if [ "$(run "$n" "docker info --format '{{.Swarm.LocalNodeState}}'")" != active ]; then
            run "$n" "docker swarm join --token $token --advertise-addr ${ADVERTISE[$((n - 1))]} \
                --listen-addr ${ADVERTISE[$((n - 1))]}:2377 ${ADVERTISE[0]}:2377 >/dev/null"
        fi
    done
    run 1 "docker network inspect fieldnote_cluster >/dev/null 2>&1 ||
        docker network create -d overlay --attachable --subnet 172.30.0.0/16 fieldnote_cluster >/dev/null"
    run 1 "docker network inspect fieldnote_edge >/dev/null 2>&1 ||
        docker network create -d overlay --attachable --subnet 172.31.0.0/16 fieldnote_edge >/dev/null"
    run 1 'docker node ls'

    # umask 077 ensures generated secrets and copied .env are never world-readable.
    log "secrets: .env (generated once on node 1, then copied), api.env and backup_public.pem"
    run 1 "cd $REMOTE_DEPLOY && [ -f .env ] || {
        umask 077
        rand() { openssl rand -hex \"\$1\"; }
        sed -e \"s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=\$(rand 16)|\" \
            -e \"s|^FIELDNOTE_API_DB_PASSWORD=.*|FIELDNOTE_API_DB_PASSWORD=\$(rand 32)|\" \
            -e \"s|^FIELDNOTE_SCHEDULER_DB_PASSWORD=.*|FIELDNOTE_SCHEDULER_DB_PASSWORD=\$(rand 32)|\" \
            -e \"s|^FIELDNOTE_MEDIA_WORKER_DB_PASSWORD=.*|FIELDNOTE_MEDIA_WORKER_DB_PASSWORD=\$(rand 32)|\" \
            -e \"s|^FIELDNOTE_BACKUP_DB_PASSWORD=.*|FIELDNOTE_BACKUP_DB_PASSWORD=\$(rand 32)|\" \
            -e \"s|^RABBITMQ_PASSWORD=.*|RABBITMQ_PASSWORD=\$(rand 16)|\" \
            -e \"s|^RABBITMQ_ERLANG_COOKIE=.*|RABBITMQ_ERLANG_COOKIE=\$(rand 16)|\" \
            -e \"s|^PATRONI_SUPERUSER_PASSWORD=.*|PATRONI_SUPERUSER_PASSWORD=\$(rand 16)|\" \
            -e \"s|^PATRONI_REPLICATION_PASSWORD=.*|PATRONI_REPLICATION_PASSWORD=\$(rand 16)|\" \
            -e \"s|^PATRONI_RESTAPI_PASSWORD=.*|PATRONI_RESTAPI_PASSWORD=\$(rand 16)|\" \
            -e \"s|^GARAGE_RPC_SECRET=.*|GARAGE_RPC_SECRET=\$(rand 32)|\" \
            -e \"s|^GARAGE_ADMIN_TOKEN=.*|GARAGE_ADMIN_TOKEN=\$(rand 16)|\" \
            -e \"s|^GARAGE_METRICS_TOKEN=.*|GARAGE_METRICS_TOKEN=\$(rand 16)|\" \
            -e \"s|^GARAGE_ACCESS_KEY=.*|GARAGE_ACCESS_KEY=GK\$(rand 12)|\" \
            -e \"s|^GARAGE_SECRET_KEY=.*|GARAGE_SECRET_KEY=\$(rand 32)|\" \
            -e \"s|^GRAFANA_ADMIN_PASSWORD=.*|GRAFANA_ADMIN_PASSWORD=\$(rand 12)|\" \
            -e \"s|^FIELDNOTE_ENVIRONMENT=.*|FIELDNOTE_ENVIRONMENT=production|\"             .env.example > .env
        [ -z '$public_url' ] || echo 'FIELDNOTE_MEDIA_PUBLIC_ENDPOINT=$public_url' >> .env
        echo generated .env on node 1
    }"
    # Existing deployments may already have .env from before the service roles were added.
    run 1 "cd $REMOTE_DEPLOY && for name in FIELDNOTE_API_DB_PASSWORD FIELDNOTE_SCHEDULER_DB_PASSWORD FIELDNOTE_MEDIA_WORKER_DB_PASSWORD FIELDNOTE_BACKUP_DB_PASSWORD; do
        if ! grep -q \"^\${name}=\" .env; then
            printf '%s=%s\\n' \"\$name\" \"\$(openssl rand -hex 32)\" >> .env
        fi
    done"
    # Stream .env via tar so file permissions survive without touching disk on the laptop.
    for n in 2 3; do
        run 1 "cd $REMOTE_DEPLOY && tar -cf - .env" | run "$n" "cd $REMOTE_DEPLOY && umask 077 && tar -xf -"
    done
    if [ -n "$secrets_from" ]; then
        local file
        for file in api.env secrets/backup_public.pem; do
            for n in 1 2 3; do
                [ "$n" != 1 ] && [ "$file" = secrets/backup_public.pem ] && continue
                ssh "${SSH_OPTS[@]}" "$secrets_from" "cat $REMOTE_DEPLOY/$file" |
                    run "$n" "umask 077; mkdir -p $REMOTE_DEPLOY/secrets; cat > $REMOTE_DEPLOY/$file"
            done
        done
        echo "  copied api.env to the three nodes and backup_public.pem to node 1 from $secrets_from"
    else
        for n in 1 2 3; do
            run "$n" "[ -f $REMOTE_DEPLOY/api.env ]" || echo "  node $n has no api.env (copy it, see api.env.example)"
        done
        # the key pair is made off the cluster (infra/backup-offsite/README.md); only the public half lives here
        run 1 "[ -f $REMOTE_DEPLOY/secrets/backup_public.pem ]" ||
            echo "  node 1 has no secrets/backup_public.pem: copy the public key from the off-host machine"
    fi
    log "init done: run 'cluster.sh up'"
}

# Apply roles on the current Patroni leader, using credentials stored on node 1.
cmd_roles() {
    local leader leader_node
    leader="$(run 1 "docker exec pg1 /opt/patroni/bin/python -c 'import json,urllib.request; d=json.load(urllib.request.urlopen(\"http://127.0.0.1:8008/cluster\", timeout=4)); print(next(m[\"name\"] for m in d[\"members\"] if m.get(\"role\") == \"leader\"))'")"
    case "$leader" in pg1 | pg2 | pg3) ;; *)
        echo "could not identify the Patroni leader from node 1" >&2
        return 1
        ;;
    esac
    leader_node="${leader#pg}"
    log "applying PostgreSQL roles on leader $leader"
    run "$leader_node" "cd $REMOTE_DEPLOY && set -a && . ./.env && set +a &&
        docker exec -i pg$leader_node psql -U postgres -d \"\$POSTGRES_DB\" --single-transaction -v ON_ERROR_STOP=1 -v api_password=\"\$FIELDNOTE_API_DB_PASSWORD\" -v scheduler_password=\"\$FIELDNOTE_SCHEDULER_DB_PASSWORD\" -v media_worker_password=\"\$FIELDNOTE_MEDIA_WORKER_DB_PASSWORD\" -v backup_password=\"\$FIELDNOTE_BACKUP_DB_PASSWORD\" -f - < $REMOTE_DEPLOY/postgres/roles.sql"
}

# Build images and bring up data services first, then apps (node 1 first to migrate DB).
cmd_up() {
    log "building the images on the three VMs (parallel)"
    parallel 'n=${HOSTNAME##*n}; cd '"$REMOTE_DEPLOY"' && docker compose -f compose.node$n.yaml build -q' >/dev/null
    log "data services on the three VMs (parallel)"
    parallel 'n=${HOSTNAME##*n}; cd '"$REMOTE_DEPLOY"' && ./start-node.sh $n infra'
    log "node 1 applications (migrates the schema, bootstraps Garage)"
    run 1 "cd $REMOTE_DEPLOY && ./start-node.sh 1 apps" | sed 's/^/[n1] /'
    # A migration can add a column that a service reads, so the grants follow every migration.
    cmd_roles
    log "node 2 and node 3 applications (parallel)"
    local pid2 pid3
    (run 2 "cd $REMOTE_DEPLOY && ./start-node.sh 2 apps" | sed 's/^/[n2] /') & pid2=$!
    (run 3 "cd $REMOTE_DEPLOY && ./start-node.sh 3 apps" | sed 's/^/[n3] /') & pid3=$!
    wait "$pid2" "$pid3"
    cmd_status
}

# Stop containers in reverse node order (3 -> 2 -> 1) so node 1's primary steps down last.
cmd_stop() {
    log "stopping the containers of every node, in the reverse order (volumes stay)"
    local n
    for n in 3 2 1; do
        run "$n" "cd $REMOTE_DEPLOY && docker compose -f compose.node$n.yaml stop -t 20" 2>&1 | sed "s/^/[n$n] /" || true
    done
}

# Bring a single VM's Compose stack back up (infra + apps).
cmd_start_node() {
    valid_node "${1:-}"
    run "$1" "cd $REMOTE_DEPLOY && ./start-node.sh $1 all"
}

# Gracefully stop all containers on one VM without touching its volumes.
cmd_stop_node() {
    valid_node "${1:-}"
    run "$1" "cd $REMOTE_DEPLOY && docker compose -f compose.node$1.yaml stop -t 20"
}

# Print container health plus Patroni, RabbitMQ, and Garage cluster status.
cmd_status() {
    local n
    for n in 1 2 3; do
        log "node $n ($(node_host "$n"))"
        run "$n" "docker ps --format '{{.Names}}\t{{.Status}}' | sort" 2>&1 || echo "  unreachable"
    done
    log "cluster state"
    local host
    for n in 1 2 3; do
        if run "$n" "docker exec pg$n patronictl list" 2>/dev/null; then break; fi
    done
    for n in 1 2 3; do
        if run "$n" "docker exec rabbitmq$n rabbitmqctl cluster_status --formatter json" 2>/dev/null |
            python -c 'import json,sys; d=json.load(sys.stdin); print("rabbitmq running_nodes:", len(d["running_nodes"]), "partitions:", len(d.get("partitions") or {}))' 2>/dev/null; then break; fi
    done
    for n in 1 2 3; do
        if run "$n" "docker exec garage$n garage status" 2>/dev/null | sed -n '1,12p'; then break; fi
    done
    host=$(run 1 'docker exec api1 python -c "print(1)"' 2>/dev/null || true)
    [ -n "$host" ] || true
}

# Background tunnels: gateway 1 and 2, Mailpit, Patroni ports 5441-5443 (for seed.py) and Grafana.
# Every local port is the node port plus 10000, so a stack running on the laptop (8090, 8026,
# 5441...) never gets in the way. The loop reconnects, so a VM that restarts gets its tunnel back.
# Keep one SSH port-forward alive per node, reconnecting automatically if a VM reboots.
tunnel_loop() {
    local node=$1; shift
    while :; do
        ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=5 -o ServerAliveCountMax=2 "${SSH_OPTS[@]}" "$@" "$(node_host "$node")" 2>/dev/null
        sleep 1
    done
}

# Spawn background tunnel loops for gateways, Mailpit, Postgres, and Grafana.
# Cuidado com as portas: +10000 para não bater com o stack local.
start_tunnels() {
    tunnel_loop 1 -L 18090:127.0.0.1:8090 -L 18026:127.0.0.1:8026 -L 15441:127.0.0.1:5441 &
    TUNNEL_PIDS+=($!)
    tunnel_loop 2 -L 18092:127.0.0.1:8092 -L 15442:127.0.0.1:5442 &
    TUNNEL_PIDS+=($!)
    tunnel_loop 3 -L 15443:127.0.0.1:5443 -L 13001:127.0.0.1:3001 &
    TUNNEL_PIDS+=($!)
    sleep 3
}

# Kill all background SSH forwarders on exit.
TUNNEL_PIDS=()
stop_tunnels() { [ "${#TUNNEL_PIDS[@]}" -eq 0 ] || kill "${TUNNEL_PIDS[@]}" 2>/dev/null || true; }

# Open tunnels and block until Ctrl+C so local tools (seed.py, chaos) can reach the cluster.
cmd_tunnels() {
    trap stop_tunnels EXIT INT TERM
    start_tunnels
    cat <<MSG
Tunnels open (Ctrl+C closes them):
  gateway 1 http://127.0.0.1:18090   gateway 2 http://127.0.0.1:18092   Mailpit http://127.0.0.1:18026
  PostgreSQL 127.0.0.1:15441 (pg1) 15442 (pg2) 15443 (pg3)   Grafana http://127.0.0.1:13001
MSG
    wait
}

# Open temporary tunnels, probe both gateways, and run smoke.sh against node 1.
cmd_smoke() {
    trap stop_tunnels EXIT INT TERM
    start_tunnels
    local rc=0
    local gateway
    for gateway in 18090 18092; do
        printf 'gateway %s: ' "$gateway"
        curl -sS -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:$gateway/api/v1/health" || rc=1
    done
    FIELDNOTE_BASE_URL=http://127.0.0.1:18090 "$SCRIPT_DIR/smoke.sh" --target nodes || rc=1
    exit "$rc"
}

# Open an interactive shell or run a one-off command on node <1|2|3>.
cmd_ssh() {
    valid_node "${1:-}"
    local n=$1
    shift
    if [ "$#" -eq 0 ]; then ssh "$(node_host "$n")"; else run "$n" "$@"; fi
}

case "${1:-}" in
    init) shift; cmd_init "$@" ;;
    roles) cmd_roles ;;
    sync) cmd_sync ;;
    up) cmd_up ;;
    stop) cmd_stop ;;
    start-node) shift; cmd_start_node "$@" ;;
    stop-node) shift; cmd_stop_node "$@" ;;
    status) cmd_status ;;
    smoke) cmd_smoke ;;
    tunnels) cmd_tunnels ;;
    ssh) shift; cmd_ssh "$@" ;;
    # Reuse the header comment block as usage help when no valid subcommand matches.
    *) sed -n '2,15p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
