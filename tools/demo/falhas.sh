#!/usr/bin/env bash
# Live fault demo for the final defence (distributed systems, 5 minutes).
#
# One scenario per run. Every run does the same seven steps, so the jury always sees the
# same story:
#   1. state before   Patroni, RabbitMQ, Garage, both gateways, scheduler leader, entry count
#   2. load           the load generator (tools/loadgen) sends entries through the gateways
#   3. fault          the exact command is printed, then executed
#   4. during         one line per second (gateways, database roles, member counts, entries)
#                     plus the filtered container logs of the components that react
#   5. recovery       when the system serves again by itself we start the stopped part again,
#                     the same way the chaos scripts do
#   6. results table  times against the fault-model target, and the entries counted in the DB
#   7. evidence       transcript and logs saved in tools/demo/out/<timestamp>-<scenario>/
#
# Usage: bash tools/demo/falhas.sh [no1|lider|replica|rede|gateway|agendador|storage] [-y]
#   no1        stop every container of node 1 (the guide's main fault, slide 7). Default.
#   lider      kill the Patroni leader (PostgreSQL primary)
#   replica    kill the synchronous replica
#   rede       cut one node off the cluster network (network partition)
#   gateway    stop gateway 1 (Traefik of node 1)
#   agendador  kill the scheduler replica that holds the lease
#   storage    kill one Garage (object storage) node while photos are being sent
#   -y         no pauses (the default asks for Enter before the fault is injected)
#
# Safety: only containers are touched (never the VMs, never qm), only one thing at a time,
# the script refuses to start on an unhealthy cluster, and the EXIT/INT trap puts back
# whatever was stopped, even on Ctrl-C.

DEMO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ---------------------------------------------------------------- arguments

CENARIO=""
AUTO=0
for arg in "$@"; do
  case "$arg" in
    -y|--auto) AUTO=1 ;;
    -h|--ajuda) sed -n '2,29p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    no1|lider|replica|rede|gateway|agendador|storage) CENARIO="$arg" ;;
    *) echo "cenario desconhecido: $arg (usa -h para ver a lista)" >&2; exit 2 ;;
  esac
done

# Everything here runs against the cluster with one VM per node; lib.sh then opens the SSH
# tunnels to both gateways (18090 and 18092) and turns docker into docker-over-ssh.
export FIELDNOTE_TARGET=nodes

# comum.sh is sourced first on purpose: it decides about colours while stdout is still the
# terminal, before we send stdout through tee below.
. "$DEMO_DIR/comum.sh"

if [ -z "$CENARIO" ]; then
  if [ "$AUTO" -eq 0 ] && [ -t 0 ]; then
    titulo "Falhas ao vivo: escolhe o cenario"
    nota "  1) no1        parar o no 1 inteiro (cenario principal)"
    nota "  2) lider      matar a lider da base de dados"
    nota "  3) replica    matar a replica sincrona"
    nota "  4) rede       isolar um no da rede do cluster"
    nota "  5) gateway    parar o gateway 1"
    nota "  6) agendador  matar o planeador ativo"
    nota "  7) storage    matar um no do armazenamento de objetos"
    read -rp "Numero (Enter = 1): " escolha
    case "${escolha:-1}" in
      1) CENARIO=no1 ;; 2) CENARIO=lider ;; 3) CENARIO=replica ;; 4) CENARIO=rede ;;
      5) CENARIO=gateway ;; 6) CENARIO=agendador ;; 7) CENARIO=storage ;;
      *) echo "opcao invalida" >&2; exit 2 ;;
    esac
  else
    CENARIO=no1
  fi
fi

# ---------------------------------------------------------------- evidence folder

STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$DEMO_DIR/out/$STAMP-$CENARIO"
S="$OUT/estado"          # tiny files written by the background samplers
mkdir -p "$OUT/logs" "$S"

# From here on everything printed also goes to transcricao.txt, without the colour codes.
exec > >(tee >(sed -u 's/\x1b\[[0-9;]*m//g' > "$OUT/transcricao.txt")) 2>&1

. "$REPO_ROOT/infra/chaos/lib.sh"

# lib.sh knows the tunnels; the demo uses them for the health probes and for the load.
GW1_URL="$GATEWAY1"
GW2_URL="$GATEWAY2"

# ---------------------------------------------------------------- settings of the load

LOAD_PARTICIPANTS="${DEMO_PARTICIPANTS:-8}"   # simulated phones
LOAD_RATE="${DEMO_RATE:-12}"                  # entries per minute and phone (8 x 12 = 1.6 per s)
LOAD_RETRIES=40                               # a phone queues and retries, like the app does
ADMIN_EMAIL="${DEMO_LOADGEN_ADMIN_EMAIL:-loadgen-demo@fieldnote.test}"
ADMIN_PASSWORD="${FIELDNOTE_LOADGEN_ADMIN_PASSWORD:-LoadgenCluster!2026}"
BASE_TICKS=6          # seconds of normal ticks before the fault, to show the baseline
# (seconds to keep watching after the system serves again, before restarting: C_HOLD, per scenario)
STABLE_TICKS=6        # seconds of ticks after the full recovery
MAX_SECONDS=240       # give up (and mark FAIL) if the fault is not over by then

# ---------------------------------------------------------------- global state

LOADGEN_PID=""
declare -a BG_PIDS=()
INJECTED=0            # 1 once the fault command ran
RESTORED=0            # 1 once the restore command ran
INJ_PID=""            # pid of the injection command (it can take a while, e.g. stop-node)
RES_PID=""
T0_MS=0               # moment of the injection
T_DOWN="" T_FAIL="" T_FULL="" T_RESTORE=""
STUDY_ID=""
SAUDAVEL=0
OLD_LEADER="" OLD_SYNC="" OLD_LEASE="" OLD_ENTRIES=0

# ---------------------------------------------------------------- small helpers

# Kill a process and everything below it (ssh pipelines leave children behind otherwise).
matar_arvore() {
  local p=$1 c
  for c in $(ps | awk -v p="$p" '$2 == p {print $1}'); do matar_arvore "$c"; done
  kill "$p" 2>/dev/null || true
}

# Stop every background sampler / log follower.
parar_fundo() {
  local p
  touch "$S/stop"
  for p in "${BG_PIDS[@]:-}"; do
    if [ -n "$p" ]; then matar_arvore "$p" 2>/dev/null; wait "$p" 2>/dev/null; fi
  done
  BG_PIDS=()
}

# secs <ms>: "12.3" from milliseconds.
secs() { awk -v ms="$1" 'BEGIN { printf "%.1f", ms / 1000 }'; }

# True when the file holds a number greater than zero.
tem_valor() { [ -n "${1:-}" ] && [ "$1" != "-" ]; }

# Write a state file atomically, so the ticker never reads half a line.
escreve() { printf '%s\n' "$2" > "$S/$1.tmp" && mv -f "$S/$1.tmp" "$S/$1"; }

# Nodes the samplers must not ask (the isolated one in the partition scenario).
nos_a_evitar() { cat "$S/skip" 2>/dev/null || true; }

# ---------------------------------------------------------------- state before and after

