"""Business logic for the administrator screens: accounts, studies and the audit log."""

import base64
import secrets
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import (
    BigInteger,
    Text,
    cast,
    exists,
    func,
    literal,
    or_,
    select,
    tuple_,
    union_all,
    update,
)
from sqlalchemy.orm import Session, aliased

from app.config import settings
from app.errors import ApiError
from app.models import (
    AuditLog,
    Entry,
    ErasureRequest,
    Participant,
    RefreshToken,
    Study,
    StudyMember,
    UserAccount,
)
from app.models.enums import (
    AuditActorType,
    ParticipantStatus,
    StudyKind,
    StudyRole,
    StudyStatus,
    UserRole,
)
from app.security.audit import record
from app.security.passwords import hash_password
from app.services import account_links
from app.services import overview as overview_service
from app.services.entries_read import RESEARCHER_VISIBLE_STATUSES
from app.services.erasure import ERASED_ACTION
from app.services.erasure_requests import DONE_ACTION as REQUEST_DONE_ACTION

# 9999-12-31 is our "forever" lock until we ever add a boolean column (we probably won't).
# The access token already issued keeps working until it expires (UC14).
LOCKED_UNTIL = datetime(9999, 12, 31, 23, 59, 59, tzinfo=UTC)

ACCOUNT_NOT_FOUND = "The account does not exist."
EMAIL_IN_USE = "An account already uses that email address."
COMPLETED_ERASURES_LIMIT = 100


@dataclass(frozen=True)
class AccountSummary:
    user: UserAccount
    studies: int
    last_session_at: datetime | None


@dataclass(frozen=True)
class StudyOverview:
    study: Study
    team: list[tuple[StudyMember, UserAccount]]
    owner_email: str | None
    participants: int
    active_participants: int
    entries: int
    adherence_percentage: float | None
    adherence_period: str | None


@dataclass(frozen=True)
class AuditPage:
    events: list[AuditLog]
    next_cursor: int | None
    total: int
    page_count: int


@dataclass(frozen=True)
class CompletedErasure:
    """One erasure already run, either through a team request or straight from the audit log."""

    participant_id: uuid.UUID | None
    alias: str | None
    study_id: uuid.UUID | None
    actor_type: AuditActorType
    actor_id: uuid.UUID | None
    at: datetime
    entries: int
    files: int


@dataclass(frozen=True)
class ErasureListing:
    scheduled: list[Participant]
    completed: list[CompletedErasure]
    next_cursor: str | None = None


def _get_account(session: Session, user_id: uuid.UUID) -> UserAccount:
    user = session.get(UserAccount, user_id)
    if user is None:
        raise ApiError(404, "account_not_found", ACCOUNT_NOT_FOUND)
    return user


def is_locked(user: UserAccount, now: datetime | None = None) -> bool:
    moment = now or datetime.now(UTC)
    return user.locked_until is not None and user.locked_until > moment


def register_failed_totp(user: UserAccount) -> bool:
    """Count a wrong erasure code like a failed sign-in; True when this attempt locks."""
    user.failed_logins += 1
    if user.failed_logins >= settings.login_max_failures:
        user.locked_until = datetime.now(UTC) + timedelta(minutes=settings.login_lockout_minutes)
        return True
    return False


def clear_failed_totp(user: UserAccount) -> None:
    user.failed_logins = 0
    user.locked_until = None


def is_deactivated(user: UserAccount) -> bool:
    return user.locked_until is not None and user.locked_until >= LOCKED_UNTIL


def account_state(user: UserAccount, now: datetime | None = None) -> str:
    """Map ``locked_until`` into the three UI states: deactivated, locked, or active."""
    if is_deactivated(user):
        return "deactivated"
    if is_locked(user, now):
        return "locked"
    return "active"


def _clean_name(name: str | None) -> str | None:
    if name is None:
        return None
    cleaned = name.strip()
    return cleaned or None


