"""Export of a study as a streamed zip: CSV tables, processed media files and a README.

An export with no options carries no identity, no location and no media file (FR-65). Identity
is an explicit option that only the study owner or an administrator may choose, and the router
records every export and its options in the audit log.

The zip is streamed straight into the HTTP response through an unseekable sink (data descriptors,
no full-size temporary file on disk). Media objects are read from object storage in chunks and
stored without recompression (ZIP_STORED), while CSVs and README use DEFLATE. Only processed
objects are offered: the media worker replaces the original with a copy without metadata, and a
file still processing may carry GPS coordinates.
"""

import csv
import io
import mimetypes
import uuid
import zipfile
from collections import defaultdict
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import jwt
from botocore.exceptions import ClientError
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.errors import ApiError
from app.models import (
    Activity,
    AuditLog,
    Entry,
    MediaObject,
    Participant,
    Prompt,
    Study,
    UserAccount,
)
from app.models.enums import EntryType, MediaStatus
from app.schemas.export import ExportTicketRequest
from app.services import storage
from app.services.entries_read import (
    _tags_by_entry,
    entry_conditions,
    identity_rows,
    scale_labels,
    study_answer_rows,
)

ENTRY_HEADERS = [
    "entry_id",
    "participant_alias",
    "activity_id",
    "activity",
    "prompt_id",
    "prompt_plan_date",
    "prompt_occurrence",
    "prompt_scheduled_at",
    "entry_type",
    "content",
    "recorded_at",
    "received_at",
    "from_gallery",
    "captured_at",
    "scale_type",
    "scale_points",
    "scale_label_start",
    "scale_label_middle",
    "scale_label_end",
    "scale_labels",
    "scale_value",
    "tags",
]

EXPORT_TICKET_TTL_SECONDS = 60
_EXPORT_TICKET_ISSUER = "fieldnote-api"

ANSWER_HEADERS = ["participant_alias", "question", "kind", "answer"]
UNAVAILABLE_HEADERS = ["entry_id", "media_id", "tipo", "motivo"]
ROUTE_HEADERS = ["entry_id", "seq", "lat", "lon", "t", "acc_m"]

MEDIA_ENTRY_TYPES = (EntryType.PHOTO, EntryType.AUDIO, EntryType.VIDEO, EntryType.DRAWING)
MEDIA_FOLDERS = {
    EntryType.PHOTO: "photo",
    EntryType.AUDIO: "audio",
    EntryType.VIDEO: "video",
    EntryType.DRAWING: "drawing",
}
MEDIA_EXTENSIONS = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/heic": ".heic",
    "image/heif": ".heif",
    "audio/mp4": ".m4a",
    "audio/mpeg": ".mp3",
    "audio/aac": ".aac",
    "audio/amr": ".amr",
    "audio/3gpp": ".3gp",
    "audio/ogg": ".ogg",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/webm": ".weba",
    "video/mp4": ".mp4",
    "video/quicktime": ".mov",
    "video/webm": ".webm",
    "video/3gpp": ".3gp",
}
_NOT_FOUND_CODES = frozenset({"404", "NoSuchKey", "NotFound"})
# Leading characters that spreadsheets interpret as formulas (CSV formula injection, BK-012).
_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")

# Portuguese headers/reasons here because the unavailable-media CSV is rendered directly in PT.
REASON_PROCESSING = "em processamento"
REASON_FAILED = "falhou"
REASON_MISSING = "ficheiro em falta"

CSV_README = """entries.csv holds one row per entry. Scale answers are ordinal: scale_value is a
code for a ranked answer (the position on the scale or 0 to 100 on a slider), not a measurement.
This export computes no mean or other statistic, so the analyst chooses the analysis. The scale
columns keep the type, the number of points and the labels exactly as the participant saw them.
tags lists the entry's tag names separated by semicolons (;).
from_gallery is true when a photo or video was selected from the device gallery; captured_at
contains its original capture time when available, while recorded_at is when it was saved.
Weather columns are included only with the location option and describe conditions at the
rounded location when the entry was saved.

study_answers.csv holds one row per answer to a study question, linked to the participant alias
only.

Text cells starting with =, +, -, @, tab or carriage return are prefixed with ' so spreadsheet
software does not run them as formulas."""

MEDIA_README = """media/<type>/ (photo, audio, video or drawing) holds one file per processed media
object, named after its entry id. media_file in entries.csv repeats the path of each file.
media/indisponiveis.csv lists the files that are still processing, failed or missing from storage,
with the reason."""

