#!/usr/bin/env bash
# Fault scenario 12 (one VM per node only): hard-stop the whole VM of one node, watch the other
# two keep serving, then start the VM again.
# Expected: the surviving nodes keep a gateway answering, Patroni elects or keeps a leader that
# has a synchronous standby, RabbitMQ and Garage keep a quorum, and the VM rejoins on its own
# after the boot (every container restarts with the Docker daemon).
#
# `qm stop` is a power-off, not a shutdown: nothing flushes. It never destroys the VM. The
# Proxmox host is reached with ssh $PROXMOX_SSH (default proxmox-host, passwordless sudo) and the
# VM ids are 261, 262 and 263 for nodes 1, 2 and 3 (override with VMID_BASE=260).
#
# Usage: FIELDNOTE_TARGET=nodes bash infra/chaos/fs12-stop-vm.sh [node1|node2|node3]
# Default: node1, the worst case (PostgreSQL leader, gateway 1, scheduler lease, backups).

# Force nodes mode because this scenario powers off an entire Proxmox VM.
export FIELDNOTE_TARGET=nodes
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"

SCENARIO="FS12 stop a whole VM"
PROXMOX_SSH="${PROXMOX_SSH:-proxmox-host}"
VMID_BASE="${VMID_BASE:-260}"
TARGET_NODE="${1:-node1}"
case "$TARGET_NODE" in
  node1|node2|node3) ;;
  *) log "unknown node: $TARGET_NODE"; exit 2 ;;
esac
N="${TARGET_NODE#node}"
VMID=$(( VMID_BASE + N ))

# Wrapper to run Proxmox qm commands over SSH with passwordless sudo (hard power-off, no polite ACPI wait).
qm() { ssh -o BatchMode=yes "$PROXMOX_SSH" sudo qm "$@"; }

# Members that stay up.
SURV_PG=(); SURV_RABBIT=(); SURV_GARAGE=(); SURV_API=()
for i in 1 2 3; do
  [ "$i" = "$N" ] && continue
  SURV_PG+=("pg$i"); SURV_RABBIT+=("rabbitmq$i"); SURV_GARAGE+=("garage$i"); SURV_API+=("api$i")
done
SURV_GATEWAYS="$(surviving_gateways "$TARGET_NODE")"

log "$SCENARIO: target $TARGET_NODE (VM $VMID)"
if ! patroni_ok 3 || ! rabbit_ok 3 || ! garage_ok 3; then
  log "precondition failed: all three members must be present in every cluster"
  exit 2
fi
if ! api_health "$GATEWAY1" || ! api_health "$GATEWAY2"; then
  log "precondition failed: both gateways must answer HTTP 200 before the stop"
  exit 2
fi
OLD_LEADER="$(patroni_leader)"
OLD_SYNC="$(patroni_sync)"
log "state before: leader ${OLD_LEADER}, sync standby ${OLD_SYNC}"
print_cluster_state

# EXIT-trap hook to power the VM back on if the script fails or is interrupted.
VM_STOPPED=0
restore() {
  if [ "$VM_STOPPED" -eq 1 ]; then
    log "restoring: qm start $VMID"
    qm start "$VMID" >/dev/null 2>&1 || true
    VM_STOPPED=0
  fi
}

WANT="gateway leader_sync api_db rabbit garage"
# The lease only has to move when the stopped node held it (schedulers run on nodes 1 and 2).
if [ "$N" != 3 ] && docker logs "scheduler$N" 2>&1 | grep "scheduler.lease" | tail -1 | grep -q "acquired"; then
  WANT="$WANT lease"
  log "scheduler$N holds the lease: it has to move to the other replica"
fi

# Check whether the surviving scheduler logged a fresh lease acquisition since t0.
lease_acquired() {
  local s
  for s in scheduler1 scheduler2; do
    [ "$s" = "scheduler$N" ] && continue
    docker logs --since "$LEASE_SINCE" "$s" 2>&1 | grep -q "acquired the scheduler lease" && return 0
  done
  return 1
}

# Backdate --since by 10 s for minor clock skew between laptop and VM.
LEASE_SINCE="$(date -u -d '-10 seconds' +%Y-%m-%dT%H:%M:%SZ)"
log "injecting: qm stop $VMID (power off)"
t0="$(now_ms)"
qm stop "$VMID" >/dev/null
VM_STOPPED=1
log "  the VM was off ${t0}+$(( $(now_ms) - t0 )) ms after the command started"

# Poll the survivors. A condition's time is the first sample at which it holds.
declare -A T=()
g_fail=0
deadline=$(( t0 + 120000 ))
want="$WANT"

