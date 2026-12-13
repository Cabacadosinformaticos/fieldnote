#!/usr/bin/env bash
# Shared helpers for the failure-injection scenarios of the cluster profile.
# Source it from a scenario script; it installs an EXIT trap that calls the
# scenario's restore() so a failed or interrupted run still puts the cluster back.
#
# By default everything runs from the host against the Compose project fieldnote-cluster (all
# three logical nodes on one Docker host). With FIELDNOTE_TARGET=nodes the cluster is the one with
# one VM per node (infra/deploy/cluster.sh): the same scenarios run from the laptop, `docker` and
# `compose` below are shims that run each command on the VM that hosts the container, and the two
# gateways are reached through SSH tunnels on 127.0.0.1:18090 and 127.0.0.1:18092 (the node
# ports plus 10000, so they never collide with a stack running on the laptop).
#
# The brief for this block asks for health and pg_isready checks only; entry
# load arrives later with the load generator.

# No `set -e` here: chaos scripts inspect failed commands and tally them in FAILED.
set -uo pipefail

# Resolve paths relative to this script so scenarios work from any cwd.
CHAOS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$CHAOS_DIR/../.." && pwd)"
COMPOSE_FILE="$REPO_ROOT/infra/deploy/compose.cluster.yaml"
CLUSTER_NETWORK="fieldnote-cluster_cluster"

TARGET_MODE="${FIELDNOTE_TARGET:-single}"
GATEWAY1="http://127.0.0.1:8090"
GATEWAY2="http://127.0.0.1:8092"

# Recovery-time targets from fault-model.md.
TARGET_API_S=5
TARGET_DB_S=45
TARGET_MEMBER_S=60

SCENARIO="${SCENARIO:-}"
FAILED=0

# Prefer python on PATH (Windows/venv), fall back to python3 on Linux.
PYTHON="$(command -v python || command -v python3 || true)"
if [ -z "$PYTHON" ]; then
  echo "infra/chaos: python is required on the host for the HTTP, JSON and DB probes" >&2
  exit 2
fi

# ---------------------------------------------------------------- logging

# Print a timestamped line to stdout.
log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

# Epoch milliseconds used to measure recovery times.
now_ms() {
  date +%s%3N
}

# Record a passing assertion in the scenario log.
ok_check() { log "  ok    $*"; }

# Record a failing assertion and mark the whole scenario as failed.
fail_check() {
  log "  FAIL  $*"
  FAILED=1
}

# Run a command and log ok/FAIL depending on its exit status.
# check <description> <command...>
check() {
  local desc=$1
  shift
  if "$@"; then
    ok_check "$desc"
  else
    fail_check "$desc"
    return 1
  fi
}

# Emit final PASS/FAIL line and return the scenario's exit status.
finish() {
  if [ "$FAILED" -eq 0 ]; then
    log "PASS $SCENARIO"
    return 0
  fi
  log "FAIL $SCENARIO"
  return 1
}

# ---------------------------------------------------------------- lifecycle

# Scenarios override this. The EXIT trap calls it once.
restore() { :; }

# Run restore() once even on Ctrl+C or early exit, then close any SSH tunnels.
on_exit() {
  local rc=$?
  # Clear the trap first so a failing restore cannot loop recursively.
  trap - EXIT INT TERM
  restore
  if [ "$TARGET_MODE" = nodes ]; then stop_tunnels; fi
  exit "$rc"
}

trap on_exit EXIT INT TERM

# ---------------------------------------------------------------- compose