# Print the full cluster state and set SAUDAVEL=1 when everything is as it should be.
estado_cluster() {
  local tabela rabbit garage g1 g2 lease entradas p_n p_l p_s
  titulo "$1"
  tabela="$(patroni_tabela)" || tabela=""
  nota "${C_B}PostgreSQL (Patroni)${C_0}  lider, replica sincrona, atraso (Lag) em bytes"
  printf '%s\n' "$tabela" | sed 's/^/  /'
  read -r p_l p_s p_n < <(printf '%s\n' "$tabela" | awk -F'|' '
    $2 ~ /pg[0-9]/ { gsub(/ /, "", $2); r = $4; gsub(/^ +| +$/, "", r); n++
      if (r == "Leader") l = $2; if (r == "Sync Standby") s = $2 }
    END { printf "%s %s %d\n", (l == "" ? "-" : l), (s == "" ? "-" : s), n }')
  nota "${C_B}RabbitMQ${C_0}  nos a correr"
  rabbit="$(rabbit_lista)" || rabbit=""
  printf '%s\n' "$rabbit"
  nota "${C_B}Garage (armazenamento de objetos)${C_0}"
  garage="$(garage_tabela)" || garage=""
  printf '%s\n' "$garage" | cut -c1-96 | sed 's/^/  /'
  g1="$(http_codigo "$GW1_URL")"
  g2="$(http_codigo "$GW2_URL")"
  nota "${C_B}Gateways${C_0}  gateway 1: $(cor_http "$g1")   gateway 2: $(cor_http "$g2")"
  lease="$(lease_estado)" || lease="?"
  nota "${C_B}Planeador${C_0}  reserva (leader_lease): ${lease}"
  entradas="$(sql_ro "SELECT count(*) FROM entry;" -At)" || entradas="?"
  nota "${C_B}Base de dados${C_0}  entradas guardadas (tabela entry): ${entradas}"

  local rn gn
  rn="$(printf '%s\n' "$rabbit" | grep -c 'rabbit@')"
  gn="$(printf '%s\n' "$garage" | awk '$1 ~ /^[0-9a-f]{16}$/ {c++} END {print c+0}')"
  SAUDAVEL=0
  if [ "$p_n" = 3 ] && tem_valor "$p_l" && tem_valor "$p_s" && [ "$rn" = 3 ] && [ "$gn" = 3 ] \
     && [ "$g1" = 200 ] && [ "$g2" = 200 ] && [ "${lease##*|}" = true ]; then
    SAUDAVEL=1
    ok_msg "  => cluster saudavel: 3/3 Patroni, 3/3 RabbitMQ, 3/3 Garage, gateways 200, reserva viva"
  else
    erro_msg "  => cluster NAO esta completo (Patroni $p_n/3, RabbitMQ $rn/3, Garage $gn/3, gw $g1/$g2)"
  fi
  OLD_LEADER="$p_l"; OLD_SYNC="$p_s"
  OLD_LEASE="${lease%%:*}"
  OLD_ENTRIES="$entradas"
}

# ---------------------------------------------------------------- the load generator

# Make sure the admin account of the load generator exists and read its TOTP secret once it
# is enrolled. The first run enrols it (takes up to 30 s, the loadgen waits for the next TOTP
# step); later runs reuse the secret, so the setup is fast.
TOTP_SECRET_PY='import sys
from sqlalchemy import select
from app.db import SessionLocal
from app.models import UserAccount
s = SessionLocal()
a = s.scalar(select(UserAccount).where(UserAccount.email == sys.argv[1]))
if a is not None and a.totp_secret and a.totp_confirmed_at:
    print(a.totp_secret)'

preparar_admin_carga() {
  printf '%s\n' "$ADMIN_PASSWORD" |
    docker exec -i api1 python -m app.cli create-admin --email "$ADMIN_EMAIL" --password-stdin \
    >/dev/null 2>&1 || true
  LOADGEN_TOTP="$(printf '%s' "$TOTP_SECRET_PY" | docker exec -i api1 python - "$ADMIN_EMAIL" 2>/dev/null | tr -d '\r\n')"
}

# Start tools/loadgen in the background. It creates its own researcher and study called
# "Load test <run id>", so the demo studies are never touched.
iniciar_carga() {
  local media=$1 minutos=$2
  local ids_win
  ids_win="$(cygpath -m "$OUT/entradas-loadgen.json" 2>/dev/null || echo "$OUT/entradas-loadgen.json")"
  local args=(
    --base "$GATEWAY1" --second-base "$GATEWAY2"
    --admin-email "$ADMIN_EMAIL" --admin-password "$ADMIN_PASSWORD"
    --participants "$LOAD_PARTICIPANTS" --minutes "$minutos" --rate "$LOAD_RATE"
    --media-ratio "$media" --seed "$RANDOM" --media-timeout 300 --retries "$LOAD_RETRIES"
    --mailpit-url "${FIELDNOTE_LOADGEN_MAILPIT_URL:-http://127.0.0.1:18026}"
    --ids-file "$ids_win"
  )
  [ -n "$LOADGEN_TOTP" ] && export FIELDNOTE_LOADGEN_ADMIN_TOTP_SECRET="$LOADGEN_TOTP"
  cmd_mostra "uv run loadgen --base $GATEWAY1 --second-base $GATEWAY2 --participants $LOAD_PARTICIPANTS \\"
  cmd_mostra "        --minutes $minutos --rate $LOAD_RATE --media-ratio $media --retries $LOAD_RETRIES --ids-file ..."
  (
    cd "$REPO_ROOT/tools/loadgen" || exit 1
    exec uv run loadgen "${args[@]}"
  ) > "$OUT/logs/loadgen.log" 2>&1 < /dev/null &
  LOADGEN_PID=$!
}

carga_a_enviar() { grep -q 'phones joined' "$OUT/logs/loadgen.log" 2>/dev/null; }

# Pull a metric out of the summary block that loadgen prints at the end.
resumo_carga() { sed -n "s/^$1: //p" "$OUT/logs/loadgen.log" | tail -n 1; }

# ---------------------------------------------------------------- samplers (background)

# Each sampler writes one small file; the ticker only reads files, so a slow SSH call can
# never delay the one-line-per-second output.

amostra_patroni() {
  local n out skip res
  while [ ! -f "$S/stop" ]; do
    skip="$(nos_a_evitar)"
    for n in 1 2 3; do
      [ "$n" = "$skip" ] && continue
      out="$(timeout 8 ssh -n -o BatchMode=yes -o ConnectTimeout=3 "${NODE_SSH[$((n - 1))]}" "docker exec pg$n patronictl list" 2>/dev/null | tr -d '\r')" || continue
      [ -n "$out" ] || continue
      res="$(printf '%s\n' "$out" | awk -F'|' '
        $2 ~ /pg[0-9]/ { gsub(/ /, "", $2); r = $4; gsub(/^ +| +$/, "", r); n++
          if (r == "Leader") l = $2; if (r == "Sync Standby") s = $2 }
        END { printf "%s %s %d\n", (l == "" ? "-" : l), (s == "" ? "-" : s), n }')"
      escreve pg "$res $(date +%s)"
      break
    done
    sleep 0.3
  done
}

amostra_rabbit() {
  local n out skip
  while [ ! -f "$S/stop" ]; do
    skip="$(nos_a_evitar)"
    for n in 1 2 3; do
      [ "$n" = "$skip" ] && continue
      out="$(timeout 8 ssh -n -o BatchMode=yes -o ConnectTimeout=3 "${NODE_SSH[$((n - 1))]}" "docker exec rabbitmq$n rabbitmqctl cluster_status" 2>/dev/null | tr -d '\r')" || continue
      [ -n "$out" ] || continue
      escreve rmq "$(printf '%s\n' "$out" | awk '/^Running Nodes/ {s=1; next} s && /^rabbit@/ {c++} s && /^Versions/ {exit} END {print c+0}') $(date +%s)"
      break
    done
    sleep 0.5
  done
}

amostra_garage() {
  local n out skip
  while [ ! -f "$S/stop" ]; do
    skip="$(nos_a_evitar)"
    for n in 1 2 3; do
      [ "$n" = "$skip" ] && continue
      out="$(timeout 8 ssh -n -o BatchMode=yes -o ConnectTimeout=3 "${NODE_SSH[$((n - 1))]}" "docker exec garage$n garage status" 2>/dev/null | tr -d '\r')" || continue
      [ -n "$out" ] || continue
      escreve gar "$(printf '%s\n' "$out" | awk '/HEALTHY NODES/ {s=1; next} /^====/ {s=0} s && $1 ~ /^[0-9a-f]{16}$/ {c++} END {print c+0}') $(date +%s)"
      break
    done
    sleep 0.5
  done
}

# Lease holder and number of entries of the load study, from one read-only query. A replica
# answers it too, so the numbers keep coming while the primary is being elected.
amostra_bd() {
  local n out skip q study
  while [ ! -f "$S/stop" ]; do
    skip="$(nos_a_evitar)"
    study="$(sed -n 's/.*study \([0-9a-f-]\{36\}\) is running.*/\1/p' "$OUT/logs/loadgen.log" 2>/dev/null | head -1)"
    if [ -n "$study" ]; then
      q="SELECT coalesce((SELECT holder || ',' || (expires_at > now()) FROM leader_lease WHERE name='scheduler'), '-,false'), (SELECT count(*) FROM entry e JOIN participant p ON p.id = e.participant_id WHERE p.study_id = '$study');"
    else
      q="SELECT coalesce((SELECT holder || ',' || (expires_at > now()) FROM leader_lease WHERE name='scheduler'), '-,false'), 0;"
    fi
    for n in 1 2 3; do
      [ "$n" = "$skip" ] && continue
      out="$(printf '%s\n' "$q" | timeout 8 ssh -o BatchMode=yes -o ConnectTimeout=3 "${NODE_SSH[$((n - 1))]}" "docker exec -i pg$n sh -c 'PGPASSWORD=\"\$FIELDNOTE_DB_PASSWORD\" PGOPTIONS=\"-c default_transaction_read_only=on\" psql -h pg$n -U \"\$FIELDNOTE_DB_USER\" -d \"\$FIELDNOTE_DB_NAME\" -X -q -At -F \"|\"'" 2>/dev/null | tr -d '\r')" || continue
      [ -n "$out" ] || continue
      escreve bd "$out|$(date +%s)"
      break
    done
    sleep 0.3
  done
}

# Container logs, already filtered. Written to files; the ticker prints the new lines.
# seguir_log <name> <node> <container> <grep -E filter> [exclude filter]
seguir_log() {
  local nome=$1 n=$2 cont=$3 filtro=$4 exclui="${5:-^$}" desde="--tail 0"
  while [ ! -f "$S/stop" ]; do
    timeout 600 ssh -n -o BatchMode=yes -o ConnectTimeout=3 "${NODE_SSH[$((n - 1))]}" \
      "docker logs -f $desde $cont 2>&1" 2>/dev/null |
      sed -u -e 's/\r$//' -e 's/\x1b\[[0-9;]*m//g' |
      grep --line-buffered -E "$filtro" | grep --line-buffered -vE "$exclui" >> "$OUT/logs/$nome.log"
    desde="--since 3s"       # after a container restart, read from a few seconds back
    sleep 1
  done
}

# Docker's own events for one container: this is the proof that it really died and came back.
seguir_eventos() {
  local nome=$1 n=$2 cont=$3
  while [ ! -f "$S/stop" ]; do
    timeout 600 ssh -n -o BatchMode=yes -o ConnectTimeout=3 "${NODE_SSH[$((n - 1))]}" \
      "docker events --filter container=$cont --filter type=container --format '{{.Action}} {{.Actor.Attributes.name}}'" 2>/dev/null |
      sed -u 's/\r$//' | grep --line-buffered -E '^(kill|die|stop|start|restart|oom) ' |
      while IFS= read -r l; do printf '%s docker: %s\n' "$(date +%T)" "$l"; done >> "$OUT/logs/$nome.log"
    sleep 1
  done
}

# ---------------------------------------------------------------- the one-second ticker

declare -A LOG_LIDO=()    # how many lines of each log file were already shown
ENT_HIST=()

# Show at most 3 new lines of every followed log, indented and dimmed, below the tick line.
mostrar_logs() {
  local f nome total ja novos
  for f in "$OUT"/logs/*.log; do
    nome="$(basename "$f" .log)"
    [ "$nome" = loadgen ] && continue
    [ "$nome" = injecao ] && continue
    [ "$nome" = reposicao ] && continue
    total="$(wc -l < "$f" 2>/dev/null || echo 0)"
    ja="${LOG_LIDO[$nome]:-0}"
    if [ "$total" -gt "$ja" ]; then
      tail -n +$((ja + 1)) "$f" | head -n 2 | cut -c1-76 | while IFS= read -r l; do
        printf '%s      log %-9s %s%s\n' "$C_DIM" "$nome" "$l" "$C_0"
      done
      LOG_LIDO[$nome]=$total
    fi
  done
  # The output of the injection and of the restore command, line by line.
  for nome in injecao reposicao; do
    f="$OUT/logs/$nome.log"
    [ -f "$f" ] || continue
    total="$(wc -l < "$f" 2>/dev/null || echo 0)"
    ja="${LOG_LIDO[$nome]:-0}"
    if [ "$total" -gt "$ja" ]; then
      tail -n +$((ja + 1)) "$f" | head -n 4 | cut -c1-76 | while IFS= read -r l; do
        printf '%s      cmd %-9s %s%s\n' "$C_WARN" "$nome" "$l" "$C_0"
      done
      LOG_LIDO[$nome]=$total
    fi
  done
}

# Current values, refreshed each tick from the sampler files (and a direct probe of the gateways).
G1="000" G2="000" PG_L="-" PG_S="-" PG_N=0 RMQ=0 GAR=0 LEASE="-" LEASE_VIVA=false ENT=0 IDADE=0

ler_estado() {
  local f1 f2 p1 p2 now ts
  curl -s -o /dev/null -w '%{http_code}' --connect-timeout 1 -m 2 "$GW1_URL/api/v1/health" > "$S/g1c" 2>/dev/null & p1=$!
  curl -s -o /dev/null -w '%{http_code}' --connect-timeout 1 -m 2 "$GW2_URL/api/v1/health" > "$S/g2c" 2>/dev/null & p2=$!
  wait "$p1" "$p2" 2>/dev/null
  G1="$(cat "$S/g1c" 2>/dev/null)"; G1="${G1:-000}"
  G2="$(cat "$S/g2c" 2>/dev/null)"; G2="${G2:-000}"
  now="$(date +%s)"
  if [ -f "$S/pg" ]; then read -r PG_L PG_S PG_N ts < "$S/pg"; fi
  if [ -f "$S/rmq" ]; then read -r RMQ ts < "$S/rmq"; fi
  if [ -f "$S/gar" ]; then read -r GAR ts < "$S/gar"; fi
  if [ -f "$S/bd" ]; then
    local linha holder
    IFS='|' read -r linha ENT ts < "$S/bd"
    holder="${linha%%,*}"; LEASE="${holder%%:*}"
    LEASE_VIVA="${linha##*,}"
    IDADE=$((now - ${ts:-now}))
  fi
}

# One line, at most 96 columns:
#  T+12s  gw1 200 gw2 200 | pg L:pg2 S:pg1 3/3 | rmq 3/3 | gar 3/3 | sch 1 | ent 214 +3
imprimir_tick() {
  local rotulo=$1 pl ps lease d
  pl="${PG_L/pg/}"; ps="${PG_S/pg/}"
  [ "$PG_L" = "-" ] && pl="${C_ERR}sem${C_0}"
  [ "$PG_S" = "-" ] && ps="${C_WARN}-${C_0}"
  lease="${LEASE#scheduler}"
  [ "$LEASE_VIVA" = true ] || lease="${C_ERR}${lease:-?}!${C_0}"
  # Entries: the phones send in bursts, so the "+N" is the growth over the last 5 seconds.
  ENT_HIST+=("$ENT")
  [ "${#ENT_HIST[@]}" -gt 6 ] && ENT_HIST=("${ENT_HIST[@]:1}")
  d=$((ENT - ENT_HIST[0]))
  local entcor="$C_0"
  [ "$d" -le 0 ] && [ "$FASE" != base ] && [ "$FASE" != final ] && entcor="$C_WARN"
  printf '%s%-7s%s gw1 %s gw2 %s | pg L:%s S:%s %s/3 | rmq %s/3 | gar %s/3 | sch %s | ent %s%s +%s/5s%s\n' \
    "$C_B" "$rotulo" "$C_0" "$(cor_http "$G1")" "$(cor_http "$G2")" "$pl" "$ps" "$PG_N" "$RMQ" "$GAR" "$lease" \
    "$entcor" "$ENT" "$d" "$C_0"
}

# Events: the first moment a condition becomes true after the fault, printed as it happens.
declare -a EV_TXT=() EV_FN=() EV_T=()
evento() { EV_TXT+=("$1"); EV_FN+=("$2"); EV_T+=(""); }

verificar_eventos() {
  local i t
  for i in "${!EV_FN[@]}"; do
    [ -n "${EV_T[$i]}" ] && continue
    if "${EV_FN[$i]}"; then
      t=$(( $(now_ms) - T0_MS ))
      EV_T[$i]="$t"
      printf '%s  >>> T+%ss  %s%s\n' "$C_OK" "$(secs "$t")" "${EV_TXT[$i]}" "$C_0"
    fi
  done
}

# ---------------------------------------------------------------- scenarios

# Each scenario fills the fields below and defines five functions:
#   c_falha_ok    the service is back through the redundancy (failover done)
#   c_completo_ok everything is complete again after the restart
#   c_baixo       the fault is visible (the component is really down)
# and the strings with the exact commands to inject and to restore.
C_HOLD=4 C_TITULO="" C_DIZER="" C_MEDIA=0 C_MIN=2 C_ALVO_FALHA=0 C_ALVO_FULL=0 C_BASE_ALVO=""
INJ_SHOW="" INJ_RUN="" REP_SHOW="" REP_RUN="" INJ_NODE=0
SKIP_NODE=""

# Targets: 45 s for the database, 20 s for the scheduler and 5 s for the gateways come from
# Fieldnote/04_Documentacao_Tecnica/fault-model.md. The others are the limits of the chaos
# scripts (infra/chaos/lib.sh) or of this demo, and are labelled as such in the table.

definir_cenario() {
  case "$CENARIO" in
    no1)
      C_TITULO="Parar o no 1 inteiro (todos os contentores da VM fieldnote-n1)"
      C_DIZER="Vou parar todos os contentores do no 1: base de dados, gateway 1, RabbitMQ, Garage e planeador desse no."
      C_MEDIA=0; C_MIN=2.2
      C_ALVO_FALHA=45; C_ALVO_FULL=90
      C_BASE_ALVO="alvo da BD 45 s (modelo de falhas); recuperacao 90 s (alvo da demo)"
      INJ_NODE=1
      INJ_SHOW="bash infra/deploy/cluster.sh stop-node 1     # docker compose -f compose.node1.yaml stop -t 20"
      INJ_RUN='bash "$REPO_ROOT/infra/deploy/cluster.sh" stop-node 1'
      REP_SHOW="bash infra/deploy/cluster.sh start-node 1    # start-node.sh 1 all: infraestrutura, depois aplicacoes"
      REP_RUN='bash "$REPO_ROOT/infra/deploy/cluster.sh" start-node 1'
      c_baixo() { [ "$G1" != 200 ]; }
      c_falha_ok() { [ "$G2" = 200 ] && tem_valor "$PG_L" && tem_valor "$PG_S" && [ "$PG_L" != pg1 ] && [ "$PG_S" != pg1 ]; }
      c_completo_ok() { [ "$PG_N" = 3 ] && tem_valor "$PG_L" && tem_valor "$PG_S" && [ "$RMQ" = 3 ] && [ "$GAR" = 3 ] && [ "$G1" = 200 ] && [ "$G2" = 200 ]; }
      ev_pg2() { [ "$PG_N" = 2 ]; }
      ev_rmq2() { [ "$RMQ" = 2 ]; }
      ev_gar2() { [ "$GAR" = 2 ]; }
      ev_lease_moveu() { [ "$LEASE_VIVA" = true ] && [ "$LEASE" != "$OLD_LEASE" ]; }
      ev_sem_lider() { [ "$PG_L" = "-" ]; }
      evento "gateway 1 deixou de responder (o no 1 esta em baixo)" c_baixo
      evento "Patroni so ve 2 membros" ev_pg2
      evento "RabbitMQ so tem 2 nos a correr" ev_rmq2
      evento "Garage so tem 2 nos saudaveis" ev_gar2
      [ "$OLD_LEADER" = pg1 ] && evento "base de dados sem lider (escritas em pausa)" ev_sem_lider
      [ "$OLD_LEASE" = scheduler1 ] && evento "planeador: a reserva passou para outra replica" ev_lease_moveu
      evento "FAILOVER: lider e replica sincrona nos nos que sobram, gateway 2 a responder" c_falha_ok
      ;;
    lider)
      C_TITULO="Matar a lider da base de dados (o primario do PostgreSQL)"
      C_DIZER="Vou matar o contentor que e agora o primario. Sem lider, a API recusa escritas: escolhemos consistencia."
      C_MEDIA=0.2; C_MIN=1.7
      C_ALVO_FALHA=45; C_ALVO_FULL=60
      C_BASE_ALVO="alvo 45 s (modelo de falhas); recuperacao 60 s (limite dos scripts de caos)"
      INJ_NODE="${OLD_LEADER#pg}"
      INJ_SHOW="ssh fieldnote-n$INJ_NODE \"docker update --restart=no $OLD_LEADER && docker kill $OLD_LEADER\""
      INJ_RUN="ssh -n -o BatchMode=yes fieldnote-n$INJ_NODE \"docker update --restart=no $OLD_LEADER && docker kill $OLD_LEADER\""
      REP_SHOW="ssh fieldnote-n$INJ_NODE \"docker update --restart=unless-stopped $OLD_LEADER && docker start $OLD_LEADER\""
      REP_RUN="ssh -n -o BatchMode=yes fieldnote-n$INJ_NODE \"docker update --restart=unless-stopped $OLD_LEADER && docker start $OLD_LEADER\""
      c_baixo() { [ "$PG_N" = 2 ] || [ "$PG_L" = "-" ]; }
      c_falha_ok() { tem_valor "$PG_L" && [ "$PG_L" != "$OLD_LEADER" ]; }
      c_completo_ok() { [ "$PG_N" = 3 ] && tem_valor "$PG_L" && tem_valor "$PG_S"; }
      ev_sem_lider() { [ "$PG_L" = "-" ]; }
      ev_sync_novo() { [ "$PG_N" = 2 ] && tem_valor "$PG_S" && tem_valor "$PG_L" && [ "$PG_L" != "$OLD_LEADER" ]; }
      ev_503() { [ "$G1" != 200 ] && [ "$G2" != 200 ]; }
      evento "os DOIS gateways passam a 503: /health/ready falha sem base de dados" ev_503
      evento "Patroni deixou de ver a lider antiga ($OLD_LEADER)" c_baixo
      evento "base de dados SEM lider: as escritas estao em pausa" ev_sem_lider
      evento "FAILOVER: nova lider eleita (a replica sincrona foi promovida)" c_falha_ok
      evento "Patroni escolheu a nova replica sincrona" ev_sync_novo
      ;;
    replica)
      C_TITULO="Matar a replica sincrona da base de dados"
      C_DIZER="Vou matar a replica sincrona. O Patroni tem de promover a outra replica a sincrona."
      C_MEDIA=0.2; C_MIN=1.2
      C_ALVO_FALHA=20; C_ALVO_FULL=60
      C_BASE_ALVO="alvo 20 s (alvo da demo; o modelo de falhas mediu 8,8 s); recuperacao 60 s"
      INJ_NODE="${OLD_SYNC#pg}"
      INJ_SHOW="ssh fieldnote-n$INJ_NODE \"docker update --restart=no $OLD_SYNC && docker kill $OLD_SYNC\""
      INJ_RUN="ssh -n -o BatchMode=yes fieldnote-n$INJ_NODE \"docker update --restart=no $OLD_SYNC && docker kill $OLD_SYNC\""
      REP_SHOW="ssh fieldnote-n$INJ_NODE \"docker update --restart=unless-stopped $OLD_SYNC && docker start $OLD_SYNC\""
      REP_RUN="ssh -n -o BatchMode=yes fieldnote-n$INJ_NODE \"docker update --restart=unless-stopped $OLD_SYNC && docker start $OLD_SYNC\""
      c_baixo() { [ "$PG_S" != "$OLD_SYNC" ] || [ "$PG_N" = 2 ]; }
      c_falha_ok() { tem_valor "$PG_S" && [ "$PG_S" != "$OLD_SYNC" ] && [ "$PG_L" = "$OLD_LEADER" ]; }
      c_completo_ok() { [ "$PG_N" = 3 ] && tem_valor "$PG_L" && tem_valor "$PG_S"; }
      evento "a replica sincrona ($OLD_SYNC) deixou de o ser: as escritas esperam por ela" c_baixo
      evento "FAILOVER: nova replica sincrona escolhida; a lider continua a ser $OLD_LEADER" c_falha_ok
      ;;
    rede)
      local spare
      spare="$(pick_spare_node)" || { erro_msg "nao encontrei um no sem lider nem replica sincrona"; exit 2; }
      INJ_NODE="${spare#node}"
      SKIP_NODE="$INJ_NODE"
      C_TITULO="Isolar o no $INJ_NODE da rede do cluster (particao de rede)"
      C_DIZER="Vou desligar o no $INJ_NODE da rede 'cluster': ele deixa de ver os outros dois, mas continua vivo."
      C_MEDIA=0; C_MIN=2.2
      C_ALVO_FALHA=90; C_ALVO_FULL=60
      C_BASE_ALVO="alvos 90 s e 60 s (da demo): o RabbitMQ so da o no por perdido ao fim de ~1 min"
      local cs="" c
      for c in $(node_services "$spare"); do
        docker inspect -f '{{json .NetworkSettings.Networks}}' "$c" 2>/dev/null | grep -q "\"$CLUSTER_NETWORK\"" && cs+="$c "
      done
      PART_CONTS="$cs"
      EDGE_NET="${CLUSTER_NETWORK%cluster}edge"
      PART_EDGE="garage$INJ_NODE"
      local d="" r="" x
      for x in $PART_CONTS; do d+="docker network disconnect -f $CLUSTER_NETWORK $x; "; r+="docker network connect $CLUSTER_NETWORK $x; "; done
      d+="docker network disconnect -f $EDGE_NET $PART_EDGE"; r+="docker network connect $EDGE_NET $PART_EDGE"
      INJ_SHOW="ssh fieldnote-n$INJ_NODE \"$d\""
      INJ_RUN="ssh -n -o BatchMode=yes fieldnote-n$INJ_NODE \"$d\""
      REP_SHOW="ssh fieldnote-n$INJ_NODE \"$r\""
      REP_RUN="ssh -n -o BatchMode=yes fieldnote-n$INJ_NODE \"$r\""
      c_baixo() { [ "$PG_N" = 2 ] || [ "$RMQ" = 2 ] || [ "$GAR" = 2 ]; }
      # Garage is left out on purpose: it takes about 80 s to notice a missing node.
      c_falha_ok() { [ "$PG_N" = 2 ] && tem_valor "$PG_L" && tem_valor "$PG_S" && [ "$RMQ" = 2 ] && [ "$G1" = 200 ] && [ "$G2" = 200 ]; }
      c_completo_ok() { [ "$PG_N" = 3 ] && tem_valor "$PG_L" && tem_valor "$PG_S" && [ "$RMQ" = 3 ] && [ "$GAR" = 3 ] && [ "$G1" = 200 ] && [ "$G2" = 200 ]; }
      ev_pg2() { [ "$PG_N" = 2 ]; }
      ev_rmq2() { [ "$RMQ" = 2 ]; }
      ev_gar2() { [ "$GAR" = 2 ]; }
      evento "Patroni (visto pelo par) so tem 2 membros" ev_pg2
      evento "RabbitMQ (visto pelo par) so tem 2 nos" ev_rmq2
      evento "Garage (visto pelo par) so tem 2 nos" ev_gar2
      evento "O PAR MANTEM O SERVICO: lider e sincrona, RabbitMQ 2/3, gateways 200" c_falha_ok
      ;;
    gateway)
      C_TITULO="Parar o gateway 1 (Traefik do no 1) com clientes ligados"
      C_DIZER="Vou parar o gateway 1. Os telemoveis conhecem os dois gateways e passam para o segundo."
      C_MEDIA=0; C_MIN=1; C_HOLD=10
      C_ALVO_FALHA=5; C_ALVO_FULL=20
      C_BASE_ALVO="alvo 5 s (modelo de falhas); recuperacao 20 s (scripts de caos)"
      INJ_NODE=1
      INJ_SHOW="ssh fieldnote-n1 \"docker stop -t 5 traefik1\""
      INJ_RUN="ssh -n -o BatchMode=yes fieldnote-n1 \"docker stop -t 5 traefik1\""
      REP_SHOW="ssh fieldnote-n1 \"docker start traefik1\""
      REP_RUN="ssh -n -o BatchMode=yes fieldnote-n1 \"docker start traefik1\""
      c_baixo() { [ "$G1" != 200 ]; }
      c_falha_ok() { [ "$G1" != 200 ] && [ "$G2" = 200 ]; }
      c_completo_ok() { [ "$G1" = 200 ] && [ "$G2" = 200 ]; }
      evento "gateway 1 deixou de responder; o gateway 2 continua a servir" c_falha_ok
      ;;
    agendador)
      [ -n "$OLD_LEASE" ] || { erro_msg "nao sei quem tem a reserva do planeador"; exit 2; }
      INJ_NODE="${OLD_LEASE#scheduler}"
      C_TITULO="Matar o planeador ativo ($OLD_LEASE, o que tem a reserva)"
      C_DIZER="O planeador tem duas replicas e so uma trabalha, por uma reserva na base de dados. Vou matar a ativa."
      C_MEDIA=0; C_MIN=1; C_HOLD=8
      C_ALVO_FALHA=20; C_ALVO_FULL=60
      C_BASE_ALVO="alvo 20 s (modelo de falhas); reposicao 60 s (alvo da demo)"
      INJ_SHOW="ssh fieldnote-n$INJ_NODE \"docker update --restart=no $OLD_LEASE && docker kill $OLD_LEASE\""
      INJ_RUN="ssh -n -o BatchMode=yes fieldnote-n$INJ_NODE \"docker update --restart=no $OLD_LEASE && docker kill $OLD_LEASE\""
      REP_SHOW="ssh fieldnote-n$INJ_NODE \"docker update --restart=unless-stopped $OLD_LEASE && docker start $OLD_LEASE\""
      REP_RUN="ssh -n -o BatchMode=yes fieldnote-n$INJ_NODE \"docker update --restart=unless-stopped $OLD_LEASE && docker start $OLD_LEASE\""
      c_baixo() { [ "$LEASE_VIVA" != true ] || [ "$LEASE" != "$OLD_LEASE" ]; }
      c_falha_ok() { [ "$LEASE_VIVA" = true ] && [ "$LEASE" != "$OLD_LEASE" ] && [ "$LEASE" != "-" ]; }
      c_completo_ok() { [ "$RESTORED" = 1 ] && [ -n "$RES_PID" ] && ! kill -0 "$RES_PID" 2>/dev/null && [ "$LEASE_VIVA" = true ]; }
      evento "FAILOVER: a outra replica tomou a reserva do planeador" c_falha_ok
      ;;
    storage)
      INJ_NODE=2
      C_TITULO="Matar um no do armazenamento de objetos (garage2) com fotografias a chegar"
      C_DIZER="Vou matar o garage2 enquanto os telemoveis enviam fotografias. Os dados estao replicados em 3 nos."
      C_MEDIA=0.6; C_MIN=1.5; C_HOLD=6
      C_ALVO_FALHA=20; C_ALVO_FULL=60
      C_BASE_ALVO="alvos 20 s e 60 s (da demo); o Garage so marca o no em baixo ao fim de ~80 s (FS5/FS12)"
      INJ_SHOW="ssh fieldnote-n2 \"docker update --restart=no garage2 && docker kill garage2\""
      INJ_RUN="ssh -n -o BatchMode=yes fieldnote-n2 \"docker update --restart=no garage2 && docker kill garage2\""
      REP_SHOW="ssh fieldnote-n2 \"docker update --restart=unless-stopped garage2 && docker start garage2\""
      REP_RUN="ssh -n -o BatchMode=yes fieldnote-n2 \"docker update --restart=unless-stopped garage2 && docker start garage2\""
      # Garage needs about 80 s to mark a dead node as unhealthy (FS5/FS12), so "failover" here
      # means: the container is dead and the entries keep arriving 10 s later.
      c_baixo() { grep -q 'die garage2' "$OUT/logs/docker-gar.log" 2>/dev/null; }
      c_falha_ok() { c_baixo && [ "$ELAPSED_MS" -ge 10000 ] && [ "$ENT" -gt "${ENT_HIST[0]:-0}" ]; }
      c_completo_ok() { [ "$GAR" = 3 ]; }
      ev_gar2() { [ "$GAR" = 2 ]; }
      evento "o Docker confirma que o garage2 morreu" c_baixo
      evento "SEM garage2 as fotografias continuam a ser aceites (os dados estao em 3 copias)" c_falha_ok
      evento "Garage marca o garage2 como em baixo (demora cerca de 80 s)" ev_gar2
      ;;
  esac
}

# Start the log followers that matter for the scenario. All are filtered to the lines that
# explain what the system is doing, and none of them touches the cluster.
iniciar_seguidores() {
  local PGF='promoted|session lock|Lock owner|demot|following a new leader|Request failed|failed to|ERROR|WARNING|CRITICAL|synchronous|timeline|waiting for leader'
  local PGX='no action'
  local n
  case "$CENARIO" in
    no1|lider|replica|rede)
      for n in 1 2 3; do seguir_log "pg$n" "$n" "pg$n" "$PGF" "$PGX" 2>/dev/null & BG_PIDS+=($!); done
      ;;
  esac
  case "$CENARIO" in
    no1|agendador)
      for n in 1 2; do seguir_log "scheduler$n" "$n" "scheduler$n" 'lease|started|stopped|cycle failed|database call failed' 2>/dev/null & BG_PIDS+=($!); done
      ;;
  esac
  case "$CENARIO" in
    lider|replica|no1)
      for n in 2 3; do seguir_log "api$n" "$n" "api$n" ' 50[0-9] |ERROR|OperationalError|unavailable' '/health' 2>/dev/null & BG_PIDS+=($!); done
      ;;
  esac
  case "$CENARIO" in
    gateway)
      seguir_log "traefik2" 2 traefik2 ' 50[0-9] |error|Error' 'backups' 2>/dev/null & BG_PIDS+=($!)
      ;;
    rede)
      for n in 1 2 3; do seguir_log "rabbit$n" "$n" "rabbitmq$n" 'nodedown|node .* down|partition|inconsistent|Partial|lost connection|joined|left the cluster' 2>/dev/null & BG_PIDS+=($!); done
      ;;
    storage)
      for n in 1 3; do seguir_log "garage$n" "$n" "garage$n" 'disconnected|unreachable|Error|error|lost|Connection to' 'GET /metrics|403' 2>/dev/null & BG_PIDS+=($!); done
      ;;
  esac
  # Docker's own events for the container that is about to die (no1 follows node 1's db).
  case "$CENARIO" in
    no1)       seguir_eventos "docker-n1" 1 pg1 2>/dev/null & BG_PIDS+=($!) ;;
    lider)     seguir_eventos "docker-pg" "$INJ_NODE" "$OLD_LEADER" 2>/dev/null & BG_PIDS+=($!) ;;
    replica)   seguir_eventos "docker-pg" "$INJ_NODE" "$OLD_SYNC" 2>/dev/null & BG_PIDS+=($!) ;;
    gateway)   seguir_eventos "docker-gw" 1 traefik1 2>/dev/null & BG_PIDS+=($!) ;;
    agendador) seguir_eventos "docker-sch" "$INJ_NODE" "$OLD_LEASE" 2>/dev/null & BG_PIDS+=($!) ;;
    storage)   seguir_eventos "docker-gar" 2 garage2 2>/dev/null & BG_PIDS+=($!) ;;
  esac
}

# ---------------------------------------------------------------- restore (also used by the trap)

# Run the restore command once. Output goes to logs/reposicao.log, which the ticker shows.
repor() {
  [ "$RESTORED" = 1 ] && return 0
  RESTORED=1
  T_RESTORE="$(now_ms)"
  printf '%s\n' "$REP_SHOW" > "$OUT/logs/reposicao.log"
  eval "$REP_RUN" >> "$OUT/logs/reposicao.log" 2>&1 < /dev/null &
  RES_PID=$!
}

# Used by the EXIT/INT trap of lib.sh: whatever happened, put the cluster back.
restore() {
  parar_fundo
  if [ -n "$LOADGEN_PID" ] && kill -0 "$LOADGEN_PID" 2>/dev/null; then
    matar_arvore "$LOADGEN_PID"
  fi
  if [ "$INJECTED" = 1 ] && [ "$RESTORED" = 0 ]; then
    erro_msg "interrompido: a repor o que foi parado..."
    [ -n "$INJ_PID" ] && wait "$INJ_PID" 2>/dev/null
    printf '%s\n' "$REP_SHOW"
    eval "$REP_RUN" < /dev/null >/dev/null 2>&1
    RESTORED=1
    local n=0
    while [ "$n" -lt 40 ]; do
      sleep 3; n=$((n + 1))
      [ "$(http_codigo "$GW1_URL")" = 200 ] && [ "$(http_codigo "$GW2_URL")" = 200 ] && patroni_ok 3 && break
    done
  elif [ -n "$RES_PID" ]; then
    wait "$RES_PID" 2>/dev/null
  fi
  # lib.sh only kills the loop around each tunnel, not the ssh inside it: kill the whole tree,
  # otherwise old tunnels stay alive after the demo.
  local t
  for t in "${TUNNEL_PIDS[@]:-}"; do [ -n "$t" ] && matar_arvore "$t" 2>/dev/null; done
}

# ---------------------------------------------------------------- results

# Count the ids of the load generator in the database. The loadgen wrote every id with
# "confirmed" (the server answered 200) or "not confirmed" (all retries failed).
contar_na_bd() {
  local ids="$OUT/entradas-loadgen.json" sql
  [ -s "$ids" ] || { echo "?|?|?|?"; return; }
  sql="$("$PYTHON" -c '
import json, sys
rows = json.load(open(sys.argv[1], encoding="utf-8"))
values = ",".join("(%s::uuid,%s)" % (repr(r["id"]), "true" if r["confirmed"] else "false") for r in rows)
print("WITH ids(id, ok) AS (VALUES %s) SELECT count(*) FILTER (WHERE ok), count(*) FILTER (WHERE ok AND e.id IS NULL), count(*) FILTER (WHERE NOT ok), count(*) FILTER (WHERE NOT ok AND e.id IS NOT NULL) FROM ids LEFT JOIN entry e ON e.id = ids.id;" % values)
' "$(cygpath -m "$ids" 2>/dev/null || echo "$ids")")"
  printf '%s\n' "$sql" > "$OUT/logs/consulta-ids.sql"
  sql_ro "$sql" -At -F '|' | head -1
}

contar_duplicadas() {
  [ -n "$STUDY_ID" ] || { echo "?"; return; }
  sql_ro "SELECT count(*) - count(DISTINCT (participant_id, recorded_at, content_sha256)) FROM entry e JOIN participant p ON p.id = e.participant_id WHERE p.study_id = '$STUDY_ID';" -At | head -1
}

# One row of the results table: label, measured, target, verdict.
linha_res() { printf '  %-50s %-14s %-9s %s\n' "$1" "$2" "$3" "$4"; }
veredicto() { if [ "$1" = ok ]; then printf '%sPASS%s' "$C_OK" "$C_0"; else printf '%sFAIL%s' "$C_ERR" "$C_0"; fi; FALHOU_ALGO=$((FALHOU_ALGO + (1 - 0))); }

# ---------------------------------------------------------------- main

titulo "Fieldnote: demonstracao de tolerancia a faltas"
nota "Cenario: ${C_B}$CENARIO${C_0}"
nota "Resultados e registos: $OUT"

# Step 0: the cluster has to be healthy, otherwise the numbers mean nothing.
estado_cluster "1. Estado ANTES da falha"
if [ "$SAUDAVEL" != 1 ]; then
  erro_msg "O cluster nao esta saudavel: nao injeto nenhuma falha. Corre 'bash infra/deploy/cluster.sh status'."
  trap - EXIT INT TERM
  stop_tunnels 2>/dev/null
  exit 2
fi
definir_cenario
titulo "Cenario: $C_TITULO"
nota "$C_DIZER"
nota "Alvo: $C_BASE_ALVO"
[ -n "$SKIP_NODE" ] && escreve skip "$SKIP_NODE"

# Step 2: the load. The state before is printed while the phones are being created.
titulo "2. Carga: telemoveis simulados a enviar registos (tools/loadgen)"
nota "O gerador cria o seu proprio estudo 'Load test ...': os estudos da demonstracao nao sao tocados."
preparar_admin_carga
iniciar_carga "$C_MEDIA" "$C_MIN"
nota "a preparar $LOAD_PARTICIPANTS telemoveis (conta, estudo, convites, consentimento)..."
if ! wait_until 180 1 carga_a_enviar; then
  erro_msg "o gerador de carga nao arrancou; ultimas linhas:"
  tail -n 8 "$OUT/logs/loadgen.log" | sed 's/^/    /'
  exit 1
fi
STUDY_ID="$(sed -n 's/.*study \([0-9a-f-]\{36\}\) is running.*/\1/p' "$OUT/logs/loadgen.log" | head -1)"
ok_msg "a enviar: estudo $STUDY_ID"

# Step 3: samplers and log followers, then a few seconds of baseline.
BG_PIDS=()
rm -f "$S/stop"
amostra_patroni 2>/dev/null & BG_PIDS+=($!)
amostra_rabbit 2>/dev/null & BG_PIDS+=($!)
amostra_garage 2>/dev/null & BG_PIDS+=($!)
amostra_bd 2>/dev/null & BG_PIDS+=($!)
iniciar_seguidores
sleep 3

titulo "3. A acompanhar o sistema (uma linha por segundo)"
nota "${C_DIM}gw = codigo HTTP do gateway | pg L:lider S:sincrona n/3 | rmq nos | gar nos | sch = replica com a reserva | ent = entradas na BD${C_0}"
FASE=base
for i in $(seq "$BASE_TICKS" -1 1); do
  t0=$(now_ms)
  ler_estado
  imprimir_tick "T-${i}s"
  mostrar_logs
  d=$(( 1000 - ($(now_ms) - t0) )); [ "$d" -gt 0 ] && sleep "$(awk -v d="$d" 'BEGIN{printf "%.2f", d/1000}')"
done

# Step 4: the fault. The command is printed first, so the jury sees what really runs.
titulo "4. A INJETAR A FALHA"
nota "$C_DIZER"
cmd_mostra "$INJ_SHOW"
if [ "$AUTO" -eq 0 ] && [ -t 0 ]; then
  read -rp "Enter para injetar a falha... " _
fi
ler_estado
T0_MS="$(now_ms)"
INJECTED=1
printf '%s | %s\n' "$(date +%T)" "$INJ_SHOW" > "$OUT/logs/injecao.log"
eval "$INJ_RUN" >> "$OUT/logs/injecao.log" 2>&1 < /dev/null &
INJ_PID=$!
FASE=falha

ELAPSED_MS=0
OK_HITS=0
FULL_HITS=0
STABLE_N=0
FALHA_MS=""
TIMED_OUT=0
while :; do
  t0=$(now_ms)
  ler_estado
  elapsed=$(( t0 - T0_MS )); ELAPSED_MS=$elapsed
  imprimir_tick "T+$(( elapsed / 1000 ))s"
  verificar_eventos
  mostrar_logs

  # The fault is visible once the component is really down.
  if [ -z "$T_DOWN" ] && c_baixo; then T_DOWN="$elapsed"; fi

  case "$FASE" in
    falha)
      # Two samples in a row, so a single odd reading cannot end the phase.
      if c_falha_ok; then OK_HITS=$((OK_HITS + 1)); else OK_HITS=0; fi
      if [ "$OK_HITS" -ge 2 ] && ! kill -0 "$INJ_PID" 2>/dev/null; then
        T_FAIL="$elapsed"; FALHA_MS="$(now_ms)"
        T_DOWN="${T_DOWN:-$elapsed}"
        FASE=espera
        printf '%s  === serve outra vez pela redundancia (T+%ss). A reiniciar o que foi parado em %ss ===%s\n' \
          "$C_OK" "$(secs "$elapsed")" "$C_HOLD" "$C_0"
      fi
      ;;
    espera)
      if [ $(( $(now_ms) - FALHA_MS )) -ge $((C_HOLD * 1000)) ]; then
        titulo "5. RECUPERACAO: a arrancar de novo o que foi parado"
        cmd_mostra "$REP_SHOW"
        repor
        FASE=recuperacao
      fi
      ;;
    recuperacao)
      if c_completo_ok; then FULL_HITS=$((FULL_HITS + 1)); else FULL_HITS=0; fi
      if [ "$FULL_HITS" -ge 2 ] && ! kill -0 "$RES_PID" 2>/dev/null; then
        T_FULL="$elapsed"
        FASE=estavel
        printf '%s  === tudo completo outra vez (T+%ss) ===%s\n' "$C_OK" "$(secs "$elapsed")" "$C_0"
      fi
      ;;
    estavel)
      STABLE_N=$((STABLE_N + 1))
      [ "$STABLE_N" -ge "$STABLE_TICKS" ] && break
      ;;
  esac

  if [ "$elapsed" -ge $((MAX_SECONDS * 1000)) ]; then
    erro_msg "  tempo maximo ($MAX_SECONDS s) ultrapassado: a continuar para repor o cluster"
    TIMED_OUT=1
    break
  fi
  d=$(( 1000 - ($(now_ms) - t0) )); [ "$d" -gt 0 ] && sleep "$(awk -v d="$d" 'BEGIN{printf "%.2f", d/1000}')"
