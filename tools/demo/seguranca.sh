#!/usr/bin/env bash
# Security evidence for the defence (authentication, encryption in transit and at rest,
# independent audit log). About 1 minute. Everything is read-only, with two harmless
# exceptions that are said out loud when they run:
#   - one deliberately wrong sign-in on a NON-admin demo account (one failure of the five
#     allowed before the 15 minute lockout, services/api/app/config.py: login_max_failures)
#   - one UPDATE on the audit log that the database must refuse, inside a transaction that is
#     rolled back anyway
#
# Usage: bash tools/demo/seguranca.sh [-y]      (-y = no pauses between blocks)
#   SEG_CONTA=<email>   account used for the wrong sign-in (default: a demo researcher)

DEMO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$DEMO_DIR/comum.sh"
set -uo pipefail

AUTO=0
[ "${1:-}" = "-y" ] && AUTO=1
CONTA="${SEG_CONTA:-rita.ferraz@fieldnote.test}"

pausa() { if [ "$AUTO" -eq 0 ] && [ -t 0 ]; then read -rp "  [Enter para continuar] " _; fi; }
tabela() { sql_ro "$1" -P footer=off; }

titulo "Fieldnote: evidencias de seguranca"

# ---------------------------------------------------------------- 1. TLS

titulo "1. Cifra em transito: TLS nos dois gateways"
nota "Certificado, emissor, validade e protocolo, lidos da ligacao (openssl s_client)."
for url in "$GW1_URL" "$GW2_URL"; do
  host="${url#https://}"; host="${host%%/*}"
  cmd_mostra "openssl s_client -connect $host:443 -servername $host | openssl x509 -noout -subject -issuer -dates"
  ligacao="$(echo | openssl s_client -connect "$host:443" -servername "$host" 2>/dev/null)"
  printf '%s\n' "$ligacao" | openssl x509 -noout -subject -issuer -dates 2>/dev/null | sed 's/^/  /'
  printf '%s\n' "$ligacao" | grep -E '^ +(Protocol|Cipher) *:' | sed 's/^ */  /'
  fim="$(printf '%s\n' "$ligacao" | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)"
  if [ -n "$fim" ] && printf '%s\n' "$ligacao" | openssl x509 -noout -checkend 0 >/dev/null 2>&1; then
    ok_msg "  => certificado valido ate $fim"
  else
    erro_msg "  => certificado em falta ou expirado"
  fi
done
pausa

# ---------------------------------------------------------------- 2. HTTP and headers

titulo "2. HTTP simples recusado e cabecalhos de seguranca"
host1="${GW1_URL#https://}"
cmd_mostra "curl http://$host1/      # porto 80, sem TLS"
codigo="$(curl -s -o /dev/null -w '%{http_code}' --connect-timeout 4 "http://$host1/" 2>/dev/null)"
if [ "${codigo:-000}" = "000" ]; then
  ok_msg "  => ligacao recusada (nada responde em HTTP simples)"
else
  erro_msg "  => o porto 80 respondeu com HTTP $codigo"
fi
nota ""
cmd_mostra "curl -D - -o /dev/null $GW1_URL/      # cabecalhos da resposta"
cabecalhos="$(curl -s -D - -o /dev/null --connect-timeout 5 "$GW1_URL/" | tr -d '\r')"
for h in Content-Security-Policy Strict-Transport-Security X-Content-Type-Options Referrer-Policy X-Frame-Options; do
  valor="$(printf '%s\n' "$cabecalhos" | grep -i "^$h:" | head -1 | cut -d: -f2- | sed 's/^ *//')"
  if [ -n "$valor" ]; then
    printf '  %s%-26s%s %s\n' "$C_OK" "$h" "$C_0" "$(printf '%s' "$valor" | cut -c1-66)"
  else
    printf '  %s%-26s%s nao definido\n' "$C_WARN" "$h" "$C_0"
  fi
done
nota "  (a CSP traz frame-ancestors 'none', que cumpre o papel do X-Frame-Options; sem HSTS: nao definido)"
pausa

# ---------------------------------------------------------------- 3. authentication

