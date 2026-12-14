#!/usr/bin/env bash
# Helpers shared by the three live demo scripts (falhas.sh, ia.sh, seguranca.sh).
# It is meant to be sourced, never run on its own.
#
# What lives here: colours, section titles, SSH to the three nodes, a psql helper that works
# when a node is down, and the small status readers (Patroni, RabbitMQ, Garage, gateways,
# scheduler lease). The failure-injection primitives are NOT here: falhas.sh reuses
# infra/chaos/lib.sh for those (crash_stop, crash_start, SSH tunnels), so there is only one copy.

DEMO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$DEMO_DIR/../.." && pwd)"

# The two gateways as seen from outside (Tailscale). falhas.sh overrides them with the SSH
# tunnels of lib.sh because the load generator talks plain HTTP to them.
# The tailnet name stays out of the repository: local.env (ignored by git) sets TAILNET.
[ -f "$DEMO_DIR/local.env" ] && . "$DEMO_DIR/local.env"
GW1_URL="${GW1_URL:-https://fieldnote-gw1.${TAILNET:?set TAILNET in tools/demo/local.env}}"
GW2_URL="${GW2_URL:-https://fieldnote-gw2.${TAILNET:?set TAILNET in tools/demo/local.env}}"

# The three VMs, one logical node each (aliases in ~/.ssh/config).
NODE_HOSTS_DEMO=(fieldnote-n1 fieldnote-n2 fieldnote-n3)

# ---------------------------------------------------------------- colours

# Colours only when the output is a terminal (the transcript file gets plain text).
if [ -t 1 ] || [ "${FORCE_COLOR:-0}" = 1 ]; then
  C_T=$'\e[1;36m'   # section title
  C_OK=$'\e[1;32m'  # good / PASS
  C_ERR=$'\e[1;31m' # bad / FAIL
  C_WARN=$'\e[1;33m'
  C_DIM=$'\e[2m'
  C_B=$'\e[1m'
  C_0=$'\e[0m'
else
  C_T=""; C_OK=""; C_ERR=""; C_WARN=""; C_DIM=""; C_B=""; C_0=""
fi

