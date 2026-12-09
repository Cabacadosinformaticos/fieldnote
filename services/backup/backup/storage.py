"""Object storage access for media and backup archives."""

from __future__ import annotations

import json
import logging
import urllib.error
import urllib.request
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, BinaryIO

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from backup.config import Settings
from backup.errors import BackupError, ObjectMissingError

logger = logging.getLogger(__name__)

ADMIN_TIMEOUT_SECONDS = 10
LIST_PAGE_SIZE = 1000
ARCHIVE_PREFIX = "fieldnote-"
ARCHIVE_SUFFIX = ".fnb"
# Garage and boto3 disagree on whether 404 comes back as "404" or "NoSuchKey".
NOT_FOUND_CODES = frozenset({"404", "NoSuchKey", "NotFound"})
PRECONDITION_FAILED_CODES = frozenset({"412", "PreconditionFailed"})


@dataclass(frozen=True)
class ObjectInfo:
    """Summary of one S3 object returned while walking the media bucket."""

    key: str
    size: int
    etag: str | None = None


def is_archive_key(key: str) -> bool:
    """Match only top-level ``fieldnote-*.fnb`` objects so unrelated bucket keys are untouched."""
    return (
        key.startswith(ARCHIVE_PREFIX)
        and key.endswith(ARCHIVE_SUFFIX)
        and "/" not in key
        and len(key) > len(ARCHIVE_PREFIX) + len(ARCHIVE_SUFFIX)
    )


def _client_config() -> Config:
    # Garage expects path-style addressing rather than virtual-hosted bucket subdomains.
    return Config(
        signature_version="s3v4",
        s3={"addressing_style": "path"},
        retries={"max_attempts": 3, "mode": "standard"},
        connect_timeout=5,
        read_timeout=120,
    )