def list_accounts(session: Session) -> list[AccountSummary]:
    """Every account with the study count and last sign-in the accounts table shows."""
    users = list(
        session.scalars(
            select(UserAccount).order_by(
                UserAccount.role,
                func.coalesce(UserAccount.name, UserAccount.email),
                UserAccount.id,
            )
        )
    )
    if not users:
        return []
    ids = [user.id for user in users]
    studies = dict(
        session.execute(
            select(StudyMember.user_id, func.count())
            .where(StudyMember.user_id.in_(ids))
            .group_by(StudyMember.user_id)
        ).all()
    )
    last_sessions = dict(
        session.execute(
            select(AuditLog.actor_id, func.max(AuditLog.at))
            .where(AuditLog.action == "login", AuditLog.actor_id.in_(ids))
            .group_by(AuditLog.actor_id)
        ).all()
    )
    return [
        AccountSummary(
            user=user,
            studies=studies.get(user.id, 0),
            last_session_at=last_sessions.get(user.id),
        )
        for user in users
    ]


def account_summary(session: Session, user: UserAccount) -> AccountSummary:
    """Single-account version of ``list_accounts`` used after mutations."""
    studies = session.scalar(
        select(func.count()).select_from(StudyMember).where(StudyMember.user_id == user.id)
    )
    last_session_at = session.scalar(
        select(func.max(AuditLog.at)).where(
            AuditLog.action == "login", AuditLog.actor_id == user.id
        )
    )
    return AccountSummary(
        user=user,
        studies=studies or 0,
        last_session_at=last_session_at,
    )


def create_account(
    session: Session, actor: UserAccount, email: str, role: UserRole, name: str | None = None
) -> tuple[UserAccount, bool]:
    """Create an account that can only sign in after choosing a password from a mailed link."""
    normalised = email.strip().lower()
    if "@" not in normalised or normalised.startswith("@") or normalised.endswith("@"):
        raise ApiError(422, "invalid_email", "A valid email address is required.")
    existing = session.scalar(
        select(UserAccount.id).where(func.lower(UserAccount.email) == normalised)
    )
    if existing is not None:
        raise ApiError(409, "email_in_use", EMAIL_IN_USE)

    # Nobody holds this random password: only the single-use link can set one.
    user = UserAccount(
        email=normalised,
        name=_clean_name(name),
        password_hash=hash_password(secrets.token_urlsafe(32)),
        role=role,
    )
    session.add(user)
    session.flush()
    record(
        session,
        actor,
        "account_created",
        target=str(user.id),
        details={"email": user.email, "role": role.value},
    )
    session.commit()
    session.refresh(user)
    mail_sent = account_links.send_link(session, actor, user)
    return user, mail_sent


def send_account_link(session: Session, actor: UserAccount, user_id: uuid.UUID) -> bool:
    """Mail a fresh single-use link, so an expired invitation is never a dead end."""
    user = _get_account(session, user_id)
    if is_deactivated(user):
        raise ApiError(409, "account_deactivated", "The account is deactivated.")
    return account_links.send_link(session, actor, user)


def update_account(
    session: Session,
    actor: UserAccount,
    user_id: uuid.UUID,
    role: UserRole | None = None,
    name: str | None = None,
    *,
    name_set: bool = False,
) -> UserAccount:
    """Change the role, the name, or both. An omitted field keeps its value."""
    user = _get_account(session, user_id)
    role_changed = role is not None and role != user.role
    if role_changed and user.id == actor.id:
        raise ApiError(409, "cannot_change_own_role", "You cannot change your own role.")

    clean_name = _clean_name(name) if name_set else None
    name_changed = name_set and clean_name != user.name
    if not role_changed and not name_changed:
        return user

    details: dict[str, object] = {"email": user.email}
    if role_changed:
        assert role is not None
        user.role = role
        details["role"] = role.value
    if name_changed:
        user.name = clean_name
        details["name"] = clean_name
    record(
        session,
        actor,
        "account_role_changed" if role_changed else "account_updated",
        target=str(user.id),
        details=details,
    )
    session.commit()
    return user


def reset_totp(session: Session, actor: UserAccount, user_id: uuid.UUID) -> UserAccount:
    """Clear TOTP enrolment so an administrator who lost their device can enrol again."""
    user = _get_account(session, user_id)
    if user.id == actor.id:
        raise ApiError(409, "cannot_reset_own_totp", "You cannot reset your own TOTP.")
    user.totp_secret = None
    user.totp_confirmed_at = None
    user.last_totp_step = None
    session.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == user.id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=datetime.now(UTC))
    )
    record(
        session,
        actor,
        "totp_reset",
        target=str(user.id),
        details={"email": user.email},
    )
    session.commit()
    return user