# A section bar, at most 100 columns wide so it fits a projector.
titulo() {
  local text=" $* "
  local fill=$((98 - ${#text}))
  [ "$fill" -lt 4 ] && fill=4
  printf '\n%s==%s%s%s\n' "$C_T" "$text" "$(printf '=%.0s' $(seq 1 "$fill"))" "$C_0"
}

# A line of normal narration and a line of "what is about to run" (so the jury sees the command).
nota() { printf '%s\n' "$*"; }
cmd_mostra() { printf '%s$ %s%s\n' "$C_WARN" "$(printf '%s' "$*" | cut -c1-96)" "$C_0"; }
ok_msg() { printf '%s%s%s\n' "$C_OK" "$*" "$C_0"; }
erro_msg() { printf '%s%s%s\n' "$C_ERR" "$*" "$C_0"; }

# Colour an HTTP code: green for 200, red for anything else.
cor_http() {
  if [ "$1" = "200" ]; then printf '%s%s%s' "$C_OK" "$1" "$C_0"; else printf '%s%s%s' "$C_ERR" "$1" "$C_0"; fi
}

# Epoch milliseconds (Git Bash has GNU date).
agora_ms() { date +%s%3N; }

# ---------------------------------------------------------------- SSH to the nodes

# ssh_no <n> <command...>: one command on node n. -n keeps ssh from eating our stdin and the short
# timeout makes a dead VM fail fast instead of hanging the whole demo.
ssh_no() {
  local n=$1
  shift
  ssh -n -o BatchMode=yes -o ConnectTimeout=5 "${NODE_HOSTS_DEMO[$((n - 1))]}" "$@" 2>/dev/null | tr -d '\r'
  return "${PIPESTATUS[0]}"
}

# Same, but the command reads our stdin (used to pipe SQL or a python script in).
ssh_no_stdin() {
  local n=$1
  shift
  ssh -o BatchMode=yes -o ConnectTimeout=5 "${NODE_HOSTS_DEMO[$((n - 1))]}" "$@" 2>/dev/null | tr -d '\r'
  return "${PIPESTATUS[0]}"
}

# psql_no <n> <ro|rw> [psql flags...]  (SQL on stdin)
# Runs psql inside container pg<n> as the table owner role, over the container's own network.
# "ro" forces a read-only transaction, so a typo in a demo query cannot change anything.
# The password comes from the container environment, so it never appears in this script.
psql_no() {
  local n=$1 mode=$2 opts="" arg
  shift 2
  for arg in "$@"; do opts+=" $(printf '%q' "$arg")"; done
  local guard=""
  [ "$mode" = ro ] && guard='PGOPTIONS="-c default_transaction_read_only=on"'
  # PSQL_ERRS=1 also returns psql's error messages (used to show that the database refused something).
  local redir=""
  [ "${PSQL_ERRS:-0}" = 1 ] && redir=" 2>&1"
  ssh_no_stdin "$n" "docker exec -i pg$n sh -c 'PGPASSWORD=\"\$FIELDNOTE_DB_PASSWORD\" $guard psql -h pg$n -U \"\$FIELDNOTE_DB_USER\" -d \"\$FIELDNOTE_DB_NAME\" -X -q -P pager=off$opts'$redir"
}

# sql_ro <sql> [psql flags...]: read-only SQL on the first node whose PostgreSQL answers.
# A read-only query is fine on a replica, so this still works while the primary is being elected.
sql_ro() {
  local sql=$1 n out
  shift
  for n in 1 2 3; do
    if out="$(printf '%s\n' "$sql" | psql_no "$n" ro "$@")" && [ -n "$out" ]; then
      printf '%s\n' "$out"
      return 0
    fi
  done
  return 1
}

# sql_rw <sql>: write SQL on the current Patroni leader (used only by the explicit live triggers).
sql_rw() {
  local sql=$1 leader n
  leader="$(patroni_lider_nome)" || return 1
  n="${leader#pg}"
  printf '%s\n' "$sql" | psql_no "$n" rw "${@:2}"
}

# ---------------------------------------------------------------- state readers

# patroni_tabela: Patroni's own table from the first node that answers.
patroni_tabela() {
  local n out
  for n in 1 2 3; do
    out="$(ssh_no "$n" "docker exec pg$n patronictl list")" && [ -n "$out" ] && { printf '%s\n' "$out"; return 0; }
  done
  return 1
}

# patroni_resumo: "leader sync members" on one line, parsed from the table above.
patroni_resumo() {
  patroni_tabela | awk -F'|' '
    $2 ~ /pg[0-9]/ {
      gsub(/ /, "", $2); r = $4; gsub(/^ +| +$/, "", r)
      n++
      if (r == "Leader" || r == "Standby Leader") l = $2
      if (r == "Sync Standby") s = $2
    }
    END { printf "%s %s %d\n", (l == "" ? "-" : l), (s == "" ? "-" : s), n }'
}

patroni_lider_nome() {
  local l
  l="$(patroni_resumo | awk '{print $1}')"
  [ -n "$l" ] && [ "$l" != "-" ] && printf '%s\n' "$l"
}

# rabbit_nos: how many broker nodes RabbitMQ reports as running (section "Running Nodes").
rabbit_nos() {
  local n out
  for n in 1 2 3; do
    out="$(ssh_no "$n" "docker exec rabbitmq$n rabbitmqctl cluster_status")" && [ -n "$out" ] || continue
    printf '%s\n' "$out" | awk '/^Running Nodes/ {s=1; next} s && /^rabbit@/ {c++} s && /^Versions/ {exit} END {print c+0}'
    return 0
  done
  return 1
}

# rabbit_lista: the names of the running broker nodes, for the "before" and "after" blocks.
rabbit_lista() {
  local n out
  for n in 1 2 3; do
    out="$(ssh_no "$n" "docker exec rabbitmq$n rabbitmqctl cluster_status")" && [ -n "$out" ] || continue
    printf '%s\n' "$out" | awk '/^Running Nodes/ {s=1; next} s && /^rabbit@/ {print "  " $0} s && /^Versions/ {exit}'
    return 0
  done
  return 1
}

# garage_tabela: Garage's healthy nodes table (header line included).
garage_tabela() {
  local n out
  for n in 1 2 3; do
    out="$(ssh_no "$n" "docker exec garage$n garage status")" && [ -n "$out" ] || continue
    printf '%s\n' "$out" | awk '/HEALTHY NODES/ {s=1; print; next} /^====/ {if (s) exit} s'
    return 0
  done
  return 1
}

garage_nos() {
  garage_tabela | awk '$1 ~ /^[0-9a-f]{16}$/ {c++} END {print c+0}'
}

# http_codigo <url>: HTTP status of a gateway health endpoint, 000 when it does not answer.
http_codigo() {
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --connect-timeout 2 -m "${2:-3}" "${1%/}/api/v1/health" 2>/dev/null)"
  printf '%s' "${code:-000}"
}

# lease_estado: "holder|true/false", the row of the scheduler leader lease (live = not expired).
lease_estado() {
  sql_ro "SELECT holder || '|' || (expires_at > now()) FROM leader_lease WHERE name = 'scheduler';" -At
}

# lease_replica: just the replica name (scheduler1 or scheduler2) that holds a live lease.
lease_replica() {
  local s
  s="$(lease_estado)" || return 1
  [ "${s##*|}" = "true" ] || return 1
  s="${s%%|*}"
  printf '%s\n' "${s%%:*}"
}

# Anything the jury should be able to cut from the screen to read later goes through here.
linha() { printf '%s\n' "----------------------------------------------------------------------------------------------------" | cut -c1-"${1:-98}"; }
