#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

: "${FN_OFFSITE_S3_ENDPOINT:?set FN_OFFSITE_S3_ENDPOINT}"
: "${FN_OFFSITE_S3_ACCESS_KEY:?set FN_OFFSITE_S3_ACCESS_KEY}"
: "${FN_OFFSITE_S3_SECRET_KEY:?set FN_OFFSITE_S3_SECRET_KEY}"
: "${FN_OFFSITE_DIR:?set FN_OFFSITE_DIR}"
FN_OFFSITE_BUCKET="${FN_OFFSITE_BUCKET:-backups}"
FN_OFFSITE_KEEP_DAYS="${FN_OFFSITE_KEEP_DAYS:-30}"

if [[ ! "$FN_OFFSITE_KEEP_DAYS" =~ ^[1-9][0-9]*$ ]]; then
    printf 'FN_OFFSITE_KEEP_DAYS must be a positive integer\n' >&2
    exit 2
fi

mkdir -p -- "$FN_OFFSITE_DIR"

# Keep credentials in rclone's environment config instead of its command line.
export RCLONE_CONFIG_OFFSITE_TYPE=s3
export RCLONE_CONFIG_OFFSITE_PROVIDER=Other
export RCLONE_CONFIG_OFFSITE_ENV_AUTH=false
export RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID="$FN_OFFSITE_S3_ACCESS_KEY"
export RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY="$FN_OFFSITE_S3_SECRET_KEY"
export RCLONE_CONFIG_OFFSITE_ENDPOINT="$FN_OFFSITE_S3_ENDPOINT"
export RCLONE_CONFIG_OFFSITE_REGION=garage
export RCLONE_CONFIG_OFFSITE_FORCE_PATH_STYLE=true

rclone copy "offsite:${FN_OFFSITE_BUCKET}" "$FN_OFFSITE_DIR" \
    --include 'fieldnote-*.fnb'

mapfile -d '' -t expired_archives < <(
    find "$FN_OFFSITE_DIR" -type f -name 'fieldnote-*.fnb' \
        -mtime "+$((FN_OFFSITE_KEEP_DAYS - 1))" -print0
)
for archive in "${expired_archives[@]}"; do
    rm -- "$archive"
done

mapfile -d '' -t archives < <(
    find "$FN_OFFSITE_DIR" -type f -name 'fieldnote-*.fnb' -print0
)
for archive in "${archives[@]}"; do
    python3 "$SCRIPT_DIR/check-header.py" "$archive" >/dev/null
done

printf 'offsite backup: checked=%d pruned=%d bucket=%s\n' \
    "${#archives[@]}" "${#expired_archives[@]}" "$FN_OFFSITE_BUCKET"
