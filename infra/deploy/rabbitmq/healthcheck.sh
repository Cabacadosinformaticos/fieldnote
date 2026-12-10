#!/bin/sh
# A member is healthy when it answers and, on the follower members, when the
# whole cluster is visible. The followers only start after rabbitmq1 is up, and
# waiting for the third node here makes `compose up --wait` wait for the
# cluster instead of for three isolated brokers.
set -eu

# Local broker ping must pass on every node first.
rabbitmq-diagnostics -q ping

# Followers set RABBITMQ_REQUIRE_FULL_CLUSTER=1 in single-host cluster mode so dependents wait for 3/3.
if [ "${RABBITMQ_REQUIRE_FULL_CLUSTER:-0}" = "1" ]; then
    running=$(rabbitmqctl cluster_status --formatter json \
        | grep -o '"running_nodes":\[[^]]*\]' \
        | grep -o 'rabbit@' \
        | wc -l)
    [ "$running" -ge 3 ]
fi
