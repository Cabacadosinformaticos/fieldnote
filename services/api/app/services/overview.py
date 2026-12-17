"""Counts and alerts for the study overview page.

Called by the study overview endpoint; aggregates prompts, entries, participants and researcher
alerts in a small fixed number of grouped queries.
"""

import uuid
from collections import Counter, defaultdict
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import (
    Activity,
    Entry,
    InviteCode,
    MediaObject,
    Participant,
    PoolInvitation,
    Prompt,
    Study,
)
from app.models.enums import (
    InviteCodeKind,
    MediaStatus,
    ParticipantStatus,
    PoolInvitationStatus,
    PromptStatus,
)
from app.services.entries_read import LATE_THRESHOLD, RESEARCHER_VISIBLE_STATUSES

LAST_ENTRIES_LIMIT = 10
OVERVIEW_DAYS_LIMIT = 60
ALERT_WINDOW = timedelta(hours=24)

_COUNTED_STATUSES = (
    ParticipantStatus.ACTIVE,
    ParticipantStatus.PENDING_APPROVAL,
    ParticipantStatus.DECLINED,
    ParticipantStatus.WITHDRAWN,
    ParticipantStatus.REMOVED,
)


def _timezone(name: str) -> ZoneInfo:
    # Fall back to UTC if a bad IANA string ever slipped into the DB so the page still loads.
    try:
        return ZoneInfo(name)
    except ZoneInfoNotFoundError:
        return ZoneInfo("UTC")


def _local_day_bounds(day: date, timezone: ZoneInfo) -> tuple[datetime, datetime]:
    """UTC [start, end) bounds for one local calendar day, accounting for DST shifts."""
    start = datetime.combine(day, time.min, tzinfo=timezone).astimezone(UTC)
    end = (datetime.combine(day, time.min, tzinfo=timezone) + timedelta(days=1)).astimezone(UTC)
    return start, end


def _adherence(statuses: Counter, shown: int, opened: int) -> dict[str, object]:
    """Compute adherence from prompts that actually went out (matches studies.py)."""
    answered = statuses.get(PromptStatus.ANSWERED, 0)
    sent = statuses.get(PromptStatus.SENT, 0)
    expired = statuses.get(PromptStatus.EXPIRED, 0)
    planned = statuses.get(PromptStatus.PLANNED, 0)
    # só conta o que já saiu; os planned ainda não entram na conta
    denominator = answered + sent + expired
    return {
        "answered": answered,
        "sent": sent,
        "shown": shown,
        "opened": opened,
        "expired": expired,
        "planned": planned,
        "percentage": round(answered * 100 / denominator, 1) if denominator else 0.0,
    }


def _visible_entry_clause(study_id: uuid.UUID):
    """Filter out pending, declined and erasure-scheduled participants from study metrics."""
    return (
        Participant.study_id == study_id,
        Participant.status.in_(RESEARCHER_VISIBLE_STATUSES),
    )


def _study_days(study: Study, today: date) -> list[date]:
    """Local dates from starts_on up to today, capped at the last OVERVIEW_DAYS_LIMIT days."""
    if study.starts_on is None or study.starts_on > today:
        return []
    start = max(study.starts_on, today - timedelta(days=OVERVIEW_DAYS_LIMIT - 1))
    return [start + timedelta(days=offset) for offset in range((today - start).days + 1)]


