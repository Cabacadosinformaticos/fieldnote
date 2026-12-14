#!/usr/bin/env bash
# Guided tour of the scheduler (the AI of Fieldnote), about 2 minutes, live from the cluster.
#
# The AI is a constraint satisfaction problem (CSP) solver: for every participant and day it
# chooses WHEN each prompt is sent. It is not machine learning. This script shows its work in
# the real database and logs, so the jury sees data and not slides.
#
# Usage: bash tools/demo/ia.sh [plano|restricoes|novo|lider|ac3|testes|tudo] [-y]
#   plano       the plan of the day: solver runs (plan_run) and the prompts per participant
#   restricoes  the constraints, and a query that checks them on the real plan
#   novo        LIVE: ask for an immediate prompt ("send now") and watch the scheduler plan it
#   lider       which scheduler replica holds the leader lease
#   ac3         the AC-3 counterexample (why AC-3 only diagnoses here), runs locally
#   testes      the scheduler tests that cover the algorithm, run locally
#   tudo        all of them in this order, with a pause between sections (default)
#   -y          no pauses
#
# Everything is read-only except "novo", which adds ONE pending prompt request through the
# same function the API uses (services.prompt_requests.create_prompt_requests). The study to
# use is chosen by title: IA_ESTUDO="Viver o Jardim" is the default.

DEMO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$DEMO_DIR/comum.sh"
set -uo pipefail

SECCAO="tudo"
AUTO=0
for arg in "$@"; do
  case "$arg" in
    -y|--auto) AUTO=1 ;;
    -h|--ajuda) sed -n '2,22p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    plano|restricoes|novo|lider|ac3|testes|tudo) SECCAO="$arg" ;;
    *) echo "seccao desconhecida: $arg" >&2; exit 2 ;;
  esac
done

TITULO_ESTUDO="${IA_ESTUDO:-Viver o Jardim da Estrela}"
SCHEDULER_DIR="$REPO_ROOT/services/scheduler"

# Pause between sections when somebody is at the keyboard.
pausa() {
  if [ "$AUTO" -eq 0 ] && [ -t 0 ] && [ "$SECCAO" = tudo ]; then
    read -rp "  [Enter para continuar] " _
  fi
}

# SQL (read-only) with psql's aligned output and no row-count footer.
tabela() { sql_ro "$1" -P footer=off; }

# ---------------------------------------------------------------- find the study and the day

# The most recent study with that title; a running one wins over a closed one.
ESTUDO_ID="$(sql_ro "SELECT id FROM study WHERE title ILIKE '%${TITULO_ESTUDO//\'/}%' ORDER BY (status = 'running') DESC, starts_on DESC LIMIT 1;" -At)"
if [ -z "$ESTUDO_ID" ]; then
  erro_msg "Nao encontrei nenhum estudo com o titulo '$TITULO_ESTUDO' (usa IA_ESTUDO=...)."
  exit 2
fi
ESTUDO_NOME="$(sql_ro "SELECT title || ' (' || status || ')' FROM study WHERE id = '$ESTUDO_ID';" -At)"

# The day to show: today (Lisbon) when it has prompts, otherwise the most recent day that has some.
DIA="$(sql_ro "SELECT coalesce(
    (SELECT (now() AT TIME ZONE 'Europe/Lisbon')::date WHERE EXISTS (SELECT 1 FROM prompt q JOIN participant p ON p.id = q.participant_id WHERE p.study_id = '$ESTUDO_ID' AND q.plan_date = (now() AT TIME ZONE 'Europe/Lisbon')::date)),
    (SELECT max(q.plan_date) FROM prompt q JOIN participant p ON p.id = q.participant_id WHERE p.study_id = '$ESTUDO_ID'));" -At)"
HOJE="$(sql_ro "SELECT (now() AT TIME ZONE 'Europe/Lisbon')::date;" -At)"

