"""Object storage: signed upload and download URLs and existence checks.

The API talks to Garage on its internal endpoint to check that an object exists. URLs handed to a
client must point at the gateway that client can reach: `settings.media_public_endpoint` for phones
and `settings.media_dashboard_endpoint` for the researcher's browser. When the cluster has more than
one gateway, the `*_endpoints` allow-lists let a URL follow the gateway the request came through.
"""

import uuid
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from urllib.parse import urlsplit

import boto3
from botocore.client import BaseClient
from botocore.config import Config
from botocore.exceptions import ClientError
from starlette.requests import Request

from app.config import settings

UPLOAD_URL_TTL_SECONDS = 10 * 60
DOWNLOAD_URL_TTL_SECONDS = 10 * 60
DOWNLOAD_CHUNK_BYTES = 1024 * 1024
OBJECT_KEY_PREFIX = "entries"
FIELD_NOTE_KEY_PREFIX = "field-notes"
DIARY_KEY_PREFIX = "diary"
# The media worker writes the JPEG preview next to the original (media_worker/storage.py).
THUMBNAIL_SUFFIX = ".thumb.jpg"
_NOT_FOUND_CODES = frozenset({"404", "NoSuchKey", "NoSuchObject", "NotFound"})


class StorageDeleteError(RuntimeError):
    """Raised when object storage reports per-key errors during a bulk delete."""

    def __init__(self, keys: list[str], *, deleted: int = 0) -> None:
        self.keys = tuple(keys)
        self.deleted = deleted
        super().__init__(f"Failed to delete {len(self.keys)} object(s) from object storage.")


def public_endpoint() -> str:
    """Base S3 gateway URL reachable from the mobile app."""
    return settings.media_public_endpoint.rstrip("/")


def dashboard_endpoint() -> str:
    """Base S3 gateway URL reachable from the researcher dashboard."""
    return settings.media_dashboard_endpoint.rstrip("/")


_DEFAULT_PORTS = {"http": 80, "https": 443}


def _parse_origin(value: str) -> tuple[str, str, int] | None:
    """Split an origin into (scheme, host, effective port), or None when it is not http(s)."""
    try:
        parts = urlsplit(value.strip())
        host, port = parts.hostname, parts.port
    except ValueError:
        return None
    scheme = parts.scheme.lower()
    if scheme not in _DEFAULT_PORTS or not host:
        return None
    return scheme, host.lower(), port or _DEFAULT_PORTS[scheme]


def _origin_text(scheme: str, host: str, port: int) -> str:
    host = f"[{host}]" if ":" in host else host
    # The default port is left out, like a browser does.
    return f"{scheme}://{host}" if port == _DEFAULT_PORTS[scheme] else f"{scheme}://{host}:{port}"


def pick_endpoint(request: Request | None, default: str, allowed: str) -> str:
    """Return the gateway origin a URL should be signed for.

    The gateways sit behind Traefik, which writes X-Forwarded-Host (and keeps Host), so those say
    which gateway the client used. The value is only a key: it has to match an origin of the
    comma-separated ``allowed`` list (or the default), and what comes back is always that
    configured origin, never the header text. The scheme in the request is not compared because
    the gateways end TLS before Traefik, so the proto header says "http". If two entries share a
    host, X-Forwarded-Proto breaks the tie. Anything else falls back to ``default``.
    """
    default = default.rstrip("/")
    if request is None:
        return default
    header = request.headers.get("x-forwarded-host") or request.headers.get("host") or ""
    # A chain of proxies writes "client-facing, inner, ..."; the first one is what the client used.
    try:
        seen = urlsplit("//" + header.split(",")[0].strip())
        host, port = seen.hostname, seen.port
    except ValueError:
        return default
    if not host:
        return default
    candidates = []
    for entry in [default, *allowed.split(",")]:
        origin = _parse_origin(entry)
        if origin is None or origin[1] != host.lower():
            continue
        # A host header without a port means the default port of the scheme.
        if origin[2] == (port or _DEFAULT_PORTS[origin[0]]):
            candidates.append(origin)
    if not candidates:
        return default
    proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    chosen = next((c for c in candidates if c[0] == proto), candidates[0])
    return _origin_text(*chosen)


def upload_endpoint_for(request: Request) -> str:
    """Gateway origin for a phone upload ticket (FastAPI dependency)."""
    return pick_endpoint(request, settings.media_public_endpoint, settings.media_public_endpoints)


def dashboard_endpoint_for(request: Request) -> str:
    """Gateway origin for the browser: read URLs and field-note uploads (FastAPI dependency)."""
    return pick_endpoint(
        request, settings.media_dashboard_endpoint, settings.media_dashboard_endpoints
    )


def upload_object_key(
    participant_id: uuid.UUID, entry_id: uuid.UUID, media_object_id: uuid.UUID
) -> str:
    """Object key under entries/<participant>/<entry>/<media> so erasure can purge by prefix."""
    return f"{OBJECT_KEY_PREFIX}/{participant_id}/{entry_id}/{media_object_id}"


def upload_object_prefix(participant_id: uuid.UUID, entry_id: uuid.UUID) -> str:
    """Key prefix used to verify an entry media upload belongs to that participant and entry."""
    return f"{OBJECT_KEY_PREFIX}/{participant_id}/{entry_id}/"


