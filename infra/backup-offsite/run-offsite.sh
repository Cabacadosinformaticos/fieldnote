#!/usr/bin/env bash
# Cron entry point on fieldnote-offsite: tunnel to node 1's Traefik, pull, close the tunnel.
set -euo pipefail
set -a; . /root/.fieldnote/offsite.env; set +a
ssh -i /root/.ssh/id_offsite -o BatchMode=yes -o ExitOnForwardFailure=yes -N \
    -L 8090:127.0.0.1:8090 fnoffsite@192.168.1.26 &
tunnel=$!
trap 'kill $tunnel 2>/dev/null || true' EXIT
for _ in $(seq 20); do (echo > /dev/tcp/127.0.0.1/8090) 2>/dev/null && break; sleep 0.5; done
/opt/fieldnote-offsite/pull-backups.sh