class ObjectStorage:
    """S3 and Garage admin wrapper for media streaming, archive uploads and pruning."""

    def __init__(self, settings: Settings, client: Any | None = None) -> None:
        self._settings = settings
        self._client = client or boto3.client(
            "s3",
            endpoint_url=settings.s3_endpoint,
            region_name=settings.s3_region,
            aws_access_key_id=settings.s3_access_key,
            aws_secret_access_key=settings.s3_secret_key,
            config=_client_config(),
        )

    def ensure_backups_bucket(self) -> None:
        """Ensure the configured backups bucket exists and is writable."""
        self.ensure_bucket(self._settings.backups_bucket)

    def ensure_bucket(self, bucket: str) -> None:
        """Create ``bucket`` via Garage admin API when configured, or fall back to S3 API."""
        admin_endpoint = self._settings.garage_admin_endpoint
        admin_token = self._settings.garage_admin_token
        if admin_endpoint and admin_token:
            # Garage does not allow S3 CreateBucket without admin privileges, so use v2 admin.
            bucket_id = self._admin_find_or_create(bucket, admin_endpoint, admin_token)
            self._admin_allow_key(bucket_id, admin_endpoint, admin_token)
            return
        try:
            self._client.head_bucket(Bucket=bucket)
        except ClientError as exc:
            if _error_code(exc) not in {"404", "NoSuchBucket", "NotFound"}:
                raise BackupError(f"cannot check bucket {bucket!r}: {exc}") from exc
            try:
                self._client.create_bucket(Bucket=bucket)
            except (BotoCoreError, ClientError) as create_exc:
                raise BackupError(
                    f"cannot create bucket {bucket!r}: {create_exc}; "
                    "set FIELDNOTE_GARAGE_ADMIN_ENDPOINT and FIELDNOTE_GARAGE_ADMIN_TOKEN"
                ) from create_exc

    def media_objects(self, skip_prefixes: Iterable[str]) -> Iterator[ObjectInfo]:
        """Yield media objects except those under any erased/pending prefix."""
        prefixes = tuple(skip_prefixes)
        paginator = self._client.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=self._settings.s3_bucket):
            for item in page.get("Contents", []):
                key = item["Key"]
                if prefixes and key.startswith(prefixes):
                    continue
                etag = item.get("ETag")
                yield ObjectInfo(
                    key=key,
                    size=int(item["Size"]),
                    etag=str(etag) if etag is not None else None,
                )

    def count_media(self, skip_prefixes: Iterable[str]) -> int:
        """Count non-skipped objects in the media bucket."""
        return sum(1 for _ in self.media_objects(skip_prefixes))

    @contextmanager
    def open_media(
        self,
        key: str,
        *,
        etag: str | None = None,
    ) -> Iterator[tuple[BinaryIO, str, int]]:
        """Stream a media object as ``(body, content_type, size)`` and close the socket after."""
        response = self._get_media_object(key, etag=etag)
        body = response["Body"]
        content_type = str(response.get("ContentType") or "application/octet-stream")
        size = int(response["ContentLength"])
        try:
            yield body, content_type, size
        finally:
            body.close()

    def _get_media_object(self, key: str, *, etag: str | None = None) -> dict[str, Any]:
        """Fetch an object from S3, pinning ``IfMatch`` to the listed ETag on the first try."""
        params: dict[str, Any] = {"Bucket": self._settings.s3_bucket, "Key": key}
        if etag:
            params["IfMatch"] = etag

        # Allow one retry on PreconditionFailed (the worker rewrote the object between listing and
        # reading, so drop IfMatch) or on a transient S3 read error.
        for attempt in range(2):
            try:
                return self._client.get_object(**params)
            except ClientError as exc:
                code = _error_code(exc)
                if code in NOT_FOUND_CODES:
                    raise ObjectMissingError(
                        f"media object {key!r} does not exist anymore"
                    ) from exc
                if code in PRECONDITION_FAILED_CODES and "IfMatch" in params and attempt == 0:
                    logger.info(
                        "media object %r changed since listing; re-reading without IfMatch",
                        key,
                    )
                    params.pop("IfMatch", None)
                    continue
                if attempt == 0:
                    logger.warning(
                        "transient error reading media object %r (%s); retrying once",
                        key,
                        code or exc,
                    )
                    continue
                raise BackupError(f"cannot read media object {key!r}: {exc}") from exc
            except BotoCoreError as exc:
                if attempt == 0:
                    logger.warning(
                        "transient error reading media object %r (%s); retrying once",
                        key,
                        exc,
                    )
                    continue
                raise BackupError(f"cannot read media object {key!r}: {exc}") from exc

        raise BackupError(f"cannot read media object {key!r}")

    def upload_archive(self, path: Path, key: str) -> None:
        """Upload an encrypted ``.fnb`` archive to the backups bucket."""
        try:
            self._client.upload_file(str(path), self._settings.backups_bucket, key)
        except (BotoCoreError, ClientError) as exc:
            raise BackupError(f"cannot upload archive {key!r}: {exc}") from exc

    def download_archive(self, key: str, path: Path) -> None:
        """Download an archive from the backups bucket to ``path``."""
        try:
            self._client.download_file(self._settings.backups_bucket, key, str(path))
        except (BotoCoreError, ClientError) as exc:
            raise BackupError(f"cannot download archive {key!r}: {exc}") from exc

    def prune_archives(self, cutoff: datetime) -> int:
        """Delete backup archives strictly older than ``cutoff``."""
        deleted = 0
        paginator = self._client.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=self._settings.backups_bucket):
            for item in page.get("Contents", []):
                key = str(item.get("Key", ""))
                if not is_archive_key(key):
                    continue
                modified = item.get("LastModified")
                if modified is None:
                    logger.warning("keeping archive %r during prune: missing LastModified", key)
                    continue
                # Strict '<' so an archive sitting right on the boundary stays until next run.
                if not (modified < cutoff):
                    continue
                try:
                    self._client.delete_object(Bucket=self._settings.backups_bucket, Key=key)
                except (BotoCoreError, ClientError) as exc:
                    raise BackupError(f"cannot prune archive {key!r}: {exc}") from exc
                deleted += 1
        return deleted

    def upload_restored(self, path: Path, key: str, content_type: str) -> None:
        """Upload one extracted media file back to the media bucket."""
        try:
            self._client.upload_file(
                str(path),
                self._settings.s3_bucket,
                key,
                ExtraArgs={"ContentType": content_type},
            )
        except (BotoCoreError, ClientError) as exc:
            raise BackupError(f"cannot restore media object {key!r}: {exc}") from exc

    def _admin_find_or_create(self, bucket: str, endpoint: str, token: str) -> str:
        """Look up a bucket ID by global alias or create it via Garage's admin API."""
        for item in self._admin_request("GET", endpoint, token, "/v2/ListBuckets"):
            if bucket in item.get("globalAliases", []):
                return str(item["id"])

        try:
            created = self._admin_request(
                "POST",
                endpoint,
                token,
                "/v2/CreateBucket",
                {"globalAlias": bucket},
            )
            return str(created["id"])
        except BackupError as exc:
            # A concurrent run may have created it between the list and the create.
            for item in self._admin_request("GET", endpoint, token, "/v2/ListBuckets"):
                if bucket in item.get("globalAliases", []):
                    return str(item["id"])
            raise exc

    def _admin_allow_key(self, bucket_id: str, endpoint: str, token: str) -> None:
        """Grant our S3 access key read/write/owner permissions on ``bucket_id``."""
        if not self._settings.s3_access_key:
            raise BackupError("FIELDNOTE_S3_ACCESS_KEY is required for the backups bucket")
        self._admin_request(
            "POST",
            endpoint,
            token,
            "/v2/AllowBucketKey",
            {
                "bucketId": bucket_id,
                "accessKeyId": self._settings.s3_access_key,
                "permissions": {"read": True, "write": True, "owner": True},
            },
        )

    def _admin_request(
        self,
        method: str,
        endpoint: str,
        token: str,
        path: str,
        payload: dict[str, Any] | None = None,
    ) -> Any:
        """Send a JSON request to Garage's v2 admin API using a bearer token."""
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        request = urllib.request.Request(
            endpoint.rstrip("/") + path,
            data=data,
            method=method,
            headers={
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=ADMIN_TIMEOUT_SECONDS) as response:
                return json.load(response)
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")
            raise BackupError(f"Garage admin API {path} failed: {exc.code} {detail}") from exc
        except (OSError, ValueError) as exc:
            raise BackupError(f"Garage admin API {path} failed: {exc}") from exc


def _error_code(exc: ClientError) -> str:
    """Extract S3 error code string safely from botocore's response dict."""
    return str(exc.response.get("Error", {}).get("Code", ""))