def lock_account(session: Session, actor: UserAccount, user_id: uuid.UUID) -> UserAccount:
    """Deactivate an account: block sign-in and revoke every refresh token."""
    user = _get_account(session, user_id)
    if user.id == actor.id:
        raise ApiError(409, "cannot_lock_own_account", "You cannot lock your own account.")
    user.locked_until = LOCKED_UNTIL
    session.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == user.id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=datetime.now(UTC))
    )
    record(
        session,
        actor,
        "account_deactivated",
        target=str(user.id),
        details={"email": user.email},
    )
    session.commit()
    return user


def unlock_account(session: Session, actor: UserAccount, user_id: uuid.UUID) -> UserAccount:
    """Clear either an admin deactivation or an automatic login-failure lockout."""
    user = _get_account(session, user_id)
    was_deactivated = is_deactivated(user)
    user.locked_until = None
    user.failed_logins = 0
    record(
        session,
        actor,
        "account_reactivated" if was_deactivated else "account_unlocked",
        target=str(user.id),
        details={"email": user.email},
    )
    session.commit()
    return user


def _study_adherence(session: Session, study: Study) -> tuple[float | None, str | None]:
    """The percentage the study overview shows, and the period it covers.

    A draft or team study has no participant prompt adherence, so the list shows a dash.
    """
    if study.status == StudyStatus.DRAFT or study.kind == StudyKind.TEAM:
        return None, None
    detail = overview_service.study_overview(session, study.id)
    key, period = (
        ("adherence_study", "final")
        if study.status == StudyStatus.CLOSED
        else ("adherence_today", "today")
    )
    adherence = detail[key]
    if not isinstance(adherence, dict) or adherence.get("percentage") is None:
        return None, period
    return float(adherence["percentage"]), period


def study_overview(session: Session) -> list[StudyOverview]:
    """Every study with its team, owner and the counts of FR-42."""
    studies = list(session.scalars(select(Study).order_by(Study.title, Study.id)))
    if not studies:
        return []

    ids = [study.id for study in studies]
    rows = session.execute(
        select(StudyMember, UserAccount)
        .join(UserAccount, UserAccount.id == StudyMember.user_id)
        .where(StudyMember.study_id.in_(ids))
        .order_by(StudyMember.study_id, UserAccount.email)
    ).all()
    teams: dict[uuid.UUID, list[tuple[StudyMember, UserAccount]]] = defaultdict(list)
    for member, account in rows:
        teams[member.study_id].append((member, account))

    # Count only researcher-visible participants and entries, matching the rest of the portal.
    participant_counts = dict(
        session.execute(
            select(Participant.study_id, func.count())
            .where(
                Participant.study_id.in_(ids),
                Participant.status.in_(RESEARCHER_VISIBLE_STATUSES),
            )
            .group_by(Participant.study_id)
        ).all()
    )
    active_counts = dict(
        session.execute(
            select(Participant.study_id, func.count())
            .where(
                Participant.study_id.in_(ids),
                Participant.status == ParticipantStatus.ACTIVE,
            )
            .group_by(Participant.study_id)
        ).all()
    )
    entry_counts = dict(
        session.execute(
            select(Participant.study_id, func.count(Entry.id))
            .join(Entry, Entry.participant_id == Participant.id)
            .where(
                Participant.study_id.in_(ids),
                Participant.status.in_(RESEARCHER_VISIBLE_STATUSES),
            )
            .group_by(Participant.study_id)
        ).all()
    )

    overviews: list[StudyOverview] = []
    for study in studies:
        team = teams.get(study.id, [])
        owner = next(
            (
                account.email
                for member, account in team
                if member.role == StudyRole.PRINCIPAL_INVESTIGATOR
            ),
            None,
        )
        adherence_percentage, adherence_period = _study_adherence(session, study)
        overviews.append(
            StudyOverview(
                study=study,
                team=team,
                owner_email=owner,
                participants=participant_counts.get(study.id, 0),
                active_participants=active_counts.get(study.id, 0),
                entries=entry_counts.get(study.id, 0),
                adherence_percentage=adherence_percentage,
                adherence_period=adherence_period,
            )
        )
    return overviews