done

# If the loop ended on a timeout, make sure the stopped part is started again.
[ -n "$INJ_PID" ] && wait "$INJ_PID" 2>/dev/null
repor
[ -n "$RES_PID" ] && wait "$RES_PID" 2>/dev/null

# The load keeps running a little after the recovery; show it finishing.
FASE=final
titulo "6. A carga termina"
while kill -0 "$LOADGEN_PID" 2>/dev/null; do
  t0=$(now_ms)
  ler_estado
  FIM_N=$((${FIM_N:-0} + 1))
  # With everything recovered the ticker is less interesting: one line every 5 seconds.
  if [ $((FIM_N % 5)) -eq 1 ]; then imprimir_tick "T+$(( (t0 - T0_MS) / 1000 ))s"; fi
  mostrar_logs
  [ $(( t0 - T0_MS )) -ge $(( (MAX_SECONDS + 300) * 1000 )) ] && { matar_arvore "$LOADGEN_PID"; break; }
  d=$(( 1000 - ($(now_ms) - t0) )); [ "$d" -gt 0 ] && sleep "$(awk -v d="$d" 'BEGIN{printf "%.2f", d/1000}')"
done
wait "$LOADGEN_PID" 2>/dev/null
LOADGEN_RC=$?
LOADGEN_PID=""
nota "O gerador terminou (codigo $LOADGEN_RC); a verificar o que ficou na base de dados..."
parar_fundo 2>/dev/null
mostrar_logs