if [ "$TARGET_MODE" = nodes ]; then
  CLUSTER_NETWORK="fieldnote_cluster"
  GATEWAY1="http://127.0.0.1:18090"
  GATEWAY2="http://127.0.0.1:18092"
  read -ra NODE_SSH <<< "${NODE_HOSTS:-fieldnote-n1 fieldnote-n2 fieldnote-n3}"
  TUNNEL_PIDS=()

  # container_node <container>: the node (1-3) that hosts a container, or fail for any other word.
  container_node() {
    case "$1" in
      prometheus|grafana) echo 3 ;;
      mailpit-cluster|migrate|garage-cluster-init) echo 1 ;;
      etcd[123]|pg[123]|rabbitmq[123]|garage[123]|api[123]|traefik[123]|ts-gw[123]|      outbox-relay[123]|media-worker[123]|scheduler[123]|backup[123]|erasure-job[123])
        echo "${1: -1}" ;;
      *) return 1 ;;
    esac
  }

  # remote_docker <node> <docker arguments...>: run docker on that VM. ssh -n keeps the command
  # from swallowing the stdin of a script's read loop; a command that needs stdin passes
  # --password-stdin or -i.
  remote_docker() {
    local node=$1 flags=(-n) command
    shift
    case " $* " in *" --password-stdin "*|*" -i "*) flags=() ;; esac
    command="$(printf '%q ' docker "$@")"
    ssh "${flags[@]}" -o BatchMode=yes -o ConnectTimeout=4 "${NODE_SSH[$((node - 1))]}" "$command"
  }

  # Route a docker command to whichever VM owns the first recognised container name.
  docker() {
    local node=1 arg found
    for arg in "$@"; do
      if found="$(container_node "$arg")"; then node=$found; break; fi
    done
    remote_docker "$node" "$@"
  }

  # compose exec|stop|start|restart: the subset the scenarios use, translated to docker on the VMs.
  compose() {
    local verb=$1 service node
    shift
    case "$verb" in
      exec)
        local -a options=()
        while [ "$#" -gt 0 ] && [[ "$1" == -* ]]; do
          [ "$1" = "-T" ] || options+=("$1")
          shift
        done
        service=$1
        shift
        # compose exec keeps stdin open, docker exec does not without -i: a password read
        # from stdin would arrive empty and the command fail quietly.
        case " $* " in *" --password-stdin "*) options+=(-i) ;; esac
        docker exec "${options[@]}" "$service" "$@"
        ;;
      stop|start|restart)
        local -a options=() services=()
        while [ "$#" -gt 0 ]; do
          case "$1" in
            -t) options+=("$1" "$2"); shift 2 ;;
            *) services+=("$1"); shift ;;
          esac
        done
        for node in 1 2 3; do
          local -a here=()
          for service in "${services[@]}"; do
            [ "$(container_node "$service")" = "$node" ] && here+=("$service")
          done
          [ "${#here[@]}" -gt 0 ] && remote_docker "$node" "$verb" "${options[@]}" "${here[@]}"
        done
        return 0
        ;;
      *) echo "infra/chaos: compose $verb is not supported with FIELDNOTE_TARGET=nodes" >&2; return 2 ;;
    esac
  }

  # Keep both gateways reachable on loopback; the loop reconnects when a VM comes back.
  tunnel() {
    local node=$1 port=$2 local_port=$(($2 + 10000))
    (
      while :; do
        ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=2           -o ServerAliveCountMax=2 -L "$local_port:127.0.0.1:$port" "${NODE_SSH[$((node - 1))]}" 2>/dev/null
        sleep 1
      done
    ) &
    TUNNEL_PIDS+=($!)
  }
  tunnel 1 8090
  tunnel 2 8092
  # Mailpit (node 1, loopback 8026): the load generator reads the researcher's account link there.
  tunnel 1 8026
  export FIELDNOTE_LOADGEN_MAILPIT_URL="${FIELDNOTE_LOADGEN_MAILPIT_URL:-http://127.0.0.1:18026}"
  # Clean up background SSH tunnel processes on exit.
  stop_tunnels() { [ "${#TUNNEL_PIDS[@]}" -eq 0 ] || kill "${TUNNEL_PIDS[@]}" 2>/dev/null || true; }
  # Give the tunnels a moment to bind local ports before the precondition checks fire.
  sleep 3
else
  # Single-host mode: pass straight through to docker compose.
  compose() {
    docker compose -f "$COMPOSE_FILE" "$@"
  }
fi

# True when Docker reports the container is currently running.
container_running() {
  [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = "true" ]
}