def _audit_search(term: str):
    """Rows whose actor name or email, pseudonym, or study title match the term.

    The search never follows an alias or a study to every row of the participant account behind
    it: that would let an administrator link the pseudonyms of one person across studies
    (FR-104, NFR-77). A pseudonym matches only the rows of participants with that alias, and a
    study title only the rows whose target or details name that study.
    """
    # Escape LIKE wildcards so a search for "%" or "_" doesn't match every row.
    escaped = term.lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    pattern = f"%{escaped}%"

    def contains(column):
        return column.like(pattern, escape="\\")

    user_ids = select(UserAccount.id).where(
        or_(contains(func.lower(UserAccount.name)), contains(func.lower(UserAccount.email)))
    )
    participant_ids = select(Participant.id).where(contains(func.lower(Participant.alias)))
    study_ids_text = select(cast(Study.id, Text)).where(contains(func.lower(Study.title)))
    return or_(
        AuditLog.actor_id.in_(user_ids),
        AuditLog.actor_id.in_(participant_ids),
        contains(func.lower(AuditLog.details.op("->>")("email"))),
        AuditLog.target.in_(study_ids_text),
        AuditLog.details.op("->>")("study_id").in_(study_ids_text),
    )


def list_audit(
    session: Session,
    *,
    actor_type: AuditActorType | None = None,
    action: str | None = None,
    q: str | None = None,
    study_id: uuid.UUID | None = None,
    since: datetime | date | None = None,
    until: datetime | date | None = None,
    cursor: int | None = None,
    limit: int = 50,
) -> AuditPage:
    """Filter and keyset-paginate the audit log newest-first."""
    conditions = []
    if actor_type is not None:
        conditions.append(AuditLog.actor_type == actor_type)
    if action:
        # One option of the filter may stand for more than one action code when the two mean
        # the same thing to the administrator.
        codes = [code.strip() for code in action.split(",") if code.strip()]
        if len(codes) == 1:
            conditions.append(AuditLog.action == codes[0])
        elif codes:
            conditions.append(AuditLog.action.in_(codes))
    if q and q.strip():
        conditions.append(_audit_search(q.strip()))
    if study_id is not None:
        conditions.append(
            or_(
                AuditLog.target == str(study_id),
                AuditLog.details.op("->>")("study_id") == str(study_id),
            )
        )
    if since is not None:
        conditions.append(AuditLog.at >= _bound_as_utc(since, end_of_day=False))
    if until is not None:
        conditions.append(AuditLog.at <= _bound_as_utc(until, end_of_day=True))

    total = session.scalar(select(func.count()).select_from(AuditLog).where(*conditions)) or 0
    if cursor is not None:
        conditions.append(AuditLog.id < cursor)

    # Fetch limit + 1 rows so we know whether a next page exists without a second query.
    rows = list(
        session.scalars(
            select(AuditLog).where(*conditions).order_by(AuditLog.id.desc()).limit(limit + 1)
        )
    )
    has_more = len(rows) > limit
    events = rows[:limit]
    return AuditPage(
        events=events,
        next_cursor=events[-1].id if has_more and events else None,
        total=total,
        page_count=(total + limit - 1) // limit,
    )


def actor_names(
    session: Session, events: list[AuditLog]
) -> dict[tuple[AuditActorType, uuid.UUID], str]:
    """Display names for the actors of these rows: the account name or email, or the alias."""
    user_ids = {
        event.actor_id
        for event in events
        if event.actor_id is not None and event.actor_type == AuditActorType.USER
    }
    participant_ids = {
        event.actor_id
        for event in events
        if event.actor_id is not None and event.actor_type == AuditActorType.PARTICIPANT
    }
    labels: dict[tuple[AuditActorType, uuid.UUID], str] = {}

    if user_ids:
        for user_id, name, email in session.execute(
            select(UserAccount.id, UserAccount.name, UserAccount.email).where(
                UserAccount.id.in_(user_ids)
            )
        ):
            display = name.strip() if name else ""
            labels[(AuditActorType.USER, user_id)] = display or email

    if participant_ids:
        for participant_id, alias in session.execute(
            select(Participant.id, Participant.alias).where(Participant.id.in_(participant_ids))
        ):
            labels[(AuditActorType.PARTICIPANT, participant_id)] = alias or str(participant_id)[:8]
    return labels


