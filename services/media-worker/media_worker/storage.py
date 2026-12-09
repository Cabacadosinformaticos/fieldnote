"""Small S3 wrapper for the objects the media worker reads and writes."""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from s3transfer.exceptions import (
    RetriesExceededError,
    S3DownloadFailedError,
    S3UploadFailedError,
)

if TYPE_CHECKING:
    from media_worker.config import Settings

SOURCE_FILE_NAME = "source"
THUMBNAIL_SUFFIX = ".thumb.jpg"
PROCESSED_METADATA_KEY = "processed"
PROCESSED_METADATA_VALUE = "1"
NOT_FOUND_CODES = frozenset({"404", "NoSuchKey", "NotFound"})


class StorageError(RuntimeError):
    """A temporary failure talking to object storage; the job can be retried."""


class ObjectNotFoundError(StorageError):
    """The source object does not exist; retrying will not help."""


def thumbnail_key(object_key: str) -> str:
    """Derive the companion thumbnail S3 key from a media object key."""
    return f"{object_key}{THUMBNAIL_SUFFIX}"


class ObjectStorage:
    """Boto3 S3 client wrapper mapping Garage/S3 errors into transient vs missing exceptions."""

    def __init__(self, settings: Settings, client: Any | None = None) -> None:
        self._bucket = settings.s3_bucket
        self._client = client or boto3.client(
            "s3",
            endpoint_url=settings.s3_endpoint,
            aws_access_key_id=settings.s3_access_key,
            aws_secret_access_key=settings.s3_secret_key,
            region_name=settings.s3_region,
            config=Config(
                signature_version="s3v4",
                # Path-style addressing is required by Garage in local/staging stacks.
                s3={"addressing_style": "path"},
                retries={"max_attempts": 3, "mode": "standard"},
                connect_timeout=5,
                read_timeout=60,
            ),
        )

    def head_metadata(self, object_key: str) -> dict[str, str]:
        """Return lowercased S3 user metadata for ``object_key``, or raise ObjectNotFoundError."""
        try:
            response = self._client.head_object(Bucket=self._bucket, Key=object_key)
        except ClientError as exc:
            code = _error_code(exc)
            if code in NOT_FOUND_CODES:
                raise ObjectNotFoundError(f"object {object_key!r} does not exist") from exc
            raise StorageError(f"could not inspect {object_key!r}: {code or exc}") from exc
        except BotoCoreError as exc:
            raise StorageError(f"could not inspect {object_key!r}: {exc}") from exc
        raw = response.get("Metadata") or {}
        # S3 normalises user metadata keys to lowercase; do the same here for fakes and consistency.
        return {str(key).lower(): str(value) for key, value in raw.items()}

    def exists(self, object_key: str) -> bool:
        """Check whether ``object_key`` exists in the media bucket."""
        try:
            self._client.head_object(Bucket=self._bucket, Key=object_key)
        except ClientError as exc:
            if _error_code(exc) in NOT_FOUND_CODES:
                return False
            raise StorageError(
                f"could not check {object_key!r}: {_error_code(exc) or exc}"
            ) from exc
        except BotoCoreError as exc:
            raise StorageError(f"could not check {object_key!r}: {exc}") from exc
        return True

    def download(self, object_key: str, directory: Path) -> Path:
        """Download ``object_key`` to ``directory/source`` and return its local path."""
        directory = Path(directory)
        directory.mkdir(parents=True, exist_ok=True)
        target = directory / SOURCE_FILE_NAME
        try:
            self._client.download_file(self._bucket, object_key, str(target))
        except ClientError as exc:
            code = _error_code(exc)
            if code in NOT_FOUND_CODES:
                raise ObjectNotFoundError(f"object {object_key!r} does not exist") from exc
            raise StorageError(f"could not download {object_key!r}: {code or exc}") from exc
        except (BotoCoreError, RetriesExceededError, S3DownloadFailedError) as exc:
            raise StorageError(f"could not download {object_key!r}: {exc}") from exc
        return target

    def upload(
        self,
        path: Path,
        object_key: str,
        content_type: str,
        *,
        metadata: dict[str, str] | None = None,
    ) -> None:
        """Upload ``path`` to ``object_key`` with ContentType and optional user metadata."""
        extra_args: dict[str, Any] = {"ContentType": content_type}
        if metadata:
            extra_args["Metadata"] = dict(metadata)
        try:
            self._client.upload_file(
                str(path),
                self._bucket,
                object_key,
                ExtraArgs=extra_args,
            )
        except ClientError as exc:
            code = _error_code(exc)
            raise StorageError(f"could not upload {object_key!r}: {code or exc}") from exc
        except (BotoCoreError, RetriesExceededError, S3UploadFailedError) as exc:
            raise StorageError(f"could not upload {object_key!r}: {exc}") from exc

    def delete(self, object_key: str) -> None:
        """Delete ``object_key``, treating an already-missing object as success."""
        try:
            self._client.delete_object(Bucket=self._bucket, Key=object_key)
        except ClientError as exc:
            code = _error_code(exc)
            if code in NOT_FOUND_CODES:
                return
            raise StorageError(f"could not delete {object_key!r}: {code or exc}") from exc
        except BotoCoreError as exc:
            raise StorageError(f"could not delete {object_key!r}: {exc}") from exc


def _error_code(exc: ClientError) -> str:
    """Extract S3 error code string safely from botocore's response dict."""
    return str(exc.response.get("Error", {}).get("Code", ""))