SAFE_README = """An export with no options contains no identity, no location and no media file.
Each option that was chosen is recorded in the audit log with this export."""

ROUTES_README = """routes.csv contains the recorded route points for entries that have a route.
Coordinates are included only when the location option is selected."""


@dataclass(frozen=True)
class ExportFilter:
    """The filter of the entries list, applied to the export of "the current filter"."""

    participant_id: uuid.UUID | None = None
    activity_id: uuid.UUID | None = None
    entry_type: EntryType | None = None
    tag_id: uuid.UUID | None = None
    date_from: datetime | None = None
    date_to: datetime | None = None
    q: str | None = None
    free_only: bool = False
    late_only: bool = False

    def conditions(self, study_id: uuid.UUID) -> list:
        """Build the SQLAlchemy filter clauses shared with the entries list view."""
        return entry_conditions(
            study_id,
            participant_id=self.participant_id,
            activity_id=self.activity_id,
            entry_type=self.entry_type,
            tag_id=self.tag_id,
            date_from=self.date_from,
            date_to=self.date_to,
            q=self.q,
            free_only=self.free_only,
            late_only=self.late_only,
        )

    def audit_details(self) -> dict[str, object]:
        """Serialise active filter parameters for the export audit record."""
        details: dict[str, object] = {}
        if self.participant_id is not None:
            details["participant_id"] = str(self.participant_id)
        if self.activity_id is not None:
            details["activity_id"] = str(self.activity_id)
        if self.entry_type is not None:
            details["entry_type"] = self.entry_type.value
        if self.tag_id is not None:
            details["tag_id"] = str(self.tag_id)
        if self.date_from is not None:
            details["date_from"] = self.date_from.isoformat()
        if self.date_to is not None:
            details["date_to"] = self.date_to.isoformat()
        if self.q is not None and self.q.strip():
            # Whether a text search was used is enough; the text itself is not audit material.
            details["text_search"] = True
        if self.free_only:
            details["free_only"] = True
        if self.late_only:
            details["late_only"] = True
        return details


@dataclass(frozen=True)
class BuiltExport:
    """Streaming zip generator plus planned counts recorded in the audit log before byte zero.

    ``media_file_count`` and ``unavailable_count`` reflect the database plan (processed vs
    non-processed rows) because the audit row commits before the stream starts and missing
    storage objects (NoSuchKey) are only discovered while reading each file.
    """

    chunks: Iterator[bytes]
    file_names: list[str]
    entry_count: int
    media_file_count: int
    unavailable_count: int


@dataclass(frozen=True)
class _PlannedMedia:
    media_id: uuid.UUID
    object_key: str
    entry_id: uuid.UUID
    entry_type: EntryType
    folder: str
    extension: str
    reason: str | None


class _ChunkSink:
    """Unseekable write-only sink that collects zip bytes to yield incrementally."""

    def __init__(self) -> None:
        self._chunks: list[bytes] = []

    def write(self, data: bytes | bytearray | memoryview) -> int:
        chunk = bytes(data)
        if chunk:
            self._chunks.append(chunk)
        return len(chunk)

    def flush(self) -> None:
        pass

    def writable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return False

    def drain(self) -> Iterator[bytes]:
        if not self._chunks:
            return
        chunk = b"".join(self._chunks)
        self._chunks.clear()
        yield chunk


def _safe_cell(value: object) -> object:
    """Prefix leading formula triggers on strings to prevent CSV formula injection."""
    # Neutralise formula prefixes on free text while leaving numbers, dates, booleans and None raw.
    if isinstance(value, str) and value.startswith(_FORMULA_PREFIXES):
        return "'" + value
    return value


def _write_csv(headers: list[str], rows: list[list[object]]) -> str:
    """Serialise one CSV table in memory with LF line endings and formula-safe cells."""
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(headers)
    for row in rows:
        writer.writerow([_safe_cell(cell) for cell in row])
    return buffer.getvalue()


def _content(entry: Entry) -> str:
    if entry.entry_type == EntryType.SCALE:
        return "" if entry.value is None else str(entry.value)
    if entry.entry_type == EntryType.CHOICE:
        return entry.choice or ""
    return entry.body or ""


def _joined_labels(scale: dict[str, object] | None) -> str:
    labels = scale_labels(scale)
    ordered = [labels["start"], labels["middle"], labels["end"]]
    return " | ".join(item for item in ordered if item)