# Wait (briefly) for the cluster to be complete before the final state, so it is left healthy.
for _ in $(seq 1 30); do
  [ "$(http_codigo "$GW1_URL")" = 200 ] && [ "$(http_codigo "$GW2_URL")" = 200 ] && patroni_ok 3 && rabbit_ok 3 && garage_ok 3 && break
  sleep 3
done
estado_cluster "7. Estado DEPOIS da falha"

# ---------------------------------------------------------------- results table

ENVIADOS="$(resumo_carga sent)"
FALHADOS="$(resumo_carga 'failed sends')"
TROCAS="$(resumo_carga 'gateway switches')"
PRIMEIRA="$(resumo_carga 'first switch')"
DUP_API="$(resumo_carga duplicates)"
IFS='|' read -r CONF_OK PERDIDAS NAO_CONF NAO_CONF_GRAVADAS < <(contar_na_bd)
DUP_BD="$(contar_duplicadas)"
ENT_FIM="$(sql_ro "SELECT count(*) FROM entry e JOIN participant p ON p.id = e.participant_id WHERE p.study_id = '$STUDY_ID';" -At | head -1)"

titulo "8. Resultados: $CENARIO"
# marca runs inside $( ), so a failure is written to a file instead of a variable.
rm -f "$S/falhou"
marca() { if [ "$1" = ok ]; then printf '%sPASS%s' "$C_OK" "$C_0"; else printf '%sFAIL%s' "$C_ERR" "$C_0"; echo 1 >> "$S/falhou"; fi; }
printf '  %-50s %-14s %-9s %s\n' "Medida" "Valor" "Alvo" "Resultado"
linha | sed 's/^/  /' | cut -c1-96