titulo "Fieldnote: o planeador (IA)"
nota "Estudo: ${C_B}$ESTUDO_NOME${C_0}"
if [ -z "$DIA" ]; then
  erro_msg "Este estudo ainda nao tem pedidos planeados."
elif [ "$DIA" = "$HOJE" ]; then
  nota "Dia mostrado: hoje, $DIA"
else
  nota "Dia mostrado: $DIA (o dia mais recente com plano; hoje, $HOJE, ainda nao tem)"
fi

# ---------------------------------------------------------------- 1. the plan

seccao_plano() {
  titulo "1. O plano do dia: o que o CSP decidiu"
  nota "Cada execucao do solver fica na tabela plan_run. 'otimo' = a pesquisa terminou e provou o melhor"
  nota "plano; 'corte' = porque parou antes (limite de nos ou de tempo)."
  cmd_mostra "SELECT ... FROM plan_run WHERE study_id = '<estudo>' ORDER BY created_at DESC LIMIT 5;"
  tabela "SELECT to_char(r.created_at AT TIME ZONE 'Europe/Lisbon', 'DD/MM HH24:MI:SS') AS quando,
       r.plan_date AS dia, r.planned AS planeados, r.unplanned AS nao_plan, r.nodes_expanded AS nos,
       r.solve_ms AS ms, CASE WHEN r.finished THEN 'sim' ELSE 'nao' END AS otimo,
       round(r.score::numeric, 1) AS pontos, coalesce(r.cut_reason, '-') AS corte
  FROM plan_run r WHERE r.study_id = '$ESTUDO_ID' ORDER BY r.created_at DESC LIMIT 5;"
  [ -n "$DIA" ] || return
  nota ""
  nota "Os pedidos do dia $DIA por estado e motivo. O motivo e a restricao que impediu o pedido:"
  nota "  outside_availability = fora da janela/disponibilidade, min_gap_infeasible = perto demais de outro,"
  nota "  daily_cap = limite diario, slot_cap = quarto de hora cheio, search_cut = a pesquisa foi cortada."
  tabela "SELECT q.status AS estado, coalesce(q.unplanned_reason::text, '-') AS motivo, count(*) AS pedidos
  FROM prompt q JOIN participant p ON p.id = q.participant_id
 WHERE p.study_id = '$ESTUDO_ID' AND q.plan_date = '$DIA' GROUP BY 1, 2 ORDER BY 3 DESC;"
  nota ""
  nota "As horas planeadas por participante (hora de Lisboa) e os motivos dos nao planeados:"
  tabela "SELECT p.alias AS participante,
       coalesce(string_agg(to_char(q.scheduled_at AT TIME ZONE 'Europe/Lisbon', 'HH24:MI'), '  ' ORDER BY q.scheduled_at)
                FILTER (WHERE q.scheduled_at IS NOT NULL), '-') AS horas,
       coalesce(string_agg(DISTINCT q.unplanned_reason::text, ',') FILTER (WHERE q.status = 'unplanned'), '-') AS motivos
  FROM participant p JOIN prompt q ON q.participant_id = p.id
 WHERE p.study_id = '$ESTUDO_ID' AND q.plan_date = '$DIA'
 GROUP BY p.alias ORDER BY p.alias LIMIT 10;"
}

# ---------------------------------------------------------------- 2. the constraints