def target_labels(session: Session, events: list[AuditLog]) -> dict[str, tuple[str, str]]:
    """Resolve each raw target id to a kind and the name the screen shows.

    The word before the name belongs to the dashboard dictionary, so the kind travels apart.
    An account target is a team account, a study target is a study, and a participant target is
    a pseudonym. The alias of an erased participant is read from the audit row itself, because
    the participant row no longer exists.
    """
    targets = {
        event.target
        for event in events
        if event.target is not None and _uuid_or_none(event.target) is not None
    }
    if not targets:
        return {}
    ids = {uuid.UUID(target) for target in targets}
    labels: dict[str, tuple[str, str]] = {}

    for user_id, name, email in session.execute(
        select(UserAccount.id, UserAccount.name, UserAccount.email).where(UserAccount.id.in_(ids))
    ):
        display = name.strip() if name else ""
        labels[str(user_id)] = ("account", display or email)
    for study_id, title in session.execute(select(Study.id, Study.title).where(Study.id.in_(ids))):
        labels[str(study_id)] = ("study", title)
    for participant_id, alias in session.execute(
        select(Participant.id, Participant.alias).where(Participant.id.in_(ids))
    ):
        if alias:
            labels[str(participant_id)] = ("participant", alias)

    for event in events:
        if event.target in labels or not isinstance(event.details, dict):
            continue
        alias = event.details.get("alias")
        if isinstance(alias, str) and alias.strip():
            labels[event.target] = ("participant", alias.strip())
    return labels


def actor_study_titles(session: Session, events: list[AuditLog]) -> dict[uuid.UUID, str]:
    """The study title of each participant actor, for the target column of the audit page."""
    participant_ids = {
        event.actor_id
        for event in events
        if event.actor_id is not None and event.actor_type == AuditActorType.PARTICIPANT
    }
    if not participant_ids:
        return {}
    rows = session.execute(
        select(Participant.id, Study.title)
        .join(Study, Study.id == Participant.study_id)
        .where(Participant.id.in_(participant_ids))
    )
    return {participant_id: title for participant_id, title in rows}


def _uuid_or_none(value: object) -> uuid.UUID | None:
    if not isinstance(value, str):
        return None
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


def _count(value: object) -> int:
    return value if isinstance(value, int) else 0


def _request_participants(
    session: Session, request_ids: set[uuid.UUID]
) -> dict[uuid.UUID, uuid.UUID]:
    """The participant behind each done request, read from the audit row the request wrote.

    The request loses its participant id when the participant is erased (``ON DELETE SET NULL``),
    so the ``erasure_request_done`` row is what still links the two.
    """
    if not request_ids:
        return {}
    rows = session.execute(
        select(AuditLog.target, AuditLog.details).where(
            AuditLog.action == REQUEST_DONE_ACTION,
            AuditLog.details.op("->>")("request_id").in_(
                [str(request_id) for request_id in request_ids]
            ),
        )
    )
    pairs: dict[uuid.UUID, uuid.UUID] = {}
    for target, details in rows:
        request_id = _uuid_or_none((details or {}).get("request_id"))
        participant_id = _uuid_or_none(target)
        if request_id is not None and participant_id is not None:
            pairs[request_id] = participant_id
    return pairs


def _encode_erasure_cursor(at: datetime, kind: str, audit_id: int, request_id: str) -> str:
    """Pack the 4-part keyset tuple of the merged erasure union into an opaque cursor."""
    raw = f"{_as_utc(at).isoformat()}|{kind}|{audit_id}|{request_id}"
    return base64.urlsafe_b64encode(raw.encode("utf-8")).decode("ascii").rstrip("=")


def _decode_erasure_cursor(value: str) -> tuple[datetime, str, int, str]:
    """Decode and validate a completed-erasures keyset cursor."""
    try:
        padded = value + "=" * (-len(value) % 4)
        raw = base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8")
        timestamp, kind, audit_part, request_id = raw.split("|", 3)
        if kind not in ("audit", "request"):
            raise ValueError("unknown cursor kind")
        return (_as_utc(datetime.fromisoformat(timestamp)), kind, int(audit_part), request_id)
    except (ValueError, UnicodeDecodeError) as exc:
        raise ApiError(400, "invalid_cursor", "The cursor is invalid.") from exc