def _scale_row(entry: Entry) -> list[object]:
    scale = entry.scale_shown or {}
    labels = scale_labels(entry.scale_shown)
    return [
        scale.get("scale_type", ""),
        scale.get("points", ""),
        labels["start"],
        labels["middle"],
        labels["end"],
        _joined_labels(entry.scale_shown),
        "" if entry.value is None else entry.value,
    ]


def _entry_rows(
    session: Session,
    conditions: list,
    *,
    include_location: bool,
    include_identity: bool,
    include_media: bool,
    media_files: dict[uuid.UUID, list[str]],
) -> list[list[object]]:
    """Query matching entries and build ``entries.csv`` rows according to the chosen options."""
    rows = session.execute(
        select(
            Entry,
            Participant.alias,
            Activity.title,
            Prompt.plan_date,
            Prompt.occurrence,
            Prompt.scheduled_at,
        )
        .join(Participant, Participant.id == Entry.participant_id)
        .outerjoin(Activity, Activity.id == Entry.activity_id)
        .outerjoin(Prompt, Prompt.id == Entry.prompt_id)
        .where(*conditions)
        .order_by(Entry.received_at, Entry.id)
    ).all()

    identities = {}
    if include_identity:
        identities = identity_rows(session, [row[0].participant_id for row in rows])
    tags = _tags_by_entry(session, [row[0].id for row in rows])

    result: list[list[object]] = []
    for entry, alias, activity_title, plan_date, occurrence, scheduled_at in rows:
        row: list[object] = [
            entry.id,
            alias or "",
            entry.activity_id or "",
            activity_title or "",
            entry.prompt_id or "",
            plan_date or "",
            "" if occurrence is None else occurrence,
            scheduled_at or "",
            entry.entry_type.value,
            _content(entry),
            entry.recorded_at.isoformat(),
            entry.received_at.isoformat(),
            "true" if entry.from_gallery else "false",
            entry.captured_at.isoformat() if entry.captured_at is not None else "",
        ]
        row.extend(_scale_row(entry))
        row.append(";".join(str(tag["name"]) for tag in tags.get(entry.id, [])))
        if include_media:
            row.append("; ".join(media_files.get(entry.id, [])))
        if include_location:
            weather = entry.weather or {}
            row.extend(
                [
                    "" if entry.latitude is None else entry.latitude,
                    "" if entry.longitude is None else entry.longitude,
                    weather.get("temperature_c", ""),
                    weather.get("precipitation_mm", ""),
                    weather.get("wind_kmh", ""),
                    weather.get("weather_code", ""),
                    weather.get("source", ""),
                ]
            )
        if include_identity:
            identity = identities.get(entry.participant_id, {"name": "", "email": ""})
            row.extend([identity["name"], identity["email"]])
        result.append(row)
    return result


def _route_rows(session: Session, conditions: list) -> list[list[object]]:
    """Flatten GPS route arrays into 1-indexed ``routes.csv`` rows."""
    rows = session.execute(
        select(Entry.id, Entry.route)
        .join(Participant, Participant.id == Entry.participant_id)
        .where(*conditions, Entry.route.is_not(None))
        .order_by(Entry.received_at, Entry.id)
    ).all()
    return [
        [
            entry_id,
            sequence,
            point["lat"],
            point["lon"],
            point["t"],
            "" if point.get("acc") is None else point["acc"],
        ]
        for entry_id, points in rows
        if points
        for sequence, point in enumerate(points, start=1)
    ]


def _answer_rows(
    session: Session,
    study_id: uuid.UUID,
    participant_ids: set[uuid.UUID] | None = None,
) -> list[list[object]]:
    """Build ``study_answers.csv`` rows, narrowed to filtered participants when scoped."""
    return [
        [alias or "", answer.question_text, answer.kind.value, answer.answer]
        for answer, alias, _question in study_answer_rows(session, study_id)
        if participant_ids is None or answer.participant_id in participant_ids
    ]


def _filtered_participant_ids(session: Session, conditions: list) -> set[uuid.UUID]:
    """The participants with at least one entry that matches the entries filter."""
    return set(
        session.scalars(
            select(Entry.participant_id)
            .join(Participant, Participant.id == Entry.participant_id)
            .where(*conditions)
            .distinct()
        )
    )