seccao_restricoes() {
  titulo "2. As restricoes e a prova de que o plano as cumpre"
  nota "${C_B}Restricoes duras${C_0} (nenhum plano as pode violar; vem de services/scheduler/scheduler):"
  nota "  - janela: so dentro da janela da atividade e da disponibilidade do participante"
  nota "    (grelha de 96 quartos de hora; so se planeia das 08:00 as 22:00: o resto e silencio)"
  nota "  - distancia minima: entre dois pedidos do mesmo participante (min_gap_minutes; ganha a maior)"
  nota "  - limite diario por participante (max_prompts_per_day)"
  nota "  - limite por quarto de hora no estudo (max_prompts_per_slot) e capacidade global ponderada (40)"
  nota "${C_B}Restricoes moles${C_0} (a pontuacao que o solver maximiza, depois de planear o maximo de pedidos):"
  nota "  - variedade (V): mudar a hora de um dia para o outro; rotina (F): repetir a hora"
  nota "  - recetividade (R): preferir a parte do dia em que o participante mais responde"
  nota "${C_B}Algoritmo${C_0}: backtracking com MRV, LCV, forward checking, AC-3 (diagnostico) e ramificar e limitar;"
  nota "  o valor 'nao planeado' tambem e uma opcao, por isso ha sempre plano e cada falha tem um motivo."
  [ -n "$DIA" ] || return
  nota ""
  nota "Verificacao no plano real de $DIA (consulta so de leitura; 0 violacoes = restricao cumprida):"
  cmd_mostra "SELECT <restricao>, count(*) AS violacoes FROM prompt ... WHERE plan_date = '$DIA';"
  tabela "WITH p AS (
  SELECT q.*, a.min_gap_minutes, a.window_start, a.window_end, pa.study_id, s.max_prompts_per_day AS cap_dia,
         s.max_prompts_per_slot AS cap_slot, s.timezone AS tz
    FROM prompt q JOIN activity a ON a.id = q.activity_id JOIN participant pa ON pa.id = q.participant_id
    JOIN study s ON s.id = pa.study_id
   WHERE pa.study_id = '$ESTUDO_ID' AND q.plan_date = '$DIA' AND q.scheduled_at IS NOT NULL)
SELECT 'distancia minima entre pedidos' AS restricao, count(*) AS violacoes,
       (SELECT count(*) FROM p) AS pedidos_verificados
  FROM p x JOIN p y ON x.participant_id = y.participant_id AND x.id < y.id
 WHERE abs(extract(epoch FROM x.scheduled_at - y.scheduled_at)) / 60 < greatest(x.min_gap_minutes, y.min_gap_minutes)
UNION ALL
SELECT 'limite diario por participante', count(*), (SELECT count(*) FROM p) FROM (
  SELECT participant_id FROM p GROUP BY participant_id, cap_dia HAVING count(*) > cap_dia) t
UNION ALL
SELECT 'limite por quarto de hora', count(*), (SELECT count(*) FROM p) FROM (
  SELECT floor(extract(epoch FROM scheduled_at) / 900) FROM p GROUP BY 1, cap_slot HAVING count(*) > cap_slot) t
UNION ALL
SELECT 'dentro da janela da atividade', count(*), (SELECT count(*) FROM p) FROM p
 WHERE (scheduled_at AT TIME ZONE tz)::time < window_start OR (scheduled_at AT TIME ZONE tz)::time >= window_end;"
}

# ---------------------------------------------------------------- 3. live: send now

# Runs inside an API container. It creates the request exactly like the portal's "Enviar agora"
# button does (same service function, same audit row), for one active participant of the study
# that has no push token, so no real phone gets a notification.
TRIGGER_PY='import sys, uuid
from datetime import datetime
from zoneinfo import ZoneInfo
from sqlalchemy import select
from app.db import SessionLocal
from app.errors import ApiError
from app.models import Activity, Participant, Study, StudyMember, UserAccount
from app.models.enums import ParticipantStatus
from app.schemas.prompt_requests import PromptRequestCreate
from app.services import prompt_requests