def list_erasures(
    session: Session,
    *,
    cursor: str | None = None,
    limit: int = COMPLETED_ERASURES_LIMIT,
) -> ErasureListing:
    """Erasures scheduled from the app (read only) and the erasures already run.

    A team request keeps its alias and counts after the erasure and is shown from its own row;
    the ``participant_erased`` audit row of that erasure is excluded by sub-query on every page so
    the list never shows it twice. Both sources are merged and keyset-paginated by time so every
    page respects ``limit`` with no duplicates or gaps.
    """
    scheduled = list(
        session.scalars(
            select(Participant)
            .where(Participant.status == ParticipantStatus.ERASURE_SCHEDULED)
            .order_by(Participant.erasure_due_at.asc().nulls_last(), Participant.id)
        )
    )

    done_audit = aliased(AuditLog)
    linked_via_done_audit = exists(
        select(1)
        .select_from(done_audit)
        .join(
            ErasureRequest,
            cast(ErasureRequest.id, Text) == done_audit.details.op("->>")("request_id"),
        )
        .where(
            ErasureRequest.status == "done",
            done_audit.action == REQUEST_DONE_ACTION,
            done_audit.target == AuditLog.target,
        )
    )
    linked_via_participant = exists(
        select(1)
        .select_from(ErasureRequest)
        .where(
            ErasureRequest.status == "done",
            ErasureRequest.participant_id.is_not(None),
            cast(ErasureRequest.participant_id, Text) == AuditLog.target,
        )
    )

    requests_q = select(
        func.coalesce(ErasureRequest.done_at, ErasureRequest.created_at).label("at"),
        cast(literal("request"), Text).label("kind"),
        cast(literal(0), BigInteger).label("audit_id"),
        cast(ErasureRequest.id, Text).label("request_id"),
    ).where(ErasureRequest.status == "done")

    audits_q = select(
        AuditLog.at.label("at"),
        cast(literal("audit"), Text).label("kind"),
        AuditLog.id.label("audit_id"),
        cast(literal(""), Text).label("request_id"),
    ).where(
        AuditLog.action == ERASED_ACTION,
        ~linked_via_done_audit,
        ~linked_via_participant,
    )

    # Use the same 4-column tuple in SQL as the sort order so keyset pagination stays exact across
    # ties between requests and standalone audit rows.
    combined = union_all(requests_q, audits_q).subquery()
    statement = select(
        combined.c.at, combined.c.kind, combined.c.audit_id, combined.c.request_id
    )
    if cursor is not None:
        cursor_at, cursor_kind, cursor_audit_id, cursor_request_id = _decode_erasure_cursor(cursor)
        statement = statement.where(
            tuple_(
                combined.c.at, combined.c.kind, combined.c.audit_id, combined.c.request_id
            )
            < (cursor_at, cursor_kind, cursor_audit_id, cursor_request_id)
        )

    page_rows = list(
        session.execute(
            statement.order_by(
                combined.c.at.desc(),
                combined.c.kind.desc(),
                combined.c.audit_id.desc(),
                combined.c.request_id.desc(),
            ).limit(limit + 1)
        ).all()
    )
    has_more = len(page_rows) > limit
    page_rows = page_rows[:limit]

    request_ids = {uuid.UUID(row.request_id) for row in page_rows if row.kind == "request"}
    audit_ids = {int(row.audit_id) for row in page_rows if row.kind == "audit"}

    requests_by_id: dict[uuid.UUID, ErasureRequest] = {}
    request_participants: dict[uuid.UUID, uuid.UUID] = {}
    request_audits: dict[uuid.UUID, AuditLog] = {}
    if request_ids:
        requests_by_id = {
            request.id: request
            for request in session.scalars(
                select(ErasureRequest).where(ErasureRequest.id.in_(request_ids))
            )
        }
        request_participants = _request_participants(session, request_ids)
        if request_participants:
            audits = session.scalars(
                select(AuditLog).where(
                    AuditLog.action == ERASED_ACTION,
                    AuditLog.target.in_(
                        [str(participant_id) for participant_id in request_participants.values()]
                    ),
                )
            )
            request_audits = {
                uuid.UUID(audit.target): audit for audit in audits if audit.target is not None
            }

    audits_by_id: dict[int, AuditLog] = {}
    if audit_ids:
        audits_by_id = {
            row.id: row
            for row in session.scalars(select(AuditLog).where(AuditLog.id.in_(audit_ids)))
        }

    completed: list[CompletedErasure] = []
    for entry in page_rows:
        if entry.kind == "request":
            request = requests_by_id.get(uuid.UUID(entry.request_id))
            if request is None:
                continue
            participant_id = request_participants.get(request.id) or request.participant_id
            audit = request_audits.get(participant_id) if participant_id is not None else None
            audit_details = (audit.details or {}) if audit is not None else {}
            # The audit row of the erasure carries the real counts; the request keeps them too,
            # but an older row may be missing them.
            entries = (
                _count(audit_details.get("entries"))
                if "entries" in audit_details
                else (request.entries or 0)
            )
            files = (
                _count(audit_details.get("files"))
                if "files" in audit_details
                else (request.files or 0)
            )
            actor_type = (
                AuditActorType.USER if request.done_by is not None else AuditActorType.SYSTEM
            )
            completed.append(
                CompletedErasure(
                    participant_id=participant_id,
                    alias=request.participant_alias,
                    study_id=request.study_id,
                    actor_type=actor_type,
                    actor_id=request.done_by,
                    at=_as_utc(request.done_at or request.created_at),
                    entries=entries,
                    files=files,
                )
            )
        else:
            row = audits_by_id.get(int(entry.audit_id))
            if row is None:
                continue
            details = row.details or {}
            alias = details.get("alias")
            completed.append(
                CompletedErasure(
                    participant_id=_uuid_or_none(row.target),
                    alias=alias.strip() if isinstance(alias, str) and alias.strip() else None,
                    study_id=_uuid_or_none(details.get("study_id")),
                    actor_type=row.actor_type,
                    actor_id=row.actor_id,
                    at=_as_utc(row.at),
                    entries=_count(details.get("entries")),
                    files=_count(details.get("files")),
                )
            )

    next_cursor = None
    if has_more and page_rows:
        last = page_rows[-1]
        next_cursor = _encode_erasure_cursor(
            last.at, str(last.kind), int(last.audit_id), str(last.request_id)
        )

    return ErasureListing(
        scheduled=scheduled,
        completed=completed,
        next_cursor=next_cursor,
    )