def _extension(mime_type: str) -> str:
    normalised = mime_type.split(";", 1)[0].strip().lower()
    extension = MEDIA_EXTENSIONS.get(normalised)
    if extension is None:
        extension = mimetypes.guess_extension(normalised) or ".bin"
    return extension


def _unavailable_reason(media: MediaObject) -> str | None:
    if media.status == MediaStatus.PROCESSED:
        return None
    if media.status == MediaStatus.FAILED:
        return REASON_FAILED
    return REASON_PROCESSING


def _plan_media(
    session: Session, conditions: list, media_types: Sequence[EntryType]
) -> list[_PlannedMedia]:
    """Plan media archive members from database rows without per-file S3 HEAD checks."""
    rows = session.execute(
        select(MediaObject, Entry.id, Entry.entry_type)
        .join(Entry, Entry.id == MediaObject.entry_id)
        .join(Participant, Participant.id == Entry.participant_id)
        .where(Entry.entry_type.in_(media_types), *conditions)
        .order_by(Entry.received_at, Entry.id, MediaObject.created_at, MediaObject.id)
    ).all()

    return [
        _PlannedMedia(
            media_id=media.id,
            object_key=media.object_key,
            entry_id=entry_id,
            entry_type=entry_type,
            folder=MEDIA_FOLDERS[entry_type],
            extension=_extension(media.mime_type),
            reason=_unavailable_reason(media),
        )
        for media, entry_id, entry_type in rows
    ]


def _readme(
    *, include_csv: bool, include_media: bool, include_location: bool, study_title: str
) -> str:
    parts = ["Fieldnote export", ""]
    if include_csv:
        parts.extend([CSV_README, ""])
    if include_media:
        parts.extend([MEDIA_README, ""])
    if include_location:
        parts.extend([ROUTES_README, ""])
    parts.extend(
        [
            SAFE_README,
            "",
            f"Study: {study_title}",
            f"Generated at: {datetime.now(UTC).isoformat()}",
        ]
    )
    return "\n".join(parts) + "\n"


def _file_names(
    *, include_csv: bool, include_media: bool, include_location: bool = False
) -> list[str]:
    names: list[str] = []
    if include_csv:
        names.extend(["entries.csv", "study_answers.csv"])
    if include_media:
        names.append("media/")
    if include_location:
        names.append("routes.csv")
    names.append("README.txt")
    return names


def _is_not_found(exc: ClientError) -> bool:
    return exc.response.get("Error", {}).get("Code") in _NOT_FOUND_CODES


def _iter_body(body: object) -> Iterator[bytes]:
    # boto3 StreamingBody exposes iter_chunks; file-like test fakes expose read.
    if hasattr(body, "iter_chunks"):
        yield from body.iter_chunks(chunk_size=storage.DOWNLOAD_CHUNK_BYTES)
        return
    while chunk := body.read(storage.DOWNLOAD_CHUNK_BYTES):
        yield chunk