study_id = uuid.UUID(sys.argv[1])
with SessionLocal() as s:
    study = s.get(Study, study_id)
    member = s.scalar(select(StudyMember).where(StudyMember.study_id == study_id).limit(1))
    actor = s.get(UserAccount, member.user_id)
    now = datetime.now(ZoneInfo(study.timezone)).time()
    acts = list(s.scalars(select(Activity).where(Activity.study_id == study_id).order_by(Activity.title)))
    open_now = [a for a in acts if a.window_start <= now < a.window_end]
    activity = (open_now or acts)[0]
    people = list(s.scalars(select(Participant).where(
        Participant.study_id == study_id, Participant.status == ParticipantStatus.ACTIVE,
        Participant.push_token.is_(None)).order_by(Participant.alias)))
    if not people:
        print("ERRO sem participantes ativos sem token de notificacoes"); sys.exit(3)
    person = people[0]
    try:
        out = prompt_requests.create_prompt_requests(
            s, actor, study_id,
            PromptRequestCreate(activity_id=activity.id, participant_ids=[person.id]))
    except ApiError as error:
        print("ERRO", error.code, error.message); sys.exit(3)
    print("OK", out[0].id, person.alias, activity.title)'

seccao_novo() {
  titulo "3. AO VIVO: pedir um prompt agora e ver o planeador reagir"
  local replica no api n saida id alias atividade i estado
  replica="$(lease_replica)" || { erro_msg "nenhuma replica tem a reserva viva"; return; }
  no="${replica#scheduler}"
  nota "Quem planeia e a replica ${C_B}$replica${C_0} (a que tem a reserva). O pedido e so uma linha na base de dados:"
  nota "o planeador ve-a no ciclo seguinte (5 s), aplica as MESMAS restricoes duras e decide a hora."
  nota "Isto equivale a carregar em 'Enviar agora' no portal, para um participante sem notificacoes reais."
  cmd_mostra "docker exec -i api python - <estudo>     # services.prompt_requests.create_prompt_requests(...)"
  saida=""
  for n in 1 2 3; do
    saida="$(printf '%s\n' "$TRIGGER_PY" | ssh_no_stdin "$n" "docker exec -i api$n python - $ESTUDO_ID")" && [ -n "$saida" ] && break
  done
  case "$saida" in
    OK*) ;;
    *) erro_msg "  nao foi possivel criar o pedido: $(printf '%s' "${saida:-sem resposta}" | cut -c1-60)"
       nota "  (o estudo tem de estar 'running'; no dia da defesa esta)"; return ;;
  esac
  read -r _ id alias atividade <<< "$saida"
  ok_msg "  pedido $id criado para $alias (atividade: ${saida#OK $id $alias })"
  nota "A acompanhar o pedido (tabela prompt_request) e o log do planeador:"
  local desde
  desde="$(date +%s)"
  for i in $(seq 1 30); do
    estado="$(sql_ro "SELECT status || '|' || coalesce(reason, '-') FROM prompt_request WHERE id = '$id';" -At)"
    printf '  t+%2ss  pedido: %s\n' "$i" "${estado:-?}"
    [ "${estado%%|*}" != pending ] && [ -n "$estado" ] && break
    sleep 1
  done
  nota ""
  nota "Log do planeador ($replica), so as linhas deste pedido:"
  ssh_no "$no" "docker logs --since 60s $replica 2>&1 | grep -E 'immediate prompt|prompt request|lease'" | tail -4 | cut -c1-98 | sed 's/^/  /'
  nota ""
  nota "O resultado: o pedido, o novo prompt (occurrence 1000 ou mais = pedido imediato) e o tempo de resposta:"
  tabela "SELECT r.status AS pedido, coalesce(r.reason, '-') AS motivo,
       round(extract(epoch FROM r.processed_at - r.requested_at)::numeric, 1) AS segundos,
       coalesce(to_char(q.scheduled_at AT TIME ZONE 'Europe/Lisbon', 'HH24:MI'), '-') AS hora,
       coalesce(q.status::text, '-') AS prompt, coalesce(q.occurrence::text, '-') AS occurrence
  FROM prompt_request r LEFT JOIN prompt q ON q.id = r.prompt_id WHERE r.id = '$id';"
  nota "Se o motivo for outside_availability ou daily_cap, o planeador recusou: respeitou as restricoes."
}

# ---------------------------------------------------------------- 4. leader

