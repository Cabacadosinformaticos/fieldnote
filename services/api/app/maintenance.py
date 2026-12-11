"""Periodic maintenance tasks run by the erasure job.

Kept separate from erasure logic so scheduled housekeeping tasks (closing finished studies and
periodic clean-ups) live in one small module and commit independently.
"""

import logging
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    AccountEmailCode,
    InviteCode,
    MediaObject,
    OutboxEvent,
    Participant,
    PoolInvitation,
    Study,
)
from app.models.enums import (
    InviteCodeKind,
    MediaStatus,
    ParticipantStatus,
    PoolInvitationStatus,
    StudyStatus,
)
from app.security.audit import record
from app.services import participants, storage

logger = logging.getLogger(__name__)

STALE_MEDIA_AGE = timedelta(days=7)
PUBLISHED_OUTBOX_AGE = timedelta(days=7)
EMAIL_CODE_RETENTION = timedelta(days=1)


def _today_in(timezone_name: str, now: datetime) -> date:
    """Calendar date at ``now`` in the given IANA timezone, falling back to UTC."""
    moment = now if now.tzinfo is not None else now.replace(tzinfo=UTC)
    try:
        timezone = ZoneInfo(timezone_name)
    except ZoneInfoNotFoundError:
        # por defeito fica em UTC se a timezone tiver algum valor inválido
        timezone = ZoneInfo("UTC")
    return moment.astimezone(timezone).date()


def close_expired_studies(session: Session, now: datetime | None = None) -> int:
    """Close running studies whose end date has passed in their own timezone (PT-001, D2).

    Each candidate is locked individually with ``FOR UPDATE SKIP LOCKED`` and committed on its own,
    so concurrent replicas never close the same study twice and one commit cannot release another
    study's lock. Planned prompts are left untouched; the scheduler already stops at ``ends_on``.
    """
    moment = now or datetime.now(UTC)
    candidates = session.execute(
        select(Study.id, Study.ends_on, Study.timezone)
        .where(Study.status == StudyStatus.RUNNING, Study.ends_on.is_not(None))
        .order_by(Study.ends_on, Study.id)
    ).all()
    expired_ids = [
        study_id
        for study_id, ends_on, tz_name in candidates
        if ends_on is not None and ends_on < _today_in(tz_name, moment)
    ]

    closed = 0
    for study_id in expired_ids:
        study = session.scalar(
            select(Study)
            .where(
                Study.id == study_id,
                Study.status == StudyStatus.RUNNING,
                Study.ends_on.is_not(None),
            )
            .with_for_update(skip_locked=True)
        )
        # Re-check after locking in case another replica closed it or the owner extended ends_on.
        if (
            study is None
            or study.ends_on is None
            or study.ends_on >= _today_in(study.timezone, moment)
        ):
            continue
        study.status = StudyStatus.CLOSED
        record(
            session,
            None,
            "study_closed",
            target=str(study.id),
            details={"study_id": str(study.id), "reason": "ends_on_passed"},
        )
        session.commit()
        closed += 1
    return closed


def decline_expired_code_participants(session: Session, now: datetime) -> int:
    """Decline pending study-code entrants once their code has ended."""
    candidate_ids = list(
        session.scalars(
            select(Participant.id)
            .join(InviteCode, InviteCode.id == Participant.admitted_by_code_id)
            .where(
                Participant.status == ParticipantStatus.PENDING_APPROVAL,
                InviteCode.kind == InviteCodeKind.STUDY,
                InviteCode.expires_at < now,
            )
            .order_by(Participant.id)
        )
    )
    declined = 0
    for participant_id in candidate_ids:
        participant = session.scalar(
            select(Participant)
            .where(
                Participant.id == participant_id,
                Participant.status == ParticipantStatus.PENDING_APPROVAL,
            )
            .with_for_update(skip_locked=True)
        )
        if participant is None or participant.admitted_by_code_id is None:
            continue
        code = session.get(InviteCode, participant.admitted_by_code_id)
        if (
            code is None
            or code.kind != InviteCodeKind.STUDY
            or code.expires_at >= now
        ):
            continue
        participants.decline_participant(session, participant, None, reason="code_ended")
        declined += 1
    return declined


