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
defaults to 7, the erasure window (NFR-13): an erased participant's data must not
survive in any copy for longer than that. The pull uses rclone's S3-compatible `Other` provider with
path-style requests for Garage.

## How it reaches Garage

Garage has no port on the LAN, and Traefik only listens on each node's loopback
(`127.0.0.1:8090`). `run-offsite.sh` opens an SSH tunnel to that port as a user
whose key can do nothing else (`authorized_keys` on node 1:
`restrict,port-forwarding,permitopen="127.0.0.1:8090",command="/bin/false"`),
runs the pull against `http://127.0.0.1:8090` and closes the tunnel. Traefik's
`backups` router accepts only traffic that came in through the published port
(`172.18.0.0/16`, docker_gwbridge); a request through the public gateways
reaches Traefik over the overlay and gets 403 before Garage sees it.

What runs today: container `fieldnote-offsite` (CT 320, 192.168.1.29) on the
group's second server, 512 MiB, archives on a separate 20 GiB volume at
`/srv/backups`, env in `/root/.fieldnote/offsite.env`. This container is also
the recovery machine: the private key was generated there and never left it.

## Schedule

Install rclone and Python 3 on the off-host machine. This cron entry sources
the protected environment and appends the single-line run summary:

```cron
20 */6 * * * root /opt/fieldnote-offsite/run-offsite.sh >> /var/log/fieldnote-offsite.log 2>&1
```

Without the tunnel (a machine that can reach the S3 endpoint directly), source
the env file and call `pull-backups.sh` instead.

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
