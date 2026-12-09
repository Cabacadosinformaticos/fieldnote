# Off-host backup pull

Run this on the second server, not on the Fieldnote cluster. It pulls encrypted
`fieldnote-*.fnb` archives from Garage over its S3 API, checks their format
headers, then removes local archives outside the retention window. The RSA
private key is not needed here.

## Encryption key

Generate the pair on a trusted machine that is not part of the cluster. Keep
the private key protected there (or on a separate recovery machine), and copy
only the public key to `infra/deploy/secrets/backup_public.pem` on the cluster:

```sh
umask 077
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -out backup_private.pem
openssl pkey -in backup_private.pem -pubout -out backup_public.pem
```

The private key must never be copied to the cluster or the backup container.
The deployment mounts only `backup_public.pem`; anyone holding the private key
can restore the archives.

## Garage read-only access

Create a dedicated Garage key, then grant it read access only to the backups
bucket. Use the displayed access key and secret key in the off-host env file:

```sh
garage key create fieldnote-offsite
garage bucket allow --read --key <key-id> backups
```

Copy `env.example` to a protected file on the off-host machine, fill in the
Garage endpoint and credentials, then restrict access to that file:

```sh
install -m 600 env.example /etc/fieldnote-backup-offsite.env
```

`FN_OFFSITE_DIR` is the local archive directory. `FN_OFFSITE_KEEP_DAYS`
defaults to 30. The pull uses rclone's S3-compatible `Other` provider with
path-style requests for Garage.

## Schedule

Install rclone and Python 3 on the off-host machine. This cron entry sources
the protected environment and appends the single-line run summary:

```cron
15 3 * * * set -a; . /etc/fieldnote-backup-offsite.env; set +a; bash /opt/fieldnote/infra/backup-offsite/pull-backups.sh >> /var/log/fieldnote-backup-offsite.log 2>&1
```

## Restore drill

Choose one pulled archive and copy it to a clean recovery environment with the
Fieldnote backup package and access to an empty target database and bucket.
Keep the private key on this recovery machine, then run:

```sh
python -m backup restore /restore/fieldnote-<timestamp>-<suffix>.fnb \
  --private-key /secure/backup_private.pem
```

Confirm the restore reports the expected entry, media-record and bucket-object
counts. Do not copy the private key back to the cluster after the drill.