if [ -n "$T_DOWN" ]; then
  linha_res "Falha visivel (componente em baixo)" "T+$(secs "$T_DOWN") s" "-" "-"
fi
if [ -n "$T_FAIL" ]; then
  [ "$T_FAIL" -le $((C_ALVO_FALHA * 1000)) ] && r=ok || r=mau
  linha_res "Failover (serve outra vez sozinho)" "$(secs "$T_FAIL") s" "<= ${C_ALVO_FALHA} s" "$(marca $r)"
else
  linha_res "Failover (serve outra vez sozinho)" "nao aconteceu" "<= ${C_ALVO_FALHA} s" "$(marca mau)"
fi
if [ -n "$T_FULL" ] && [ -n "$T_RESTORE" ]; then
  full_depois=$(( T0_MS + T_FULL - T_RESTORE ))
  [ "$full_depois" -le $((C_ALVO_FULL * 1000)) ] && r=ok || r=mau
  linha_res "Recuperacao completa (desde o reinicio)" "$(secs "$full_depois") s" "<= ${C_ALVO_FULL} s" "$(marca $r)"
  linha_res "Recuperacao completa (desde a falha)" "$(secs "$T_FULL") s" "-" "-"
else
  linha_res "Recuperacao completa" "nao completou" "<= ${C_ALVO_FULL} s" "$(marca mau)"