seccao_lider() {
  titulo "4. Eleicao de lider: quem planeia"
  nota "Duas replicas do planeador correm, mas so uma trabalha: a que tem a linha da tabela leader_lease."
  nota "Renova de 5 em 5 s, validade de 15 s; se morrer, a outra toma-a (FS11: 16,9 s, alvo 20 s)."
  cmd_mostra "SELECT * FROM leader_lease;"
  tabela "SELECT name, holder, expires_at AT TIME ZONE 'Europe/Lisbon' AS expira, (expires_at > now()) AS viva,
       round(extract(epoch FROM expires_at - now())::numeric, 1) AS segundos_restantes FROM leader_lease;"
  nota "Os dois contentores e as linhas do log em que tomaram ou perderam a reserva:"
  local n
  for n in 1 2; do
    printf '  scheduler%s: %s\n' "$n" "$(ssh_no "$n" "docker ps --filter name=scheduler$n --format '{{.Status}}'")"
    ssh_no "$n" "docker logs scheduler$n 2>&1 | grep -E 'acquired the scheduler lease|lost the scheduler lease|replica .* started' | tail -2" | cut -c1-96 | sed 's/^/    /'
  done
  nota "Para o ver mudar ao vivo: bash tools/demo/falhas.sh agendador"
}

# ---------------------------------------------------------------- 5. AC-3 counterexample

# Pick the Python of the scheduler project: its own venv on Windows or Linux, else uv.
python_scheduler() {
  if [ -x "$SCHEDULER_DIR/.venv/Scripts/python.exe" ]; then echo "$SCHEDULER_DIR/.venv/Scripts/python.exe"
  elif [ -x "$SCHEDULER_DIR/.venv/bin/python" ]; then echo "$SCHEDULER_DIR/.venv/bin/python"
  else echo "uv run --project $SCHEDULER_DIR python"; fi
}

seccao_ac3() {
  titulo "5. O contra-exemplo do AC-3"
  nota "AC-3 poda dominios, mas aqui so serve de diagnostico: como todo o pedido pode ficar"
  nota "'nao planeado', podar com AC-3 daria planos piores. O script prova-o (50 estudos)."
  local py
  py="$(python_scheduler)"
  cmd_mostra "cd services/scheduler && python scripts/ac3_counterexample.py"
  (cd "$SCHEDULER_DIR" && $py scripts/ac3_counterexample.py 2>&1) | tr -d '\r' | fold -s -w 96 | sed 's/^/  /'
}

# ---------------------------------------------------------------- 6. tests

seccao_testes() {
  titulo "6. Testes do algoritmo (locais)"
  local py
  py="$(python_scheduler)"
  nota "Otimalidade contra pesquisa exaustiva, limite do conflito (AC-3) e recetividade:"
  cmd_mostra "pytest tests/test_optimality.py tests/test_conflict_bound.py tests/test_receptivity.py"
  (cd "$SCHEDULER_DIR" && $py -m pytest --noconftest -q -p no:cacheprovider \
     tests/test_optimality.py tests/test_conflict_bound.py tests/test_receptivity.py 2>&1) | tr -d '\r' | tail -3 | sed 's/^/  /'
  local total
  total="$(cd "$SCHEDULER_DIR" && $py -m pytest --noconftest --collect-only -q -p no:cacheprovider tests 2>&1 | tr -d '\r' | tail -1)"
  nota "  Na suite do planeador inteira: $total"
}

# ---------------------------------------------------------------- run

case "$SECCAO" in
  plano) seccao_plano ;;
  restricoes) seccao_restricoes ;;
  novo) seccao_novo ;;
  lider) seccao_lider ;;
  ac3) seccao_ac3 ;;
  testes) seccao_testes ;;
  tudo)
    seccao_plano; pausa
    seccao_restricoes; pausa
    seccao_novo; pausa
    seccao_lider; pausa
    seccao_ac3; pausa
    seccao_testes ;;
esac
printf '\n'