def _stream_zip(
    *,
    include_csv: bool,
    include_media: bool,
    study_title: str,
    entry_headers: list[str],
    entry_rows: list[list[object]],
    answer_rows: list[list[object]],
    include_location: bool,
    route_rows: list[list[object]],
    planned: list[_PlannedMedia],
) -> Iterator[bytes]:
    """Generate the zip archive incrementally without buffering the whole export."""
    sink = _ChunkSink()
    unavailable: list[_PlannedMedia] = []
    written_media: dict[uuid.UUID, list[str]] = defaultdict(list)
    occurrences: dict[uuid.UUID, int] = defaultdict(int)

    # o ZipFile não faz seek aqui, tem de sair tudo em streaming
    with zipfile.ZipFile(sink, "w", zipfile.ZIP_DEFLATED, allowZip64=True) as archive:
        # Stream media first so missing objects (NoSuchKey) never take a suffix slot or appear
        # in entries.csv's media_file column.
        for item in planned:
            if item.reason is not None:
                unavailable.append(item)
                continue
            # Open before creating the zip entry so a missing object never leaves a 0-byte member.
            try:
                body = storage.open_object(item.object_key)
            except ClientError as exc:
                if _is_not_found(exc):
                    unavailable.append(
                        _PlannedMedia(
                            media_id=item.media_id,
                            object_key=item.object_key,
                            entry_id=item.entry_id,
                            entry_type=item.entry_type,
                            folder=item.folder,
                            extension=item.extension,
                            reason=REASON_MISSING,
                        )
                    )
                    continue
                raise

            occurrences[item.entry_id] += 1
            index = occurrences[item.entry_id]
            stem = str(item.entry_id) if index == 1 else f"{item.entry_id}-{index}"
            path = f"media/{item.folder}/{stem}{item.extension}"
            written_media[item.entry_id].append(path)

            try:
                # Photos, audio and video are already compressed; ZIP_STORED avoids burning CPU.
                info = zipfile.ZipInfo(path, date_time=datetime.now(UTC).timetuple()[:6])
                info.compress_type = zipfile.ZIP_STORED
                with archive.open(info, "w", force_zip64=True) as target:
                    for chunk in _iter_body(body):
                        target.write(chunk)
                        yield from sink.drain()
                yield from sink.drain()
            finally:
                body.close()

        if include_csv:
            if include_media:
                media_col = len(ENTRY_HEADERS)
                for row in entry_rows:
                    row[media_col] = "; ".join(written_media.get(row[0], []))
            archive.writestr(
                "entries.csv", _write_csv(entry_headers, entry_rows).encode("utf-8")
            )
            yield from sink.drain()
            archive.writestr(
                "study_answers.csv",
                _write_csv(ANSWER_HEADERS, answer_rows).encode("utf-8"),
            )
            yield from sink.drain()

        if include_location:
            archive.writestr("routes.csv", _write_csv(ROUTE_HEADERS, route_rows).encode("utf-8"))
            yield from sink.drain()

        # Written at the end so objects discovered missing during streaming are included here.
        if unavailable:
            archive.writestr(
                "media/indisponiveis.csv",
                _write_csv(
                    UNAVAILABLE_HEADERS,
                    [
                        [
                            str(item.entry_id),
                            str(item.media_id),
                            item.entry_type.value,
                            item.reason,
                        ]
                        for item in unavailable
                    ],
                ).encode("utf-8"),
            )
            yield from sink.drain()

        archive.writestr(
            "README.txt",
            _readme(
                include_csv=include_csv,
                include_media=include_media,
                include_location=include_location,
                study_title=study_title,
            ).encode("utf-8"),
        )
        yield from sink.drain()

    # Closing ZipFile wrote the central directory and end-of-central-directory record.
    yield from sink.drain()


def export_columns(
    *,
    include_location: bool = False,
    include_identity: bool = False,
    include_media: bool = False,
) -> list[str]:
    """The exact entries.csv header row for the chosen export options."""
    headers = list(ENTRY_HEADERS)
    if include_media:
        headers.append("media_file")
    if include_location:
        headers.extend(
            [
                "latitude",
                "longitude",
                "weather_temperature_c",
                "weather_precipitation_mm",
                "weather_wind_kmh",
                "weather_code",
                "weather_source",
            ]
        )
    if include_identity:
        headers.extend(["participant_name", "participant_email"])
    return headers


def _jwt_secret() -> str:
    if not settings.jwt_secret:
        raise RuntimeError("The JWT secret is not configured.")
    return settings.jwt_secret


def create_export_ticket(
    session: Session,
    study_id: uuid.UUID,
    user: UserAccount,
    payload: ExportTicketRequest,
) -> str:
    """Sign a 60 s download ticket so the browser can stream the zip straight to disk."""
    if session.get(Study, study_id) is None:
        raise ApiError(404, "not_found", "The study was not found.")
    now = datetime.now(UTC)
    claims = {
        "sub": str(user.id),
        "study_id": str(study_id),
        "type": "export_ticket",
        "params": payload.model_dump(mode="json"),
        "iss": _EXPORT_TICKET_ISSUER,
        "iat": now,
        "exp": now + timedelta(seconds=EXPORT_TICKET_TTL_SECONDS),
    }
    return jwt.encode(claims, _jwt_secret(), algorithm=settings.jwt_algorithm)


def decode_export_ticket(
    token: str, study_id: uuid.UUID
) -> tuple[uuid.UUID, ExportTicketRequest]:
    """Validate a signed export ticket and check that it belongs to ``study_id``."""
    try:
        claims = jwt.decode(
            token,
            _jwt_secret(),
            algorithms=[settings.jwt_algorithm],
            issuer=_EXPORT_TICKET_ISSUER,
            options={"require": ["sub", "study_id", "type", "params", "iat", "exp"]},
        )
    except jwt.ExpiredSignatureError as exc:
        raise ApiError(401, "token_expired", "The export ticket has expired.") from exc
    except jwt.InvalidTokenError as exc:
        raise ApiError(401, "invalid_token", "The export ticket is invalid.") from exc

    if claims.get("type") != "export_ticket":
        raise ApiError(401, "invalid_token", "The export ticket is invalid.")
    if claims.get("study_id") != str(study_id):
        raise ApiError(403, "forbidden", "The export ticket does not match this study.")
    try:
        user_id = uuid.UUID(str(claims["sub"]))
        params = ExportTicketRequest.model_validate(claims["params"])
    except (ValueError, TypeError, ValidationError) as exc:
        raise ApiError(401, "invalid_token", "The export ticket is invalid.") from exc
    return user_id, params