fi
if [ -n "$PRIMEIRA" ] && [ "$CENARIO" = gateway ]; then
  ms="${PRIMEIRA%% *}"
  if [ "$ms" != none ] && [ "${ms%.*}" -le 5000 ]; then r=ok; else r=mau; fi
  linha_res "Cliente passou para o gateway 2 ao fim de" "$PRIMEIRA" "<= 5000 ms" "$(marca $r)"
fi
linha | sed 's/^/  /' | cut -c1-96
linha_res "Registos enviados e confirmados ao telemovel" "${ENVIADOS:-?}" "-" "-"
linha_res "Desses, presentes na base de dados" "$(( ${CONF_OK:-0} - ${PERDIDAS:-0} ))" "= ${ENVIADOS:-?}" "-"
[ "${PERDIDAS:-x}" = 0 ] && r=ok || r=mau
linha_res "Registos PERDIDOS (confirmados e ausentes da BD)" "${PERDIDAS:-?}" "0" "$(marca $r)"
[ "${DUP_BD:-x}" = 0 ] && [ "${DUP_API:-x}" = 0 ] && r=ok || r=mau
linha_res "Registos DUPLICADOS (BD / API)" "${DUP_BD:-?} / ${DUP_API:-?}" "0" "$(marca $r)"
linha_res "Nunca confirmados ao telemovel (falharam)" "${NAO_CONF:-?}" "-" "-"
linha_res "Entradas do estudo de carga na BD no fim" "${ENT_FIM:-?}" "-" "-"
if [ "$CENARIO" = gateway ]; then linha_res "Trocas de gateway feitas pelos clientes" "${TROCAS:-?}" ">= 1" "-"; fi
[ "$SAUDAVEL" = 1 ] && r=ok || r=mau
linha_res "Cluster completo e saudavel no fim" "$([ "$SAUDAVEL" = 1 ] && echo sim || echo nao)" "sim" "$(marca $r)"
FALHOU=0
[ -s "$S/falhou" ] && FALHOU=1
[ "$TIMED_OUT" = 0 ] || FALHOU=1

printf '\n'
if [ "$FALHOU" = 0 ]; then ok_msg "  RESULTADO: PASS ($CENARIO)"; else erro_msg "  RESULTADO: FAIL ($CENARIO)"; fi
nota "  Resolucao dos tempos: cerca de 1 a 2 s (cada medicao e uma consulta por SSH)."

# Step 7: the evidence folder.
{
  echo "cenario=$CENARIO"
  echo "inicio=$STAMP"
  echo "falha_visivel_ms=$T_DOWN"
  echo "failover_ms=$T_FAIL"
  echo "recuperacao_desde_falha_ms=$T_FULL"
  echo "enviados=$ENVIADOS perdidos=$PERDIDAS duplicados_bd=$DUP_BD duplicados_api=$DUP_API"
  echo "resultado=$([ "$FALHOU" = 0 ] && echo PASS || echo FAIL)"
} > "$OUT/resumo.txt"
titulo "9. Evidencias guardadas"
nota "  $OUT"
nota "    transcricao.txt   tudo o que apareceu no ecra"
nota "    logs/             registos filtrados dos contentores, comando de injecao e de reposicao"
nota "    entradas-loadgen.json   os ids de todos os registos enviados"
parar_fundo
sleep 1
[ "$FALHOU" = 0 ]
