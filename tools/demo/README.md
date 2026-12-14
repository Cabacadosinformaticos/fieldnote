# Scripts da demonstração final

Três scripts para a defesa de 18/12/2026, para correr no Git Bash do portátil, na raiz do repositório,
contra o cluster de uma VM por nó (`fieldnote-n1` a `fieldnote-n3`, aliases no `~/.ssh/config`).
Cada script está comentado por dentro: abre-o para explicar o que faz cada passo. O texto que aparece
no ecrã está em português e cabe em 100 colunas (para o projetor).

| Script | Disciplina | Duração | O que mostra |
|---|---|---|---|
| `falhas.sh` | Sistemas distribuídos | 2 a 4 min por falha | Falhas reais, com o estado antes, ao vivo e depois |
| `ia.sh` | Inteligência artificial | 2 min | O planeador (CSP com AC-3) a trabalhar nos dados reais |
| `seguranca.sh` | Segurança | 1 min | TLS, cabeçalhos, login, auditoria, backups cifrados, roles |

`comum.sh` tem as funções partilhadas (cores, SSH aos nós, consultas à base de dados). As falhas
reutilizam `infra/chaos/lib.sh` (túneis, `docker` por SSH, funções do Patroni), por isso não há código duplicado.

## Antes de começar

- Tailscale ligado (o `seguranca.sh` testa o TLS nos endereços Tailscale dos gateways; o `falhas.sh` usa túneis SSH que abre sozinho).
- `ssh fieldnote-n1 true` funciona.
- Para o `falhas.sh`: `uv` no PATH (corre o gerador de carga). O script abre os seus próprios túneis.
- Para o `ia.sh` (partes `ac3` e `testes`): o ambiente do planeador em `services/scheduler/.venv`.
- Regras do laboratório do guia (`_private/entregas/final/guia-demonstracao-final.md`, secção 0): só se mexe em contentores, nunca nas VMs.

## `falhas.sh`

```
bash tools/demo/falhas.sh [no1|lider|replica|rede|gateway|agendador|storage] [-y]
```

Sem argumento mostra um menu (Enter = `no1`, a falha principal do guia, secção 6.2). `-y` tira as pausas.

| Cenário | O que se faz | Alvo | Referência medida (modelo de falhas) |
|---|---|---|---|
| `no1` | Pára todos os contentores do nó 1 (`cluster.sh stop-node 1`) | BD 45 s | Líder e sincrona novas em 36 s (FS12) |
| `lider` | Mata o contentor da líder do Patroni | 45 s | 27,9 s (FS3) |
| `replica` | Mata a réplica síncrona | 20 s (da demo) | 8,8 s (FS4) |
| `rede` | Isola um nó da rede `cluster` (partição) | 60 s | volta em 16,8 s (FS7) |
| `gateway` | Pára o gateway 1 com clientes ligados | 5 s | 2,6 s (FS10) |
| `agendador` | Mata a réplica do planeador com a reserva | 20 s | 16,9 s (FS11) |
| `storage` | Mata o `garage2` com fotografias a chegar | 30 s (da demo) | 4,3 s (FS5) |

Passos de cada execução:

1. **Estado antes**: tabela do Patroni (papéis e atraso), nós do RabbitMQ, tabela do Garage, código HTTP dos dois gateways, réplica do planeador com a reserva e número de entradas na base de dados. Se o cluster não estiver completo e saudável, o script recusa-se a arrancar.
2. **Carga**: o `tools/loadgen` cria o seu próprio estudo `Load test ...` (os estudos da demonstração nunca são tocados) e 8 telemóveis simulados que enviam registos pelos dois gateways, com fotografias nos cenários em que isso é relevante.
3. **Falha**: o comando exato é impresso antes de ser executado. Pede Enter (a não ser com `-y`).
4. **Durante**: uma linha por segundo com o tempo desde a falha (`T+12s`), o código dos dois gateways, líder e síncrona do Patroni (`L:3 S:1 3/3`), nós do RabbitMQ e do Garage, réplica do planeador com a reserva (`!` se a reserva expirou) e entradas na BD (e o crescimento nos últimos 5 s; fica amarelo quando pára). Por baixo, os registos dos contentores já filtrados (Patroni: `promoted`, `Lock owner`, `Assigning synchronous standby`; API: erros 5xx; planeador: `lease`; eventos do Docker: `kill`, `die`, `start`) e a saída do comando de falha. Quando acontece algo importante aparece uma linha `>>> T+27.0s ...`.
5. **Recuperação**: quando o sistema serve de novo sozinho (duas leituras seguidas) espera 4 s e arranca outra vez o que foi parado, como fazem os scripts de `infra/chaos`.
6. **Tabela de resultados**: tempo até ao failover e até à recuperação completa contra o alvo (PASS ou FAIL), registos enviados, presentes na base de dados, perdidos, duplicados e nunca confirmados. A contagem usa os identificadores que o gerador de carga escreveu em `entradas-loadgen.json` (opção `--ids-file`), um a um na tabela `entry`.
7. **Provas**: `tools/demo/out/<data-hora>-<cenário>/` com `transcricao.txt` (o ecrã), `logs/` (registos filtrados, comando de injeção e de reposição, saída do gerador, consulta SQL) e `resumo.txt`. A pasta `out/` não vai para o Git.

