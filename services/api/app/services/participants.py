"""Business logic for the researcher side of participants and approvals."""

import re
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import Text, cast, func, select, update
from sqlalchemy import delete as sa_delete
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import (
    AuditLog,
    Availability,
    Consent,
    Entry,
    InviteCode,
    Participant,
    ParticipantIdentity,
    Prompt,
    Study,
    StudyAnswer,
    UserAccount,
)
from app.models.enums import InviteCodeKind, ParticipantStatus, PromptStatus
from app.security import codes
from app.security.audit import record
from app.services.entries_read import RESEARCHER_VISIBLE_STATUSES
from app.services.outbox import enqueue_participant_decided

PERSONAL_CODE_DAYS = 7

_ALIAS_PATTERN = re.compile(r"^P-(\d+)$")
_REMOVABLE_STATUSES = frozenset({ParticipantStatus.ACTIVE, ParticipantStatus.WITHDRAWN})
_INVITABLE_STATUSES = frozenset({ParticipantStatus.ACTIVE, ParticipantStatus.WITHDRAWN})
_ADHERENCE_STATUSES = frozenset({PromptStatus.ANSWERED, PromptStatus.SENT, PromptStatus.EXPIRED})
_ALIAS_AUDIT_ACTIONS = ("participant_added", "participant_approved", "participant_erased")


def get_participant(
    session: Session, study_id: uuid.UUID, participant_id: uuid.UUID
) -> Participant:
    """Fetch one participant scoped to the given study or raise 404."""
    participant = session.get(Participant, participant_id)
    if participant is None or participant.study_id != study_id:
        raise ApiError(
            404, "participant_not_found", "The participant does not exist in this study."
        )
    return participant


def list_participants(session: Session, study_id: uuid.UUID) -> list[Participant]:
    """List study participants ordered by entry time (unactivated invites last), then alias."""
    return list(
        session.scalars(
            select(Participant)
            .where(Participant.study_id == study_id)
            .order_by(
                Participant.entered_at.asc().nulls_last(),
                Participant.alias.asc().nulls_last(),
                Participant.id,
            )
        )
    )


@dataclass(frozen=True)
class ParticipantMetadata:
    consented_at: datetime | None
    consent_version: str | None
    last_entry_at: datetime | None
    availability: list[Availability]
    # Expiry of the newest personal invite code that nobody has used yet, if any.
    invite_expires_at: datetime | None = None


def participant_metadata(
    session: Session, participants: list[Participant]
) -> dict[uuid.UUID, ParticipantMetadata]:
    """Consent, last entry and availability for every row, in four grouped queries."""
    if not participants:
        return {}
    ids = [participant.id for participant in participants]
    consented: dict[uuid.UUID, datetime] = {}
    consent_versions: dict[uuid.UUID, str] = {}
    # Ordered ascending so the loop overwrites earlier rows and keeps each participant's latest consent.
    for participant_id, accepted_at, version in session.execute(
        select(Consent.participant_id, Consent.accepted_at, Consent.version)
        .where(Consent.participant_id.in_(ids))
        .order_by(Consent.accepted_at.asc(), Consent.id.asc())
    ).all():
        consented[participant_id] = accepted_at
        consent_versions[participant_id] = version
    last_entries = dict(
        session.execute(
            select(Entry.participant_id, func.max(Entry.received_at))
            .where(Entry.participant_id.in_(ids))
            .group_by(Entry.participant_id)
        ).all()
    )
    open_invites = dict(
        session.execute(
            select(InviteCode.participant_id, func.max(InviteCode.expires_at))
            .where(
                InviteCode.kind == InviteCodeKind.PERSONAL,
                InviteCode.participant_id.in_(ids),
                InviteCode.used_at.is_(None),
            )
            .group_by(InviteCode.participant_id)
        ).all()
    )
    availability: dict[uuid.UUID, list[Availability]] = defaultdict(list)
    for row in session.scalars(
        select(Availability)
        .where(Availability.participant_id.in_(ids))
        .order_by(Availability.participant_id, Availability.start_time, Availability.id)
    ):
        availability[row.participant_id].append(row)
    return {
        participant.id: ParticipantMetadata(
            consented_at=consented.get(participant.id),
            consent_version=consent_versions.get(participant.id),
            last_entry_at=last_entries.get(participant.id),
            availability=availability.get(participant.id, []),
            invite_expires_at=open_invites.get(participant.id),
        )
        for participant in participants
    }


