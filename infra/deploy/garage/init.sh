#!/bin/sh
# Idempotent bootstrap of the single-node Garage cluster: layout, bucket, key.
set -eu

# Wait up to 60s for the single-node Garage daemon to open its admin RPC socket.
attempts=0
until garage layout show >/dev/null 2>&1; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 60 ]; then
        echo "Garage admin API did not become reachable" >&2
        exit 1
    fi
    sleep 1
done

# garage layout show prints 16-char short node IDs; match on that so re-runs are no-ops.
node_id="$(garage node id -q | cut -d@ -f1)"
short_id="$(printf '%s' "$node_id" | cut -c1-16)"

if ! garage layout show | grep -q "$short_id"; then
    garage layout assign -z dc1 -c 1G "$node_id"
    garage layout apply --version 1
fi

# Create the media bucket and import the dev S3 credentials if absent.
if ! garage bucket info "$GARAGE_BUCKET" >/dev/null 2>&1; then
    garage bucket create "$GARAGE_BUCKET"
fi

# Skip the header line from `garage key list` and match the exact key ID.
if ! garage key list | awk 'NR > 1 { print $1 }' | grep -qx "$GARAGE_ACCESS_KEY"; then
    garage key import --yes -n dev "$GARAGE_ACCESS_KEY" "$GARAGE_SECRET_KEY"
fi

# Grant read/write on the bucket (safe to re-run even if already granted).
garage bucket allow --read --write "$GARAGE_BUCKET" --key "$GARAGE_ACCESS_KEY"