def build_export(
    session: Session,
    study_id: uuid.UUID,
    *,
    include_location: bool = False,
    include_identity: bool = False,
    include_media: bool = False,
    media_types: Sequence[EntryType] = (),
    include_csv: bool = True,
    export_filter: ExportFilter | None = None,
) -> BuiltExport:
    """Prepare metadata and return the lazy zip-byte stream for a study export."""
    study = session.get(Study, study_id)
    if study is None:
        raise ApiError(404, "not_found", "The study was not found.")

    conditions = (
        export_filter.conditions(study_id)
        if export_filter is not None
        else entry_conditions(study_id)
    )
    answer_participants = (
        _filtered_participant_ids(session, conditions) if export_filter is not None else None
    )
    selected_media = (
        [kind for kind in MEDIA_ENTRY_TYPES if kind in media_types] if include_media else []
    )
    planned = _plan_media(session, conditions, selected_media) if include_media else []

    entry_headers = export_columns(
        include_location=include_location,
        include_identity=include_identity,
        include_media=include_media,
    )

    # ``media_file`` is populated while streaming once we know which S3 objects actually exist.
    entry_rows = _entry_rows(
        session,
        conditions,
        include_location=include_location,
        include_identity=include_identity,
        include_media=include_media,
        media_files={},
    )
    answer_rows = _answer_rows(session, study_id, answer_participants) if include_csv else []
    route_rows = _route_rows(session, conditions) if include_location else []
    # Planned counts: the audit row is written before byte zero, before S3 reads happen.
    planned_unavailable = sum(1 for item in planned if item.reason is not None)

    chunks = _stream_zip(
        include_csv=include_csv,
        include_media=include_media,
        study_title=study.title,
        entry_headers=entry_headers,
        entry_rows=entry_rows,
        answer_rows=answer_rows,
        include_location=include_location,
        route_rows=route_rows,
        planned=planned,
    )
    return BuiltExport(
        chunks=chunks,
        file_names=_file_names(
            include_csv=include_csv,
            include_media=include_media,
            include_location=include_location,
        ),
        entry_count=len(entry_rows),
        media_file_count=len(planned) - planned_unavailable,
        unavailable_count=planned_unavailable,
    )


def export_history(session: Session, study_id: uuid.UUID, *, limit: int = 20) -> dict[str, object]:
    """The earlier exports of this study, newest first, as the audit log recorded them."""
    study = session.get(Study, study_id)
    if study is None:
        raise ApiError(404, "not_found", "The study was not found.")

    rows = session.execute(
        select(AuditLog, UserAccount)
        .outerjoin(UserAccount, UserAccount.id == AuditLog.actor_id)
        .where(AuditLog.action == "export", AuditLog.target == str(study_id))
        .order_by(AuditLog.at.desc(), AuditLog.id.desc())
        .limit(limit)
    ).all()

    known_media_types = {kind.value for kind in MEDIA_ENTRY_TYPES}
    items: list[dict[str, object]] = []
    for audit, account in rows:
        details = audit.details or {}
        count = details.get("entry_count")
        media_types = [
            value
            for value in details.get("media_types") or []
            if isinstance(value, str) and value in known_media_types
        ]
        scope = details.get("scope")
        filter_details = details.get("filter")
        items.append(
            {
                "id": audit.id,
                "who": (account.name or account.email) if account is not None else "",
                "when": audit.at,
                "entry_count": count if isinstance(count, int) else None,
                "scope": scope if scope in {"all", "filtered"} else "all",
                "filter": filter_details if isinstance(filter_details, dict) else None,
                "include_location": bool(details.get("include_location", False)),
                "include_identity": bool(details.get("include_identity", False)),
                "include_media": bool(details.get("include_media", False)),
                "media_types": media_types,
                "include_csv": bool(details.get("include_csv", True)),
            }
        )
    return {"items": items}
