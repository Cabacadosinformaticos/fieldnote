"""ORM models for a researcher's private field notes and attached media."""

import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Double,
    ForeignKey,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class FieldNote(Base):
    """Researcher-authored note with optional WGS84 coordinates."""

    __tablename__ = "field_note"
    __table_args__ = (
        CheckConstraint(
            "(latitude IS NULL AND longitude IS NULL) OR "
            "(latitude IS NOT NULL AND longitude IS NOT NULL AND "
            "latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)",
            name="coordinates_valid",
        ),
        Index("ix_field_note_owner_user_id_taken_at", "owner_user_id", "taken_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    owner_user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user_account.id", ondelete="CASCADE"), index=True
    )
    title: Mapped[str] = mapped_column(Text)
    body: Mapped[str] = mapped_column(Text, server_default=text("''"))
    taken_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    latitude: Mapped[float | None] = mapped_column(Double)
    longitude: Mapped[float | None] = mapped_column(Double)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class FieldNoteMedia(Base):
    """Ordered media attachment belonging to at most one field note."""

    __tablename__ = "field_note_media"
    __table_args__ = (UniqueConstraint("media_object_id"),)

    field_note_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("field_note.id", ondelete="CASCADE"), primary_key=True
    )
    media_object_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("media_object.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(Integer)