# True when the container is healthy (if it has a healthcheck) or simply running.
container_ok() {
  local state
  state="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$1" 2>/dev/null)"
  [ "$state" = "healthy" ] || [ "$state" = "running" ]
}

# Echo the first container name from the arguments that is currently running.
first_running() {
  local name
  for name in "$@"; do
    if container_running "$name"; then
      echo "$name"
      return 0
    fi
  done
  return 1
}

# Always 127.0.0.1: localhost resolves to IPv6 first on the Windows host and
# Docker publishes on IPv4 only.
# Return the HTTP status code of an endpoint, or 0 on connection/timeout failure.
http_status() {
  "$PYTHON" -c 'import sys, urllib.request, urllib.error
try:
    with urllib.request.urlopen(sys.argv[1], timeout=3) as response:
        print(response.status)
except urllib.error.HTTPError as error:
    print(error.code)
except Exception:
    print(0)' "$1" 2>/dev/null
}

# Query the /api/v1/health status code of a gateway base URL.
gateway_status() {
  http_status "${1%/}/api/v1/health"
}

# True when the gateway returns HTTP 200 on its health endpoint.
api_health() {
  [ "$(gateway_status "$1")" = "200" ]
}

# Wait until the endpoint answers 200 on <need> consecutive samples.
stable_gateway() {
  local url=$1
  local need=${2:-3}
  local timeout=${3:-15}
  local streak=0
  local deadline=$(( $(now_ms) + timeout * 1000 ))
  while :; do
    if api_health "$url"; then
      streak=$((streak + 1))
      [ "$streak" -ge "$need" ] && return 0
    else
      streak=0
    fi
    [ "$(now_ms)" -ge "$deadline" ] && return 1
    sleep 0.5
  done
}

# Poll a predicate every <interval> seconds until it succeeds or <timeout> expires.
# Yes, calling Python inside some predicates runs every poll; still fast enough for 0.5-2s intervals.
wait_until() {
  local timeout=$1
  local interval=$2
  shift 2
  local deadline=$(( $(now_ms) + timeout * 1000 ))
  while :; do
    if "$@" >/dev/null 2>&1; then
      return 0
    fi
    [ "$(now_ms)" -ge "$deadline" ] && return 1
    sleep "$interval"
  done
}

# ---------------------------------------------------------------- PostgreSQL

# Check whether a Postgres container accepts TCP connections locally.
pg_isready_ok() {
  compose exec -T "$1" pg_isready -h 127.0.0.1 -p 5432 -U postgres >/dev/null 2>&1
}

# Fetch Patroni cluster state as JSON from whichever pg container is still up.
patroni_json() {
  [ "$#" -eq 0 ] && set -- pg1 pg2 pg3
  local host
  host="$(first_running "$@")" || return 1
  compose exec -T "$host" patronictl list -f json 2>/dev/null
}

# Print Patroni's human-readable table; tr strips CRLF from Docker's PTY output.
patroni_print() {
  [ "$#" -eq 0 ] && set -- pg1 pg2 pg3
  local host
  host="$(first_running "$@")" || return 1
  compose exec -T "$host" patronictl list 2>/dev/null | tr -d '\r'
}

# Echo member names currently holding a given Patroni role (e.g. Leader, Sync Standby).
patroni_roles() {
  local role=$1
  shift
  local json
  json="$(patroni_json "$@")" || return 1
  printf '%s' "$json" | "$PYTHON" -c 'import json, sys
role = sys.argv[1]
members = json.load(sys.stdin)
print(" ".join(m.get("Member", "") for m in members if m.get("Role") == role))' "$role"
}

# Shorthand for the current Patroni Leader member name.
patroni_leader() { patroni_roles Leader "$@"; }

# Shorthand for the current Patroni Sync Standby member name.
patroni_sync() { patroni_roles "Sync Standby" "$@"; }