def _study_today(study: Study) -> date:
    # Fall back to UTC if the stored timezone is invalid rather than breaking the participant table.
    try:
        zone = ZoneInfo(study.timezone)
    except (ZoneInfoNotFoundError, ValueError):
        zone = ZoneInfo("UTC")
    return datetime.now(UTC).astimezone(zone).date()


def recent_study_days(study: Study, today: date) -> list[date]:
    """The last four local study days, clamped to the study dates when set."""
    last = today
    if study.starts_on is not None and last < study.starts_on:
        last = study.starts_on
    if study.ends_on is not None and last > study.ends_on:
        last = study.ends_on
    days: list[date] = []
    # Walk 3..0 days back from the clamped end date so the list comes out oldest-to-newest.
    for offset in range(3, -1, -1):
        day = last - timedelta(days=offset)
        if study.starts_on is not None and day < study.starts_on:
            continue
        if study.ends_on is not None and day > study.ends_on:
            continue
        days.append(day)
    return days


def recent_adherence(
    session: Session, study: Study, participants: list[Participant]
) -> dict[uuid.UUID, list[dict[str, object]]]:
    """Answered and sent counts over the last four local days in one grouped query."""
    visible_ids = [
        participant.id
        for participant in participants
        if participant.status in RESEARCHER_VISIBLE_STATUSES
    ]
    if not visible_ids:
        return {}
    days = recent_study_days(study, _study_today(study))
    if not days:
        return {participant_id: [] for participant_id in visible_ids}

    counts: dict[tuple[uuid.UUID, date], tuple[int, int]] = {}
    for participant_id, plan_date, answered, sent in session.execute(
        select(
            Prompt.participant_id,
            Prompt.plan_date,
            func.count().filter(Prompt.status == PromptStatus.ANSWERED),
            func.count(),
        )
        .where(
            Prompt.participant_id.in_(visible_ids),
            Prompt.plan_date.in_(days),
            Prompt.status.in_(_ADHERENCE_STATUSES),
        )
        .group_by(Prompt.participant_id, Prompt.plan_date)
    ).all():
        counts[(participant_id, plan_date)] = (answered, sent)

    return {
        participant_id: [
            {
                "date": day,
                "answered": counts.get((participant_id, day), (0, 0))[0],
                "sent": counts.get((participant_id, day), (0, 0))[1],
            }
            for day in days
        ]
        for participant_id in visible_ids
    }


def entry_routes(session: Session, participants: list[Participant]) -> dict[uuid.UUID, str | None]:
    """Derive how each participant entered.

    The schema records the study code that admitted a person but not whether a personal code was
    scanned or typed, so those two cases share ``personal_code``. A row with no code and a time of
    entry can only have come from the volunteer pool.
    """
    if not participants:
        return {}

    ids = [participant.id for participant in participants]
    personal_ids = set(
        session.scalars(
            select(InviteCode.participant_id).where(
                InviteCode.kind == InviteCodeKind.PERSONAL,
                InviteCode.participant_id.in_(ids),
            )
        )
    )
    admitted_ids = {
        participant.admitted_by_code_id
        for participant in participants
        if participant.admitted_by_code_id is not None
    }
    admitted_kinds: dict[uuid.UUID, InviteCodeKind] = {}
    if admitted_ids:
        admitted_kinds = dict(
            session.execute(
                select(InviteCode.id, InviteCode.kind).where(InviteCode.id.in_(admitted_ids))
            ).all()
        )

    routes: dict[uuid.UUID, str | None] = {}
    for participant in participants:
        admitted = (
            admitted_kinds.get(participant.admitted_by_code_id)
            if participant.admitted_by_code_id is not None
            else None
        )
        if admitted == InviteCodeKind.STUDY:
            routes[participant.id] = "study_code"
        elif participant.id in personal_ids or admitted == InviteCodeKind.PERSONAL:
            routes[participant.id] = "personal_code"
        elif participant.entered_at is not None:
            routes[participant.id] = "pool"
        else:
            routes[participant.id] = None
    return routes


def _new_personal_code(session: Session) -> str:
    """Generate a unique personal invite code, checking collisions via its stored hash."""
    for _ in range(20):
        raw = codes.generate_personal_code()
        if (
            session.scalar(
                select(InviteCode.id).where(InviteCode.code_hash == codes.hash_code(raw))
            )
            is None
        ):
            return raw
    raise ApiError(503, "code_generation_failed", "Could not generate an invite code.")