def study_overview(session: Session, study_id: uuid.UUID) -> dict[str, object]:
    """Build the full overview payload (counts, daily series, recent entries and alerts)."""
    study = session.get(Study, study_id)
    if study is None:
        raise ApiError(404, "study_not_found", "The study does not exist.")

    timezone = _timezone(study.timezone)
    now = datetime.now(UTC)
    today = now.astimezone(timezone).date()
    days_dates = _study_days(study, today)
    day_counts: dict[date, Counter] = defaultdict(Counter)
    day_shown: Counter = Counter()
    day_opened: Counter = Counter()
    study_statuses: Counter = Counter()
    study_shown = 0
    study_opened = 0

    # Aggregate prompt lifecycle counts in one query. People who left keep their past days, but
    # from today on only active participants count, so the totals match the plan page.
    prompt_rows = session.execute(
        select(
            Prompt.plan_date,
            Prompt.status,
            func.count(),
            func.count(Prompt.shown_at),
            func.count(Prompt.opened_at),
        )
        .join(Participant, Participant.id == Prompt.participant_id)
        .where(
            Participant.study_id == study_id,
            Participant.status.in_(RESEARCHER_VISIBLE_STATUSES),
            or_(
                Participant.status == ParticipantStatus.ACTIVE,
                Prompt.plan_date < today,
            ),
        )
        .group_by(Prompt.plan_date, Prompt.status)
    ).all()
    for plan_date, status, count, shown, opened in prompt_rows:
        study_statuses[status] += count
        # Unplanned prompts never left the scheduler, so ignore any stale shown/opened timestamps.
        if status != PromptStatus.UNPLANNED:
            study_shown += shown
            study_opened += opened
        # Always populate today even when days_dates is empty (e.g. study starts in the future).
        if plan_date == today or plan_date in days_dates:
            day_counts[plan_date][status] += count
            if status != PromptStatus.UNPLANNED:
                day_shown[plan_date] += shown
                day_opened[plan_date] += opened

    # Participant breakdown intentionally omits erasure_scheduled (counted only via _COUNTED_STATUSES).
    participant_counts = Counter(
        dict(
            session.execute(
                select(Participant.status, func.count())
                .where(Participant.study_id == study_id)
                .group_by(Participant.status)
            ).all()
        )
    )
    counts = {status: participant_counts.get(status, 0) for status in _COUNTED_STATUSES}

    # Map each entry's UTC recorded_at into its local study day inside SQL so we group once.
    # Yes, building a big CASE expression for 60 days looks weird, but it keeps the breakdown in one query.
    entry_dates = days_dates if today in days_dates else [today, *days_dates]
    day_conditions = []
    for day in entry_dates:
        start, end = _local_day_bounds(day, timezone)
        day_conditions.append(
            (and_(Entry.recorded_at >= start, Entry.recorded_at < end), day)
        )
    local_day = case(*day_conditions, else_=None) if day_conditions else case((False, None))
    is_free = Entry.prompt_id.is_(None)
    is_late = Entry.received_at > Entry.recorded_at + LATE_THRESHOLD
    entry_rows = session.execute(
        select(
            Entry.entry_type,
            Entry.activity_id,
            Activity.title,
            is_free,
            is_late,
            local_day,
            func.count(),
        )
        .select_from(Entry)
        .join(Participant, Participant.id == Entry.participant_id)
        .outerjoin(Activity, Activity.id == Entry.activity_id)
        .where(*_visible_entry_clause(study_id))
        .group_by(
            Entry.entry_type,
            Entry.activity_id,
            Activity.title,
            is_free,
            is_late,
            local_day,
        )
    ).all()
    type_totals: Counter = Counter()
    activity_totals: dict[uuid.UUID, dict[str, object]] = {}
    entries_total = 0
    today_entries = 0
    today_answered = 0
    today_free = 0
    late_total = 0
    free_entries_by_day: Counter = Counter()
    for entry_type, activity_id, activity_title, free, late, entry_day, count in entry_rows:
        entries_total += count
        type_totals[entry_type] += count
        if late:
            late_total += count
        if activity_id is not None:
            activity = activity_totals.setdefault(
                activity_id,
                {
                    "activity_id": activity_id,
                    "title": activity_title or "",
                    "total": 0,
                    "free": 0,
                    "late": 0,
                },
            )
            activity["total"] += count
            if free:
                activity["free"] += count
            if late:
                activity["late"] += count
        if entry_day == today:
            today_entries += count
            if free:
                today_free += count
            else:
                today_answered += count
        if entry_day in days_dates and free:
            free_entries_by_day[entry_day] += count

    last_rows = session.execute(
        select(Entry, Participant.alias, Activity.title)
        .join(Participant, Participant.id == Entry.participant_id)
        .outerjoin(Activity, Activity.id == Entry.activity_id)
        .where(*_visible_entry_clause(study_id))
        .order_by(Entry.recorded_at.desc(), Entry.id.desc())
        .limit(LAST_ENTRIES_LIMIT)
    ).all()
    last_entries = [
        {
            "id": entry.id,
            "participant_id": entry.participant_id,
            "participant_alias": alias,
            "activity_id": entry.activity_id,
            "activity_title": activity_title,
            "prompt_id": entry.prompt_id,
            "entry_type": entry.entry_type,
            "recorded_at": entry.recorded_at,
            "received_at": entry.received_at,
        }
        for entry, alias, activity_title in last_rows
    ]

    # Build the researcher alerts list: waiting approvals, broken media, unplanned slots, expiring codes/invites.
    alerts: list[dict[str, object]] = []
    pending = session.scalars(
        select(Participant)
        .where(
            Participant.study_id == study_id,
            Participant.status == ParticipantStatus.PENDING_APPROVAL,
        )
        .order_by(Participant.entered_at, Participant.id)
    )
    for participant in pending:
        alerts.append(
            {
                "kind": "pending_approval",
                "participant_id": participant.id,
                "alias": participant.alias,
                "entered_at": participant.entered_at,
            }
        )

    # Group by entry so an entry with two failed attachments raises only one alert.
    failed_media = session.execute(
        select(Entry.id, Participant.alias, Activity.title)
        .join(MediaObject, MediaObject.entry_id == Entry.id)
        .join(Participant, Participant.id == Entry.participant_id)
        .outerjoin(Activity, Activity.id == Entry.activity_id)
        .where(
            *_visible_entry_clause(study_id),
            MediaObject.status == MediaStatus.FAILED,
        )
        .group_by(Entry.id, Participant.alias, Activity.title)
        .order_by(Entry.id)
    )
    for entry_id, alias, activity_title in failed_media:
        alerts.append(
            {
                "kind": "failed_media",
                "entry_id": entry_id,
                "alias": alias,
                "activity_title": activity_title,
            }
        )

    unplanned_today = day_counts[today].get(PromptStatus.UNPLANNED, 0)
    if unplanned_today:
        alerts.append({"kind": "unplanned_prompts", "count": unplanned_today})

    # Warn about study codes expiring in the next 24h only when people are still waiting on them.
    alert_deadline = now + ALERT_WINDOW
    ending_codes = session.execute(
        select(
            InviteCode.name,
            InviteCode.expires_at,
            func.count(Participant.id),
        )
        .join(Participant, Participant.admitted_by_code_id == InviteCode.id)
        .where(
            InviteCode.study_id == study_id,
            InviteCode.kind == InviteCodeKind.STUDY,
            InviteCode.active.is_(True),
            InviteCode.expires_at > now,
            InviteCode.expires_at <= alert_deadline,
            Participant.status == ParticipantStatus.PENDING_APPROVAL,
        )
        .group_by(InviteCode.id, InviteCode.name, InviteCode.expires_at)
        .order_by(InviteCode.expires_at, InviteCode.id)
    )
    for name, expires_at, waiting_count in ending_codes:
        alerts.append(
            {
                "kind": "code_ending",
                "code_name": name,
                "ends_at": expires_at,
                "waiting_count": waiting_count,
            }
        )

    expiring_invitations = session.scalar(
        select(func.count())
        .select_from(PoolInvitation)
        .where(
            PoolInvitation.study_id == study_id,
            PoolInvitation.status == PoolInvitationStatus.SENT,
            PoolInvitation.expires_at > now,
            PoolInvitation.expires_at <= alert_deadline,
        )
    ) or 0
    if expiring_invitations:
        alerts.append({"kind": "invitation_expiring", "count": expiring_invitations})

    days = []
    for day in days_dates:
        statuses = day_counts[day]
        days.append(
            {
                "date": day,
                "answered": statuses.get(PromptStatus.ANSWERED, 0),
                "expired": statuses.get(PromptStatus.EXPIRED, 0),
                "sent_pending": statuses.get(PromptStatus.SENT, 0),
                "planned": statuses.get(PromptStatus.PLANNED, 0),
                "unplanned": statuses.get(PromptStatus.UNPLANNED, 0),
                "free_entries": free_entries_by_day[day],
            }
        )

    today_statuses = day_counts[today]
    return {
        "study_id": study.id,
        "date": today,
        "timezone": study.timezone,
        "participants": {
            "total": sum(counts.values()),
            "active": counts[ParticipantStatus.ACTIVE],
            "pending_approval": counts[ParticipantStatus.PENDING_APPROVAL],
            "declined": counts[ParticipantStatus.DECLINED],
            "withdrawn": counts[ParticipantStatus.WITHDRAWN],
            "removed": counts[ParticipantStatus.REMOVED],
        },
        "entries": {
            "total": entries_total,
            "today": today_entries,
            "today_answered": today_answered,
            "today_free": today_free,
        },
        "adherence_today": _adherence(
            today_statuses, day_shown[today], day_opened[today]
        ),
        "adherence_study": _adherence(study_statuses, study_shown, study_opened),
        "days": days,
        "entries_by_type": dict(sorted(type_totals.items(), key=lambda item: item[0].value)),
        "entries_by_activity": sorted(
            activity_totals.values(),
            key=lambda item: (item["title"], str(item["activity_id"])),
        ),
        "late_total": late_total,
        "last_entries": last_entries,
        "alerts": alerts,
    }