titulo "3. Autenticacao: palavras-passe, bloqueio e TOTP"
nota "As palavras-passe guardam-se com Argon2id (so o resumo, nunca a palavra-passe):"
tabela "SELECT split_part(password_hash, '\$', 2) AS algoritmo, role AS papel, count(*) AS contas FROM user_account GROUP BY 1, 2 ORDER BY 2;"
nota "A administracao exige ainda TOTP (segundo fator); sem codigo, o login devolve 'totp_required':"
nota "  services/api/app/routers/auth.py: se role = admin e nao ha totp_code, responde 401 totp_required."
nota ""
nota "Agora UMA tentativa com palavra-passe errada em $CONTA (nao e administracao):"
nota "O limite e de 5 falhas seguidas (depois, 15 minutos bloqueada): uma so nao bloqueia nada."
cmd_mostra "curl -X POST $GW1_URL/api/v1/auth/login -d '{\"email\":\"$CONTA\",\"password\":\"<errada>\"}'"
resposta="$(curl -s -w '\n%{http_code}' --connect-timeout 5 -X POST "$GW1_URL/api/v1/auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$CONTA\",\"password\":\"palavra-passe-errada-da-demo\"}")"
estado="${resposta##*$'\n'}"
corpo="${resposta%$'\n'*}"
printf '  HTTP %s  %s\n' "$estado" "$corpo"
if [ "$estado" = 401 ]; then ok_msg "  => recusado (401), sem dizer se o email existe nem qual dos dois estava errado"; else erro_msg "  => resposta inesperada"; fi
sleep 1
nota "E o pedido ficou registado na auditoria (login_failed), com o motivo:"
tabela "SELECT to_char(at AT TIME ZONE 'Europe/Lisbon', 'HH24:MI:SS') AS hora, actor_type AS ator, action AS acao,
       details->>'reason' AS motivo, origin_client AS cliente FROM audit_log WHERE action = 'login_failed' ORDER BY id DESC LIMIT 3;"
pausa

# ---------------------------------------------------------------- 4. audit log

titulo "4. Auditoria independente: so se acrescenta, ninguem altera nem apaga"
cmd_mostra "SELECT ... FROM audit_log WHERE action <> 'entry_created' ORDER BY id DESC LIMIT 8;"
tabela "SELECT id, to_char(at AT TIME ZONE 'Europe/Lisbon', 'DD/MM HH24:MI:SS') AS quando, actor_type AS ator, action AS acao,
       left(coalesce(target, '-'), 14) AS alvo FROM audit_log WHERE action <> 'entry_created' ORDER BY id DESC LIMIT 8;"
tabela "SELECT count(*) AS linhas_na_auditoria, min(at AT TIME ZONE 'Europe/Lisbon')::date AS desde FROM audit_log;"
nota "A role usada pela API (fieldnote_api) so pode ler e acrescentar; atualizar e apagar nao:"
tabela "SELECT has_table_privilege('fieldnote_api', 'audit_log', 'INSERT') AS inserir,
       has_table_privilege('fieldnote_api', 'audit_log', 'SELECT') AS ler,
       has_table_privilege('fieldnote_api', 'audit_log', 'UPDATE') AS atualizar,
       has_table_privilege('fieldnote_api', 'audit_log', 'DELETE') AS apagar;"
nota "Mesmo o dono da tabela e travado por gatilhos. Vou tentar alterar a linha mais antiga numa transacao"
nota "que acaba sempre em ROLLBACK (se o gatilho falhasse, nada ficava alterado):"
cmd_mostra "BEGIN; UPDATE audit_log SET action = 'adulterada' WHERE id = (SELECT min(id) FROM audit_log); ROLLBACK;"
resultado="$(PSQL_ERRS=1 sql_rw "BEGIN; UPDATE audit_log SET action = 'adulterada' WHERE id = (SELECT min(id) FROM audit_log); ROLLBACK;" -v ON_ERROR_STOP=0 2>&1 | head -3)"
printf '%s\n' "$resultado" | cut -c1-96 | sed 's/^/  /'
if printf '%s' "$resultado" | grep -qi 'audit_log'; then ok_msg "  => a base de dados recusou a alteracao"; else erro_msg "  => resposta inesperada: confirma na base de dados"; fi
pausa

# ---------------------------------------------------------------- 5. backups

titulo "5. Cifra em repouso: copias de seguranca cifradas"
nota "O contentor de backups so tem a chave PUBLICA (cifra); a privada (decifra) esta noutra maquina."
cmd_mostra "docker exec backup1 ls /run/secrets"
for n in 1 2 3; do
  seg="$(ssh_no "$n" "docker exec backup1 ls /run/secrets" 2>/dev/null)" && [ -n "$seg" ] && break
done
printf '  %s\n' "${seg:-?}"
nota "As copias mais recentes e a verificacao de um arquivo (cabecalho e assinatura de texto simples):"
ARQUIVOS="$(ssh_no 1 "docker logs backup1 2>&1 | grep -o 'archive=[^ ]*' | tail -3" | sed 's/archive=//')"
if [ -z "$ARQUIVOS" ]; then
  erro_msg "  sem acesso ao contentor backup1 (no 1 em baixo?)"
else
  ULTIMO="$(printf '%s\n' "$ARQUIVOS" | tail -1)"
  printf '%s\n' "$ARQUIVOS" | sed 's/^/  /'
  cmd_mostra "docker exec backup1 python -m backup download $ULTIMO /tmp/verifica.fnb ; inspect ; procurar texto simples"
  # The archive is copied to the container's /tmp, inspected and removed again.
  verifica="$(printf '%s\n' "set -e