# Verify Patroni has <want> healthy/streaming members, 1 Leader, and 1 Sync Standby.
# patroni_ok <expected member count> [candidate members]
patroni_ok() {
  local want=$1
  shift
  local json
  json="$(patroni_json "$@")" || return 1
  printf '%s' "$json" | "$PYTHON" -c 'import json, sys
want = int(sys.argv[1])
members = json.load(sys.stdin)
roles = [m.get("Role") for m in members]
states = [m.get("State") for m in members]
ok = (len(members) == want
      and roles.count("Leader") == 1
      and roles.count("Sync Standby") == 1
      and all(s in ("running", "streaming") for s in states))
sys.exit(0 if ok else 1)' "$want"
}

# Count how many members Patroni currently sees in the cluster.
patroni_member_count() {
  local json
  json="$(patroni_json "$@")" || { echo 0; return 0; }
  printf '%s' "$json" | "$PYTHON" -c 'import json, sys
try:
    print(len(json.load(sys.stdin)))
except Exception:
    print(0)'
}

# A real readiness probe for the API: the /health route is still a stub, so a
# database-independent 200 does not prove that the replica can reach PostgreSQL.
api_db_ok() {
  compose exec -T "$1" python -c 'import os, psycopg
url = os.environ["FIELDNOTE_DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://", 1)
with psycopg.connect(url, connect_timeout=3) as connection:
    connection.execute("select 1")' >/dev/null 2>&1
}

# ---------------------------------------------------------------- RabbitMQ

# Fetch RabbitMQ cluster_status JSON from any running broker container.
rabbit_json() {
  [ "$#" -eq 0 ] && set -- rabbitmq1 rabbitmq2 rabbitmq3
  local host
  host="$(first_running "$@")" || return 1
  compose exec -T "$host" rabbitmqctl cluster_status --formatter json 2>/dev/null
}

# Number of broker nodes currently reported in running_nodes.
rabbit_count() {
  local json
  json="$(rabbit_json "$@")" || return 1
  printf '%s' "$json" | "$PYTHON" -c 'import json, sys
print(len(json.load(sys.stdin).get("running_nodes", [])))'
}

# Number of network partitions currently reported by RabbitMQ.
rabbit_partitions() {
  local json
  json="$(rabbit_json "$@")" || return 1
  printf '%s' "$json" | "$PYTHON" -c 'import json, sys
print(len(json.load(sys.stdin).get("partitions") or {}))'
}

# rabbit_ok <expected running nodes> [candidate nodes]
rabbit_ok() {
  local want=$1
  shift
  local json
  json="$(rabbit_json "$@")" || return 1
  printf '%s' "$json" | "$PYTHON" -c 'import json, sys
want = int(sys.argv[1])
status = json.load(sys.stdin)
ok = (len(status.get("running_nodes", [])) == want
      and not (status.get("partitions") or {}))
sys.exit(0 if ok else 1)' "$want"
}

# ---------------------------------------------------------------- Garage

# Run `garage status` on the first running Garage container.
garage_status() {
  [ "$#" -eq 0 ] && set -- garage1 garage2 garage3
  local host
  host="$(first_running "$@")" || return 1
  # GARAGE_CONFIG_FILE points at the rendered config; no absolute container path
  # is passed here because Git Bash would rewrite it on the Windows host.
  compose exec -T "$host" garage status 2>/dev/null
}

# Parse the 16-hex node IDs under HEALTHY NODES and return their hostnames.
garage_hosts() {
  garage_status "$@" | awk '
    /HEALTHY NODES/ { healthy = 1; next }
    /^====/        { healthy = 0 }
    healthy && $1 ~ /^[0-9a-f]{16}$/ { print $2 }
  '
}

# Count healthy Garage nodes; grep -c exits 1 on 0 matches so `|| true` keeps -u/-e callers happy.
garage_count() {
  garage_hosts "$@" | grep -c . || true
}

# garage_ok <expected healthy nodes> [candidate nodes]
garage_ok() {
  local want=$1
  shift
  [ "$(garage_count "$@")" = "$want" ]
}

# ---------------------------------------------------------------- nodes