def field_note_object_key(owner_id: uuid.UUID, note_id: uuid.UUID, media_id: uuid.UUID) -> str:
    """Object key for researcher field-note attachments, kept separate from entry uploads."""
    return f"{FIELD_NOTE_KEY_PREFIX}/{owner_id}/{note_id}/{media_id}"


def field_note_object_prefix(owner_id: uuid.UUID, note_id: uuid.UUID) -> str:
    """Key prefix used to enforce field-note ownership on uploaded media."""
    return f"{FIELD_NOTE_KEY_PREFIX}/{owner_id}/{note_id}/"


def diary_object_key(study_id: uuid.UUID, note_id: uuid.UUID, media_id: uuid.UUID) -> str:
    """Object key for team diary attachments, scoped by study and note."""
    return f"{DIARY_KEY_PREFIX}/{study_id}/{note_id}/{media_id}"


def diary_object_prefix(study_id: uuid.UUID, note_id: uuid.UUID) -> str:
    """Key prefix used to enforce study and note ownership on team diary media."""
    return f"{DIARY_KEY_PREFIX}/{study_id}/{note_id}/"


@lru_cache(maxsize=8)
def _client(endpoint: str) -> BaseClient:
    # One boto3 client per endpoint (internal and gateways); Garage needs path-style addressing.
    return boto3.client(
        "s3",
        endpoint_url=endpoint,
        region_name=settings.s3_region,
        aws_access_key_id=settings.s3_access_key,
        aws_secret_access_key=settings.s3_secret_key,
        config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
    )


def presign_put(
    object_key: str,
    mime_type: str,
    size_bytes: int,
    *,
    endpoint: str | None = None,
) -> tuple[str, datetime]:
    """Return a PUT URL valid for ten minutes and the moment it expires.

    The content type and the exact length are signed into the URL, so object storage refuses a
    file that is larger than the size the app declared or of another type.
    """
    url = _client(endpoint or public_endpoint()).generate_presigned_url(
        "put_object",
        Params={
            "Bucket": settings.s3_bucket,
            "Key": object_key,
            "ContentType": mime_type,
            "ContentLength": size_bytes,
        },
        ExpiresIn=UPLOAD_URL_TTL_SECONDS,
    )
    return url, datetime.now(UTC) + timedelta(seconds=UPLOAD_URL_TTL_SECONDS)


def presign_get(object_key: str, *, endpoint: str | None = None) -> tuple[str, datetime]:
    """Return a GET URL valid for ten minutes and the moment it stops working.

    Researchers open it in a browser, so it is signed on the dashboard gateway (or the one passed
    as ``endpoint``), path style, under ``/media/<key>`` exactly like an upload URL.
    """
    url = _client(endpoint or dashboard_endpoint()).generate_presigned_url(
        "get_object",
        Params={"Bucket": settings.s3_bucket, "Key": object_key},
        ExpiresIn=DOWNLOAD_URL_TTL_SECONDS,
    )
    return url, datetime.now(UTC) + timedelta(seconds=DOWNLOAD_URL_TTL_SECONDS)


def object_exists(object_key: str) -> bool:
    """Ask object storage whether the upload arrived, without downloading it."""
    try:
        _client(settings.s3_endpoint).head_object(Bucket=settings.s3_bucket, Key=object_key)
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") in _NOT_FOUND_CODES:
            return False
        raise
    return True


def open_object(object_key: str):
    """Open a stored object as a streaming body.

    The caller reads it in chunks and closes it. The export uses this to write a large media file
    into the zip without loading it into memory.
    """
    response = _client(settings.s3_endpoint).get_object(Bucket=settings.s3_bucket, Key=object_key)
    return response["Body"]


def delete_object(object_key: str) -> None:
    """Delete one object, treating an already-missing key as successfully removed."""
    try:
        _client(settings.s3_endpoint).delete_object(Bucket=settings.s3_bucket, Key=object_key)
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") not in _NOT_FOUND_CODES:
            raise


def delete_participant_objects(participant_id: uuid.UUID) -> int:
    """Delete every object stored for one participant and return how many were deleted.

    The participant id is the first segment of every key, so a prefix delete also removes an
    upload that never got a database row. Deleting a prefix that holds no object is not an error,
    which makes a retried erasure safe. Per-key errors reported by S3 are collected across every
    page and raised at the end so all reachable pages are still attempted while the caller keeps
    the pending retry marker.
    """
    client = _client(settings.s3_endpoint)
    prefix = f"{OBJECT_KEY_PREFIX}/{participant_id}/"
    deleted = 0
    failed_keys: list[str] = []
    paginator = client.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=settings.s3_bucket, Prefix=prefix):
        objects = [{"Key": item["Key"]} for item in page.get("Contents", [])]
        if not objects:
            continue
        response = client.delete_objects(
            Bucket=settings.s3_bucket,
            Delete={"Objects": objects, "Quiet": True},
        )
        errors = response.get("Errors") or []
        failed_keys.extend(str(error.get("Key") or "") for error in errors)
        # Quiet=True omits the Deleted list and only returns Errors, so subtract failed keys.
        deleted += max(len(objects) - len(errors), 0)
    if failed_keys:
        raise StorageDeleteError(failed_keys, deleted=deleted)
    return deleted