def user_names(session: Session, user_ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    """The display name or email of each account, for the actor of a completed erasure."""
    if not user_ids:
        return {}
    names: dict[uuid.UUID, str] = {}
    for user_id, name, email in session.execute(
        select(UserAccount.id, UserAccount.name, UserAccount.email).where(
            UserAccount.id.in_(user_ids)
        )
    ):
        display = name.strip() if name else ""
        names[user_id] = display or email
    return names


def study_titles(session: Session, study_ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not study_ids:
        return {}
    return dict(session.execute(select(Study.id, Study.title).where(Study.id.in_(study_ids))).all())


def study_metadata(
    session: Session, study_ids: set[uuid.UUID]
) -> dict[uuid.UUID, tuple[str, StudyStatus, date | None]]:
    if not study_ids:
        return {}
    rows = session.execute(
        select(Study.id, Study.title, Study.status, Study.ends_on).where(Study.id.in_(study_ids))
    ).all()
    return {study_id: (title, status, ends_on) for study_id, title, status, ends_on in rows}


def detail_study_titles(session: Session, events: list[AuditLog]) -> dict[str, str]:
    """Batch-resolve study_id values in audit details for events without a resolved target."""
    ids: set[uuid.UUID] = set()
    for event in events:
        if isinstance(event.details, dict):
            study_id = _uuid_or_none(event.details.get("study_id"))
            if study_id is not None:
                ids.add(study_id)
    if not ids:
        return {}
    return {str(study_id): title for study_id, title in study_titles(session, ids).items()}


def _bound_as_utc(value: datetime | date, *, end_of_day: bool) -> datetime:
    if isinstance(value, datetime):
        return _as_utc(value)
    # Lisbon switches to UTC+1 in March, so never replace this with UTC midnight.
    boundary = time.max if end_of_day else time.min
    return datetime.combine(value, boundary, tzinfo=ZoneInfo("Europe/Lisbon")).astimezone(UTC)


def _as_utc(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)