while :; do
  if [ -z "${T[gateway]:-}" ]; then
    ok=1
    for gw in $SURV_GATEWAYS; do api_health "$gw" || ok=0; done
    [ "$ok" -eq 1 ] && T[gateway]=$(( $(now_ms) - t0 )) || g_fail=$(( g_fail + 1 ))
  fi
  if [ -z "${T[leader_sync]:-}" ]; then
    leader="$(patroni_leader "${SURV_PG[@]}" 2>/dev/null)"
    sync="$(patroni_sync "${SURV_PG[@]}" 2>/dev/null)"
    if [ -n "$leader" ] && [ -n "$sync" ] && [ "$leader" != "pg$N" ] && [ "$sync" != "pg$N" ]; then
      T[leader_sync]=$(( $(now_ms) - t0 )); NEW_LEADER=$leader; NEW_SYNC=$sync
    fi
  fi
  if [ -z "${T[api_db]:-}" ]; then
    for api in "${SURV_API[@]}"; do
      if api_db_ok "$api"; then T[api_db]=$(( $(now_ms) - t0 )); break; fi
    done
  fi
  if [ -z "${T[rabbit]:-}" ] && rabbit_ok 2 "${SURV_RABBIT[@]}"; then T[rabbit]=$(( $(now_ms) - t0 )); fi
  if [ -z "${T[lease]:-}" ] && lease_acquired; then T[lease]=$(( $(now_ms) - t0 )); fi
  if [ -z "${T[garage]:-}" ] && garage_ok 2 "${SURV_GARAGE[@]}"; then T[garage]=$(( $(now_ms) - t0 )); fi
  done_all=1
  for k in $want; do [ -n "${T[$k]:-}" ] || done_all=0; done
  [ "$done_all" -eq 1 ] && break
  [ "$(now_ms)" -ge "$deadline" ] && break
  sleep 1
done

log "measured with VM $VMID off (ms after the stop command started):"
for k in $want; do log "  $k: ${T[$k]:--} ms"; done
log "  failed gateway samples before the surviving gateway answered: $g_fail"
log "  PostgreSQL after: leader ${NEW_LEADER:-?}, sync standby ${NEW_SYNC:-?} (before: $OLD_LEADER / $OLD_SYNC)"
check "a surviving gateway answers HTTP 200" [ -n "${T[gateway]:-}" ]
check "PostgreSQL has a leader and a synchronous standby on the survivors" [ -n "${T[leader_sync]:-}" ]
check "an API replica reaches the writable primary" [ -n "${T[api_db]:-}" ]
check "RabbitMQ keeps 2 running members without a partition" [ -n "${T[rabbit]:-}" ]
check "Garage keeps 2 healthy nodes" [ -n "${T[garage]:-}" ]
case " $WANT " in *" lease "*) check "the other scheduler replica acquired the lease" [ -n "${T[lease]:-}" ] ;; esac
if [ -n "${T[leader_sync]:-}" ]; then
  [ "${T[leader_sync]}" -le $(( TARGET_DB_S * 1000 + 5000 )) ] &&
    ok_check "PostgreSQL recovered within $(( TARGET_DB_S + 5 )) s (target ${TARGET_DB_S} s plus the stop command)" ||
    fail_check "PostgreSQL took ${T[leader_sync]} ms"
fi
log "surviving schedulers:"
for s in scheduler1 scheduler2; do
  [ "$s" = "scheduler$N" ] && continue
  log "  $s: $(docker logs --tail 2 "$s" 2>&1 | tr '\n' '|' | cut -c1-230)"
done

# Power the VM back on and time how long each cluster needs to converge back to 3/3.
log "starting the VM again: qm start $VMID"
t1="$(now_ms)"
qm start "$VMID" >/dev/null
VM_STOPPED=0

declare -A R=()
deadline=$(( t1 + 300000 ))
want="node patroni rabbit garage gateways"
while :; do
  if [ -z "${R[node]:-}" ] && node_ok "$TARGET_NODE" 2>/dev/null; then R[node]=$(( $(now_ms) - t1 )); fi
  if [ -z "${R[patroni]:-}" ] && patroni_ok 3 2>/dev/null; then R[patroni]=$(( $(now_ms) - t1 )); fi
  if [ -z "${R[rabbit]:-}" ] && rabbit_ok 3 2>/dev/null; then R[rabbit]=$(( $(now_ms) - t1 )); fi
  if [ -z "${R[garage]:-}" ] && garage_ok 3 2>/dev/null; then R[garage]=$(( $(now_ms) - t1 )); fi
  if [ -z "${R[gateways]:-}" ] && api_health "$GATEWAY1" && api_health "$GATEWAY2"; then R[gateways]=$(( $(now_ms) - t1 )); fi
  done_all=1
  for k in $want; do [ -n "${R[$k]:-}" ] || done_all=0; done
  [ "$done_all" -eq 1 ] && break
  [ "$(now_ms)" -ge "$deadline" ] && break
  sleep 2
done
log "measured after qm start (ms):"
for k in $want; do log "  $k: ${R[$k]:--} ms"; done
for k in $want; do check "$k is back" [ -n "${R[$k]:-}" ]; done

log "state after:"
patroni_print
print_cluster_state
finish