python -m backup download '$ULTIMO' /tmp/verifica.fnb >/dev/null
python -m backup.inspect /tmp/verifica.fnb
echo \"tamanho_bytes=\$(wc -c < /tmp/verifica.fnb)\"
echo \"assinaturas_pg_dump_em_texto_simples=\$(grep -c -a -e PGDMP -e 'CREATE TABLE' -e 'COPY ' /tmp/verifica.fnb || true)\"
echo \"primeiros_bytes: \$(head -c 10 /tmp/verifica.fnb | tr -c '[:print:]' '.')\"
rm -f /tmp/verifica.fnb" | ssh_no_stdin 1 "docker exec -i backup1 sh -s")"
  printf '%s\n' "$verifica" | sed 's/^/  /'
  if printf '%s' "$verifica" | grep -q 'assinaturas_pg_dump_em_texto_simples=0'; then
    ok_msg "  => cabecalho FNBACKUP2 e nenhum texto simples: o conteudo esta cifrado"
  else
    erro_msg "  => verifica o resultado acima"
  fi
fi
nota "Copia fora da maquina e restauro com a chave privada: ver o FS9 (fs9-restore-offhost.log)."
pausa

# ---------------------------------------------------------------- 6. database roles

titulo "6. Base de dados: menor privilegio"
nota "Cada servico liga-se com a sua role, nenhuma e superutilizadora:"
tabela "SELECT rolname AS role, rolsuper AS superuser, rolcreaterole AS cria_roles, rolreplication AS replicacao
  FROM pg_roles WHERE rolname LIKE 'fieldnote%' OR rolname = 'postgres' ORDER BY 1;"
for n in 1 2 3; do
  utilizador="$(ssh_no "$n" "docker exec api$n python -c 'import os, urllib.parse as u; print(u.urlparse(os.environ[\"FIELDNOTE_DATABASE_URL\"].split(\",\")[0].replace(\"+psycopg\", \"\")).username)'")" && [ -n "$utilizador" ] && break
done
nota "A API liga-se como: ${C_B}${utilizador:-?}${C_0} (so o utilizador, a palavra-passe nao e mostrada)"
super="$(sql_ro "SELECT rolsuper FROM pg_roles WHERE rolname = '${utilizador:-x}';" -At)"
if [ "$super" = f ]; then ok_msg "  => a role da API NAO e superutilizadora"; else erro_msg "  => verifica a role da API"; fi

# ---------------------------------------------------------------- 7. Containers and gateways

pausa
titulo "7. Contentores com o minimo e limite de pedidos nos gateways"
nota "API, outbox, escalonador e apagamentos: sem capabilities, disco so de leitura, utilizador sem privilegios."
cmd_mostra "docker inspect api1 scheduler1 outbox-relay1 erasure-job1"
ssh_no 1 "docker inspect api1 scheduler1 outbox-relay1 erasure-job1 --format '  {{.Name}}  utilizador={{.Config.User}}  cap_drop={{.HostConfig.CapDrop}}  so_leitura={{.HostConfig.ReadonlyRootfs}}'" | tr -d /
cmd_mostra "docker exec api1 touch /app/teste"
ssh_no 1 "docker exec api1 touch /app/teste 2>&1" | sed 's/^/  /'
nota "Ficheiros (/media): o gateway junta o nosniff e esta rota nao entra no registo de acessos (os URLs tem assinatura)."
cmd_mostra "curl -I $GW1_URL/media/x"
curl -s -m 8 -o /dev/null -D - "$GW1_URL/media/x" | tr -d '\r' | grep -iE '^(HTTP|x-content-type)' | sed 's/^/  /'
nota "Limite por endereco: 50 pedidos por segundo, com rajada de 200. Mando 600 seguidos, do portatil:"
cmd_mostra "curl --parallel $GW2_URL/api/v1/health?[1-600]"
codigos="$(curl -s -m 20 -Z --parallel-max 100 -o /dev/null -w '%{http_code}\n' "$GW2_URL/api/v1/health?[1-600]" | sort | uniq -c)"
printf '%s\n' "$codigos" | sed 's/^/  /'
if printf '%s' "$codigos" | grep -q ' 429'; then ok_msg "  => o gateway respondeu 429 (demasiados pedidos) ao excesso"; else erro_msg "  => nenhum 429: o limite nao foi atingido"; fi
outro="$(ssh_no 2 "curl -s -m 4 -o /dev/null -w '%{http_code}' http://127.0.0.1:8092/api/v1/health")"
if [ "$outro" = 200 ]; then ok_msg "  => outro cliente, no mesmo instante: 200 (o limite e por endereco)"; else erro_msg "  => outro cliente: $outro"; fi
printf '\n'