Segurança: só contentores (nunca `qm`), uma falha de cada vez, `trap` que repõe o que foi parado mesmo com Ctrl+C, e no fim confirma que o cluster ficou completo.

Os tempos têm resolução de 1 a 2 s (cada medição é uma consulta por SSH). Um registo "perdido" é um
registo a que o servidor respondeu 200 mas que não está na base de dados; os "nunca confirmados" são os que
esgotaram as 40 tentativas (o telemóvel guarda-os na fila e repete com o mesmo identificador).

## `ia.sh`

```
bash tools/demo/ia.sh [plano|restricoes|novo|lider|ac3|testes|tudo] [-y]
```

Sem argumento corre tudo por ordem, com uma pausa entre secções. `IA_ESTUDO="..."` escolhe outro estudo
(por omissão `Viver o Jardim da Estrela`).

- `plano`: as execuções do solver (`plan_run`: nós expandidos, milissegundos, pontuação, `cut_reason`), os pedidos do dia por estado e motivo e as horas de cada participante.
- `restricoes`: a legenda das restrições duras e moles (tiradas do código do planeador) e uma consulta que verifica no plano real a distância mínima, o limite diário, o limite por quarto de hora e a janela da atividade (0 violações).
- `novo`: **ao vivo**. Cria um pedido "Enviar agora" com a mesma função da API (`create_prompt_requests`) para um participante ativo sem token de notificações (não chega nada a nenhum telemóvel), acompanha a linha do pedido e o log da réplica que planeia, e mostra o novo prompt (`occurrence` 1000 ou mais). Escreve uma linha em `prompt_request` e uma em `prompt`; nada é apagado. Só funciona com o estudo em curso.
- `lider`: a linha de `leader_lease` e as réplicas do planeador. Para o ver mudar: `falhas.sh agendador`.
- `ac3`: `services/scheduler/scripts/ac3_counterexample.py` (cerca de 1 s).
- `testes`: os testes de otimalidade, limite de conflito e recetividade (152 testes, cerca de 10 s) e o total da suite.

Antes do reset de 17/12 o estudo do jardim está terminado: `plano` e `restricoes` mostram o último dia planeado e `novo` avisa que precisa de um estudo em curso.

## `seguranca.sh`

```
bash tools/demo/seguranca.sh [-y]
```

1. TLS nos dois gateways (assunto, emissor, validade e protocolo, com `openssl s_client`).
2. HTTP simples recusado (porto 80) e cabeçalhos (`Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`; o HSTS e o `X-Frame-Options` aparecem como "não definido", que é o estado real).
3. Argon2id nas palavras-passe, TOTP na administração e **uma** tentativa com palavra-passe errada numa conta de investigador (`SEG_CONTA`; o bloqueio só acontece à 5.ª falha seguida, 15 minutos), com a linha `login_failed` que fica na auditoria.
4. Auditoria: últimas linhas, privilégios da role da API (só `INSERT` e `SELECT`) e uma tentativa de `UPDATE` que o gatilho recusa (`audit_log is append only`), dentro de uma transação com `ROLLBACK`.
5. Backups cifrados: só a chave pública no contentor, cabeçalho `FNBACKUP2` do último arquivo e zero assinaturas de texto simples (descarrega-o para o `/tmp` do contentor `backup1` e apaga-o a seguir).
6. Roles da base de dados e a role com que a API se liga (`fieldnote_api`, sem superutilizador).

É só leitura, com as duas exceções dos pontos 3 e 4, que o próprio script anuncia.

## Se algo correr mal

- O `falhas.sh` recusou-se a arrancar: `bash infra/deploy/cluster.sh status` (secção 8 do guia).
- Interrompeste com Ctrl+C: o `trap` repõe o que foi parado. Confirma com `bash infra/deploy/cluster.sh status`.
- O gerador de carga cria uma conta `loadgen-demo@fieldnote.test` e um estudo `Load test ...` por execução, que ficam no portal e na auditoria. Não corras o `falhas.sh` depois do reset de 17/12 se quiseres os dados limpos na manhã da defesa (secção 4.2 do guia); ensaia antes.
