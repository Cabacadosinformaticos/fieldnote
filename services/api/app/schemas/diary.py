"""Request and response schemas for team field diary tabs, notes, sync, export and pairing."""

import json
import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import AwareDatetime, BaseModel, Field, field_validator, model_validator

from app.models.enums import MediaStatus, StudyStatus
from app.schemas.entries_upload import SHA256_PATTERN

MAX_WEATHER_BYTES = 4096


class DiaryMemberOut(BaseModel):
    """Researcher member entry shown in member filters and device context."""

    user_id: uuid.UUID
    name: str


class DiaryTabWrite(BaseModel):
    """Upsert payload for creating or updating a diary tab."""

    name: str = Field(min_length=1, max_length=60)
    position: int = Field(default=0, ge=0)
    base_version: int | None = Field(default=None, ge=1)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("name must not be empty")
        return stripped


class DiaryTabOut(BaseModel):
    """Full diary tab returned by portal reads and phone sync."""

    id: uuid.UUID
    study_id: uuid.UUID
    owner_user_id: uuid.UUID | None
    owner_name: str | None
    name: str
    position: int
    version: int
    created_at: datetime
    updated_at: datetime
    deleted_at: datetime | None


class DiaryMark(BaseModel):
    """Timestamped line recorded during conversation mode."""

    media_id: uuid.UUID | None = None
    offset_ms: int = Field(ge=0)
    text: str = Field(max_length=2000)


class DiaryMediaOut(BaseModel):
    """Ordered media attachment metadata with optional presigned read/thumbnail URLs."""

    id: uuid.UUID
    mime_type: str
    size_bytes: int
    status: MediaStatus
    url: str | None = None
    url_expires_at: datetime | None = None
    thumbnail_url: str | None = None
    position: int


class DiaryNoteWrite(BaseModel):
    """Upsert payload for creating or updating a team diary note."""

    tab_id: uuid.UUID
    kind: Literal["note", "conversation"] = "note"
    title: str = Field(default="", max_length=200)
    body: str = Field(default="", max_length=50_000)
    taken_at: AwareDatetime
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    accuracy_m: float | None = Field(default=None, ge=0, le=100_000)
    weather: dict[str, Any] | None = None
    marks: list[DiaryMark] = Field(default_factory=list, max_length=1000)
    media_ids: list[uuid.UUID] = Field(default_factory=list, max_length=20)
    base_version: int | None = Field(default=None, ge=1)

    @field_validator("title")
    @classmethod
    def _strip_title(cls, value: str) -> str:
        return value.strip()

    @field_validator("weather")
    @classmethod
    def _validate_weather_size(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        if value is not None:
            encoded = json.dumps(value, ensure_ascii=False).encode("utf-8")
            if len(encoded) > MAX_WEATHER_BYTES:
                raise ValueError("weather payload exceeds 4 KB limit")
        return value

    @model_validator(mode="after")
    def _validate_coordinates(self) -> "DiaryNoteWrite":
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("latitude and longitude must be provided together")
        return self


class DiaryNoteOut(BaseModel):
    """Full team diary note returned by portal reads, exports and phone sync."""

    id: uuid.UUID
    study_id: uuid.UUID
    tab_id: uuid.UUID
    author_user_id: uuid.UUID | None
    author_name: str | None
    kind: Literal["note", "conversation"]
    title: str
    body: str
    taken_at: datetime
    latitude: float | None
    longitude: float | None
    accuracy_m: float | None
    weather: dict[str, Any] | None
    marks: list[DiaryMark]
    media: list[DiaryMediaOut] = Field(default_factory=list)
    version: int
    created_at: datetime
    updated_at: datetime
    updated_by_user_id: uuid.UUID | None
    updated_by_name: str | None
    deleted_at: datetime | None


class DiaryOut(BaseModel):
    """Portal diary listing with study members, tabs, filtered notes and total count."""

    members: list[DiaryMemberOut]
    tabs: list[DiaryTabOut]
    notes: list[DiaryNoteOut]
    total: int


class DiaryUploadRequest(BaseModel):
    """Request for a presigned PUT URL to upload an image, audio or video for a diary note."""

    note_id: uuid.UUID
    mime_type: str = Field(min_length=1, max_length=100)
    size_bytes: int = Field(gt=0)
    sha256: str = Field(pattern=SHA256_PATTERN)


class DiaryUploadResponse(BaseModel):
    """Presigned upload details returned before sending media bytes to object storage."""

    media_object_id: uuid.UUID
    upload_url: str
    method: str = "PUT"
    headers: dict[str, str]
    expires_at: datetime


class DiaryExportNoteOut(DiaryNoteOut):
    """Exported note including resolved tab name."""

    tab_name: str | None = None


class DiaryExportOut(BaseModel):
    """Structured JSON export of filtered team diary notes."""

    study_id: uuid.UUID
    study_title: str
    exported_at: datetime
    total: int
    notes: list[DiaryExportNoteOut]


class PairingOut(BaseModel):
    """One-time QR pairing code issued in the researcher portal."""

    code: str
    qr_payload: str
    expires_at: datetime


class TeamDeviceOut(BaseModel):
    """Paired researcher device listed in the portal."""

    id: uuid.UUID
    user_id: uuid.UUID
    user_name: str
    label: str
    created_at: datetime
    last_seen_at: datetime | None
    revoked_at: datetime | None


class TeamPairRequest(BaseModel):
    """Payload submitted by the mobile app to redeem a pairing code."""

    code: str = Field(min_length=1, max_length=64)
    label: str = Field(min_length=1, max_length=80)

    @field_validator("code", "label")
    @classmethod
    def _strip_required(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("must not be empty")
        return stripped


class TeamStudySummaryOut(BaseModel):
    """Compact team study metadata returned to the mobile app."""

    id: uuid.UUID
    title: str
    status: StudyStatus


class TeamUserSummaryOut(BaseModel):
    """Authenticated researcher summary returned to the paired mobile app."""

    id: uuid.UUID
    name: str


class TeamPairOut(BaseModel):
    """Credentials and initial context returned after pairing a researcher phone."""

    device_token: str
    device_id: uuid.UUID
    study: TeamStudySummaryOut
    user: TeamUserSummaryOut


class TeamMeOut(BaseModel):
    """Current paired device, study, user and team roster."""

    device_id: uuid.UUID
    study: TeamStudySummaryOut
    user: TeamUserSummaryOut
    members: list[DiaryMemberOut]


class DiaryChangesOut(BaseModel):
    """Incremental sync delta containing all tabs and notes updated after ``since``."""

    tabs: list[DiaryTabOut]
    notes: list[DiaryNoteOut]
    cursor: datetime