def delete_stale_pending_media(session: Session, now: datetime) -> int:
    """Delete pending media older than seven days, retrying storage failures next run."""
    cutoff = now - STALE_MEDIA_AGE
    candidate_ids = list(
        session.scalars(
            select(MediaObject.id)
            .where(MediaObject.status == MediaStatus.PENDING, MediaObject.created_at <= cutoff)
            .order_by(MediaObject.created_at, MediaObject.id)
        )
    )
    deleted = 0
    for media_id in candidate_ids:
        media = session.scalar(
            select(MediaObject)
            .where(
                MediaObject.id == media_id,
                MediaObject.status == MediaStatus.PENDING,
                MediaObject.created_at <= cutoff,
            )
            .with_for_update(skip_locked=True)
        )
        if media is None:
            continue
        try:
            # Delete from object storage before deleting the DB row so a storage error retries cleanly.
            storage.delete_object(media.object_key)
        except Exception:
            session.rollback()
            logger.exception("cannot delete stale media object %s; will retry", media_id)
            continue
        record(
            session,
            None,
            "pending_media_deleted",
            target=str(media.id),
        )
        session.delete(media)
        session.commit()
        deleted += 1
    return deleted


def prune_published_outbox(session: Session, now: datetime) -> int:
    """Delete published outbox events after their seven-day retention period."""
    cutoff = now - PUBLISHED_OUTBOX_AGE
    candidate_ids = list(
        session.scalars(
            select(OutboxEvent.id)
            .where(OutboxEvent.published_at.is_not(None), OutboxEvent.published_at < cutoff)
            .order_by(OutboxEvent.published_at, OutboxEvent.id)
        )
    )
    deleted = 0
    for event_id in candidate_ids:
        event = session.scalar(
            select(OutboxEvent)
            .where(
                OutboxEvent.id == event_id,
                OutboxEvent.published_at.is_not(None),
                OutboxEvent.published_at < cutoff,
            )
            .with_for_update(skip_locked=True)
        )
        if event is None:
            continue
        record(
            session,
            None,
            "outbox_events_pruned",
            target=str(event.id),
            details={"event_type": event.event_type},
        )
        session.delete(event)
        session.commit()
        deleted += 1
    return deleted


def delete_expired_email_codes(session: Session, now: datetime) -> int:
    """Delete email codes one day after they expire."""
    cutoff = now - EMAIL_CODE_RETENTION
    candidate_ids = list(
        session.scalars(
            select(AccountEmailCode.id)
            .where(AccountEmailCode.expires_at < cutoff)
            .order_by(AccountEmailCode.expires_at, AccountEmailCode.id)
        )
    )
    deleted = 0
    for code_id in candidate_ids:
        code = session.scalar(
            select(AccountEmailCode)
            .where(AccountEmailCode.id == code_id, AccountEmailCode.expires_at < cutoff)
            .with_for_update(skip_locked=True)
        )
        if code is None:
            continue
        record(
            session,
            None,
            "account_email_codes_deleted",
            target=str(code.id),
        )
        session.delete(code)
        session.commit()
        deleted += 1
    return deleted


def expire_pool_invitations(session: Session, now: datetime) -> int:
    """Mark unanswered pool invitations expired after their deadline."""
    candidate_ids = list(
        session.scalars(
            select(PoolInvitation.id)
            .where(
                PoolInvitation.status == PoolInvitationStatus.SENT,
                PoolInvitation.expires_at <= now,
            )
            .order_by(PoolInvitation.expires_at, PoolInvitation.id)
        )
    )
    expired = 0
    for invitation_id in candidate_ids:
        # Re-check expiry under the row lock in case the invitation was answered right before.
        invitation = session.scalar(
            select(PoolInvitation)
            .where(
                PoolInvitation.id == invitation_id,
                PoolInvitation.status == PoolInvitationStatus.SENT,
                PoolInvitation.expires_at <= now,
            )
            .with_for_update(skip_locked=True)
        )
        if invitation is None:
            continue
        invitation.status = PoolInvitationStatus.EXPIRED
        record(
            session,
            None,
            "pool_invitation_expired",
            target=str(invitation.id),
            details={"study_id": str(invitation.study_id)},
        )
        session.commit()
        expired += 1
    return expired