def issue_personal_code(
    session: Session, participant: Participant, actor: UserAccount
) -> tuple[InviteCode, str]:
    """Replace every unused personal code of the participant with a new 7-day one."""
    if participant.status not in _INVITABLE_STATUSES:
        raise ApiError(
            409,
            "participant_not_invitable",
            "A personal invite code can only be issued to an active or withdrawn participant.",
        )
    # Only one active personal invite can sit open per participant; caller commits.
    session.execute(
        sa_delete(InviteCode).where(
            InviteCode.kind == InviteCodeKind.PERSONAL,
            InviteCode.participant_id == participant.id,
            InviteCode.used_at.is_(None),
        )
    )
    raw = _new_personal_code(session)
    code = InviteCode(
        study_id=participant.study_id,
        kind=InviteCodeKind.PERSONAL,
        code_hash=codes.hash_code(raw),
        participant_id=participant.id,
        expires_at=datetime.now(UTC) + timedelta(days=PERSONAL_CODE_DAYS),
        active=True,
        requires_approval=False,
        requires_account=False,
        created_by=actor.id,
    )
    session.add(code)
    session.flush()
    record(
        session,
        actor,
        "participant_invite_issued",
        target=str(participant.id),
        details={"study_id": str(participant.study_id), "invite_code_id": str(code.id)},
    )
    return code, raw


def add_participant(
    session: Session,
    study_id: uuid.UUID,
    actor: UserAccount,
    *,
    alias: str | None,
    name: str | None,
    email: str | None,
) -> tuple[Participant, InviteCode, str]:
    """Create a participant manually, optionally storing PII and issuing a personal invite code."""
    # Serialise creations with approvals on the same study so auto-assigned P-NN aliases never race.
    session.execute(select(Study.id).where(Study.id == study_id).with_for_update(key_share=True))
    if alias is None:
        assigned_alias = _next_alias(session, study_id)
    else:
        assigned_alias = alias.strip()
        if not assigned_alias:
            raise ApiError(422, "validation_error", "The alias cannot be empty.")
    participant = Participant(
        study_id=study_id,
        alias=assigned_alias,
        status=ParticipantStatus.ACTIVE,
    )
    session.add(participant)
    session.flush()

    # Keep the identity table empty unless the researcher explicitly supplied a name or email.
    name = name.strip() if name and name.strip() else None
    email = email.strip() if email and email.strip() else None
    if name is not None or email is not None:
        session.add(ParticipantIdentity(participant_id=participant.id, name=name, email=email))

    code, raw = issue_personal_code(session, participant, actor)
    record(
        session,
        actor,
        "participant_added",
        target=str(participant.id),
        details={"study_id": str(study_id), "alias": participant.alias},
    )
    session.commit()
    return participant, code, raw


def remove_participant(
    session: Session, participant: Participant, actor: UserAccount
) -> Participant:
    """Remove an active or withdrawn participant and drop their unsent planned prompts."""
    # A pending entry has not been admitted yet; declining it frees the invite code slot too.
    if participant.status == ParticipantStatus.PENDING_APPROVAL:
        raise ApiError(
            409,
            "use_decline_for_pending",
            "A pending participant must be approved or declined instead of removed.",
        )
    # Never overwrite erasure_scheduled (would cancel the 7-day erasure) or terminal states.
    if participant.status not in _REMOVABLE_STATUSES:
        raise ApiError(
            409,
            "participant_not_removable",
            "The participant cannot be removed in their current state.",
        )
    participant.status = ParticipantStatus.REMOVED
    session.execute(
        sa_delete(Prompt).where(
            Prompt.participant_id == participant.id,
            Prompt.status == PromptStatus.PLANNED,
            Prompt.sent_at.is_(None),
        )
    )
    record(
        session,
        actor,
        "participant_removed",
        target=str(participant.id),
        details={"study_id": str(participant.study_id)},
    )
    session.commit()
    return participant


def read_identity(
    session: Session, participant: Participant, actor: UserAccount
) -> ParticipantIdentity | None:
    """Read optional participant PII and commit an audit trail entry for the access."""
    identity = session.get(ParticipantIdentity, participant.id)
    record(
        session,
        actor,
        "participant_identity_read",
        target=str(participant.id),
        details={"study_id": str(participant.study_id)},
    )
    session.commit()
    return identity