# The containers Compose gives each logical node. migrate and
# garage-cluster-init are one-shot services and are not part of a node.
node_services() {
  case "$1" in
    node1) echo "etcd1 pg1 rabbitmq1 garage1 api1 traefik1 outbox-relay1" ;;
    node2) echo "etcd2 pg2 rabbitmq2 garage2 api2 traefik2 outbox-relay2 media-worker2" ;;
    node3) echo "etcd3 pg3 rabbitmq3 garage3 api3 media-worker3" ;;
    *) return 1 ;;
  esac
}

# True if the named container exists in Docker (even if stopped).
service_exists() {
  docker inspect "$1" >/dev/null 2>&1
}

# The containers of a node that actually exist in the Compose project. A
# service can be defined but never created (for example a profile started
# before that service was added), and stopping it would fail.
node_containers() {
  local -a services
  local service
  local -a existing=()
  read -ra services <<< "$(node_services "$1")" || return 1
  for service in "${services[@]}"; do
    service_exists "$service" && existing+=("$service")
  done
  [ "${#existing[@]}" -gt 0 ] || return 1
  printf '%s\n' "${existing[*]}"
}

# True when every existing container belonging to the given node is healthy/running.
node_ok() {
  local -a services
  local service
  read -ra services <<< "$(node_containers "$1")" || return 1
  for service in "${services[@]}"; do
    container_ok "$service" || return 1
  done
}

# True when none of the node's containers are running.
node_down() {
  local -a services
  local service
  read -ra services <<< "$(node_containers "$1")" || return 1
  for service in "${services[@]}"; do
    if container_running "$service"; then
      return 1
    fi
  done
  return 0
}

# The gateways live on nodes 1 and 2; node 3 has none.
surviving_gateways() {
  local node=$1
  [ "$node" != "node1" ] && echo "$GATEWAY1"
  [ "$node" != "node2" ] && echo "$GATEWAY2"
}

# Pick a node that holds neither the leader nor the synchronous standby, so a
# scenario about node loss does not also become a database failover.
pick_spare_node() {
  local leader sync leader_node sync_node node
  leader="$(patroni_leader)" || return 1
  sync="$(patroni_sync)" || return 1
  [ -n "$leader" ] && [ -n "$sync" ] || return 1
  leader_node="node${leader#pg}"
  sync_node="node${sync#pg}"
  for node in node2 node3 node1; do
    if [ "$node" != "$leader_node" ] && [ "$node" != "$sync_node" ]; then
      echo "$node"
      return 0
    fi
  done
  return 1
}

# SIGKILL and keep the container down until crash_start. A manual docker kill is
# a manual stop, so Docker's restart policy already leaves it down; setting the
# policy to no makes that explicit and survives a daemon restart mid-scenario.
# (calma, o crash_start volta a pôr isto a correr no restore)
crash_stop() {
  docker update --restart=no "$1" >/dev/null 2>&1 || return 1
  docker kill "$1" >/dev/null 2>&1
}

# Restore the restart policy and start a container stopped via crash_stop.
crash_start() {
  docker update --restart=unless-stopped "$1" >/dev/null 2>&1 || return 1
  docker start "$1" >/dev/null 2>&1
}

# ---------------------------------------------------------------- reports

# Log a one-block snapshot of Patroni, RabbitMQ, Garage, and both gateways.
print_cluster_state() {
  local leader sync members rabbit garage h1 h2
  leader="$(patroni_leader 2>/dev/null)" || leader="?"
  sync="$(patroni_sync 2>/dev/null)" || sync="?"
  members="$(patroni_member_count 2>/dev/null)" || members=0
  rabbit="$(rabbit_count rabbitmq1 rabbitmq2 rabbitmq3 2>/dev/null)" || rabbit="?"
  garage="$(garage_count garage1 garage2 garage3 2>/dev/null)" || garage="?"
  h1="$(gateway_status "$GATEWAY1")"
  h2="$(gateway_status "$GATEWAY2")"
  log "  patroni: ${members}/3 members, leader ${leader:-none}, sync standby ${sync:-none}"
  log "  rabbitmq: ${rabbit}/3 running, garage: ${garage}/3 healthy"
  log "  gateway 1 (${GATEWAY1#http://}): HTTP ${h1}, gateway 2 (${GATEWAY2#http://}): HTTP ${h2}"
}
