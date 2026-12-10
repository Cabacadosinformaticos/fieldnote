#!/usr/bin/env bash
# Start one node of the Fieldnote cluster on the VM that hosts it.
#
#   start-node.sh <1|2|3> [infra|apps|all]
#
# `infra` starts the data services of the node (etcd, PostgreSQL/Patroni, RabbitMQ, Garage).
# `apps` waits until the three nodes form one cluster (Patroni leader and synchronous standby,
# RabbitMQ with three members, Garage with three nodes) and then starts everything else.
# `all` (the default) does both. A Compose `depends_on` cannot reach another VM, so this script
# is what orders the start-up across the VMs; `cluster.sh up` runs the `infra` step on the three
# VMs at once and then the `apps` steps in order (node 1 first: it migrates the schema).
#
# Needs the Swarm overlay networks (cluster.sh init). Never removes volumes or containers.
set -euo pipefail

NODE="${1:-}"
PHASE="${2:-all}"
case "$NODE" in 1 | 2 | 3) ;; *)
    echo "usage: $0 <1|2|3> [infra|apps|all]" >&2
    exit 2
    ;;
esac
case "$PHASE" in infra | apps | all) ;; *)
    echo "usage: $0 <1|2|3> [infra|apps|all]" >&2
    exit 2
    ;;
esac

cd "$(dirname "${BASH_SOURCE[0]}")"
FILE="compose.node${NODE}.yaml"
WAIT_SECONDS="${FIELDNOTE_WAIT_SECONDS:-300}"

# Compose wrapper and node-prefixed logger for this VM.
compose() { docker compose -f "$FILE" "$@"; }
log() { printf '[node %s] %s\n' "$NODE" "$*"; }

for network in fieldnote_cluster fieldnote_edge; do
    docker network inspect "$network" >/dev/null 2>&1 ||
        { log "network $network is missing: run cluster.sh init first"; exit 1; }
done

[ -f api.env ] || log "warning: api.env is missing, the services start with their development secrets"

# Partition the node's services into stateful data layer vs application/gateway services.
mapfile -t ALL_SERVICES < <(compose config --services)
INFRA=()
APPS=()
for service in "${ALL_SERVICES[@]}"; do
    if [[ "$service" =~ ^(etcd|pg|rabbitmq|garage)[0-9]$ ]]; then
        INFRA+=("$service")
    else
        APPS+=("$service")
    fi
done

# Run a python snippet in this node's PostgreSQL image (it has Python and sits on the cluster network).
probe() { docker exec -i "pg${NODE}" /opt/patroni/bin/python -c "$1"; }

# True once Patroni reports exactly one leader and at least one synchronous standby.
patroni_ready() {
    probe '
import json, sys, urllib.request
data = json.load(urllib.request.urlopen("http://127.0.0.1:8008/cluster", timeout=4))
roles = [m.get("role") for m in data["members"]]
sys.exit(0 if roles.count("leader") == 1 and "sync_standby" in roles else 1)'
}

# True once RabbitMQ sees all 3 running brokers in the cluster.
rabbit_ready() {
    [ "$(docker exec "rabbitmq${NODE}" rabbitmqctl cluster_status --formatter json 2>/dev/null |
        grep -o '"running_nodes":\[[^]]*\]' | grep -o 'rabbit@' | wc -l)" -ge 3 ]
}

# True once Garage reports 3 healthy storage nodes.
garage_ready() {
    [ "$(docker exec "garage${NODE}" garage status 2>/dev/null |
        awk '/HEALTHY NODES/ {h=1; next} /^====/ {h=0} h && $1 ~ /^[0-9a-f]{16}$/ {n++} END {print n+0}')" -ge 3 ]
}

# The API of node 1 answers once the schema is migrated; nodes 2 and 3 wait for it.
schema_ready() {
    probe '
import sys, urllib.request
urllib.request.urlopen("http://api1:8000/api/v1/health/ready", timeout=4)' >/dev/null 2>&1
}

# Poll a readiness predicate using Bash's $SECONDS counter until WAIT_SECONDS elapses.
wait_for() {
    local description="$1"
    shift
    local deadline=$((SECONDS + WAIT_SECONDS))
    until "$@" >/dev/null 2>&1; do
        if [ "$SECONDS" -ge "$deadline" ]; then
            log "timed out after ${WAIT_SECONDS}s waiting for: $description"
            return 1
        fi
        sleep 3
    done
    log "ok: $description"
}

if [ "$PHASE" = infra ] || [ "$PHASE" = all ]; then
    log "starting ${INFRA[*]}"
    compose up -d --build --quiet-pull "${INFRA[@]}"
fi

if [ "$PHASE" = apps ] || [ "$PHASE" = all ]; then
    wait_for "PostgreSQL has a Patroni leader and a synchronous standby" patroni_ready
    wait_for "RabbitMQ has three running members" rabbit_ready
    wait_for "Garage sees three healthy nodes" garage_ready
    # Only node 1 runs `migrate`; nodes 2 and 3 hold off starting apps until api1 is ready.
    if [ "$NODE" != 1 ]; then
        wait_for "node 1 has migrated the schema (api1 ready)" schema_ready
    fi
    log "starting ${APPS[*]}"
    compose up -d --build --quiet-pull "${APPS[@]}"
fi

compose ps --format 'table {{.Name}}\t{{.Status}}'