def list_waiting(
    session: Session, study_id: uuid.UUID
) -> list[tuple[int, Participant, InviteCode | None]]:
    """Return pending participants in FIFO entry order with a 1-based queue number."""
    rows = session.execute(
        select(Participant, InviteCode)
        .outerjoin(InviteCode, Participant.admitted_by_code_id == InviteCode.id)
        .where(
            Participant.study_id == study_id,
            Participant.status == ParticipantStatus.PENDING_APPROVAL,
        )
        .order_by(Participant.entered_at.asc().nulls_last(), Participant.id)
    ).all()
    return [(index, participant, code) for index, (participant, code) in enumerate(rows, start=1)]


def _next_alias(session: Session, study_id: uuid.UUID) -> str:
    # Include aliases from erased or earlier participants recorded in the audit log so a
    # pseudonym number is never reused after an erasure when the log still remembers it.
    # Yes, querying AuditLog JSONB looks quirky, but it saves maintaining a per-study counter table.
    existing = {
        alias
        for alias in session.scalars(
            select(Participant.alias).where(
                Participant.study_id == study_id, Participant.alias.like("P-%")
            )
        )
        if alias is not None
    }
    logged = {
        alias
        for alias in session.scalars(
            select(cast(AuditLog.details.op("->>")("alias"), Text)).where(
                AuditLog.action.in_(_ALIAS_AUDIT_ACTIONS),
                AuditLog.details.op("->>")("study_id") == str(study_id),
                cast(AuditLog.details.op("->>")("alias"), Text).like("P-%"),
            )
        )
        if isinstance(alias, str)
    }
    seen = existing | logged
    numbers = [
        int(match.group(1)) for alias in seen if (match := _ALIAS_PATTERN.match(alias)) is not None
    ]
    number = max(numbers, default=0) + 1
    candidate = f"P-{number:02d}"
    while candidate in existing:
        number += 1
        candidate = f"P-{number:02d}"
    return candidate


def approve_participant(
    session: Session, participant: Participant, actor: UserAccount
) -> Participant:
    """Admit a waiting participant, assign their P-NN alias and enqueue a decision push."""
    if participant.status != ParticipantStatus.PENDING_APPROVAL:
        raise ApiError(
            409, "participant_not_pending", "The participant is not waiting for approval."
        )
    # Serialise approvals of one study so two of them cannot pick the same next alias.
    session.execute(
        select(Study.id).where(Study.id == participant.study_id).with_for_update(key_share=True)
    )
    participant.alias = _next_alias(session, participant.study_id)
    participant.status = ParticipantStatus.ACTIVE
    participant.decided_by = actor.id
    participant.decided_at = datetime.now(UTC)
    record(
        session,
        actor,
        "participant_approved",
        target=str(participant.id),
        details={"study_id": str(participant.study_id), "alias": participant.alias},
    )
    enqueue_participant_decided(session, participant, "approved")
    session.commit()
    return participant


def decline_participant(
    session: Session,
    participant: Participant,
    actor: UserAccount | None,
    *,
    reason: str | None = None,
) -> Participant:
    """Reject a waiting participant, wipe their onboarding data and free the study-code seat."""
    if participant.status != ParticipantStatus.PENDING_APPROVAL:
        raise ApiError(
            409, "participant_not_pending", "The participant is not waiting for approval."
        )
    participant.status = ParticipantStatus.DECLINED
    participant.push_token = None
    # actor is None when declined automatically (e.g. cleanup/timeout); keep decided_by nullable.
    participant.decided_by = actor.id if actor is not None else None
    participant.decided_at = datetime.now(UTC)
    session.execute(sa_delete(Consent).where(Consent.participant_id == participant.id))
    session.execute(sa_delete(StudyAnswer).where(StudyAnswer.participant_id == participant.id))
    session.execute(sa_delete(Availability).where(Availability.participant_id == participant.id))
    if participant.admitted_by_code_id is not None:
        # Clamp at 0 in case uses was reset or edited manually.
        session.execute(
            update(InviteCode)
            .where(InviteCode.id == participant.admitted_by_code_id)
            .values(uses=func.greatest(InviteCode.uses - 1, 0))
        )
    details = {"study_id": str(participant.study_id)}
    if reason is not None:
        details["reason"] = reason
    record(session, actor, "participant_declined", target=str(participant.id), details=details)
    enqueue_participant_decided(session, participant, "declined")
    session.commit()
    return participant
