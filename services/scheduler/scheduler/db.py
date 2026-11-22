"""Every SQL statement of the scheduler service.

The pure planner never touches PostgreSQL; this module is the only place with SQL and the only
place that knows the table and column names of the API schema. Connections are in autocommit
mode, and multi-statement operations open an explicit transaction.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time
from uuid import UUID

import psycopg
from psycopg import Connection
from psycopg.types.json import Jsonb

from .model import DayPlan
from .settings import Settings


@dataclass(frozen=True)
class StudyRow:
    id: UUID
    status: str
    timezone: str
    max_prompts_per_day: int
    max_prompts_per_slot: int
    schedule_style: str
    starts_on: date | None
    ends_on: date | None


@dataclass(frozen=True)
class ActivityRow:
    id: UUID
    study_id: UUID
    entry_types: tuple[str, ...]
    prompts_per_day: int
    min_gap_minutes: int
    window_start: time
    window_end: time

    def __post_init__(self) -> None:
        object.__setattr__(self, "entry_types", tuple(self.entry_types))


@dataclass(frozen=True)
class ParticipantRow:
    id: UUID
    study_id: UUID
    availability_any_time: bool
    push_token: str | None
    locale: str | None


@dataclass(frozen=True)
class ParticipantDetailRow:
    id: UUID
    study_id: UUID
    status: str
    availability_any_time: bool


@dataclass(frozen=True)
class AvailabilityRow:
    participant_id: UUID
    start_time: time
    end_time: time
    weekdays: Sequence[int]


@dataclass(frozen=True)
class AvailabilityStateRow:
    participant_id: UUID
    any_time: bool
    start_time: time | None
    end_time: time | None
    weekdays: Sequence[int] | None


@dataclass(frozen=True)
class HistoryPromptRow:
    participant_id: UUID
    activity_id: UUID
    occurrence: int
    scheduled_at: datetime
    plan_date: date


@dataclass(frozen=True)
class ResponsePromptRow:
    participant_id: UUID
    scheduled_at: datetime
    status: str


@dataclass(frozen=True)
class PromptRow:
    id: UUID
    participant_id: UUID
    activity_id: UUID
    plan_date: date
    occurrence: int
    scheduled_at: datetime | None
    status: str


@dataclass(frozen=True)
class DuePromptRow:
    id: UUID
    participant_id: UUID
    push_token: str | None
    locale: str | None
    scheduled_at: datetime


@dataclass(frozen=True)
class PromptRequestRow:
    id: UUID
    study_id: UUID
    activity_id: UUID
    participant_id: UUID
    requested_at: datetime


@dataclass(frozen=True)
class LeaseRow:
    holder: str | None
    expires_at: datetime | None


@dataclass(frozen=True)
class ExternalPromptRow:
    study_id: UUID
    activity_id: UUID
    entry_types: tuple[str, ...]
    scheduled_at: datetime

    def __post_init__(self) -> None:
        object.__setattr__(self, "entry_types", tuple(self.entry_types))


def connect(settings: Settings) -> Connection:
    return psycopg.connect(
        settings.libpq_database_url,
        autocommit=True,
        connect_timeout=settings.database_connect_timeout_seconds,
    )


# Studies, activities, participants and availability


def load_running_studies(conn: Connection) -> list[StudyRow]:
    rows = conn.execute(
        """
        SELECT id, status, timezone, max_prompts_per_day, max_prompts_per_slot,
               schedule_style, starts_on, ends_on
        FROM study
        WHERE status = 'running'
        ORDER BY id
        """
    ).fetchall()
    return [StudyRow(*row) for row in rows]


def load_study(conn: Connection, study_id: UUID) -> StudyRow | None:
    row = conn.execute(
        """
        SELECT id, status, timezone, max_prompts_per_day, max_prompts_per_slot,
               schedule_style, starts_on, ends_on
        FROM study
        WHERE id = %s
        """,
        (study_id,),
    ).fetchone()
    return StudyRow(*row) if row is not None else None


def load_activities(conn: Connection, study_id: UUID) -> list[ActivityRow]:
    rows = conn.execute(
        """
        SELECT id, study_id, entry_types, prompts_per_day, min_gap_minutes, window_start,
               window_end
        FROM activity
        WHERE study_id = %s
        ORDER BY id
        """,
        (study_id,),
    ).fetchall()
    return [ActivityRow(*row) for row in rows]


def load_other_study_prompts(
    conn: Connection, study_id: UUID, start: datetime, end: datetime
) -> list[ExternalPromptRow]:
    """Prompts of the other running studies planned or sent in ``[start, end)``.

    The window is absolute time; the caller chooses it from its own study's day and converts
    each timestamp, so studies in different time zones still share one weighted slot capacity.
    """
    rows = conn.execute(
        """
        SELECT a.study_id, p.activity_id, a.entry_types, p.scheduled_at
        FROM prompt p
        JOIN activity a ON a.id = p.activity_id
        JOIN study s ON s.id = a.study_id
        WHERE a.study_id <> %s
          AND s.status = 'running'
          AND p.status IN ('planned', 'sent')
          AND p.scheduled_at >= %s
          AND p.scheduled_at < %s
        ORDER BY p.scheduled_at, p.id
        """,
        (study_id, start, end),
    ).fetchall()
    return [ExternalPromptRow(*row) for row in rows]


def load_active_participants(conn: Connection, study_id: UUID) -> list[ParticipantRow]:
    rows = conn.execute(
        """
        SELECT id, study_id, availability_any_time, push_token, locale
        FROM participant
        WHERE study_id = %s AND status = 'active'
        ORDER BY id
        """,
        (study_id,),
    ).fetchall()
    return [ParticipantRow(*row) for row in rows]


def load_participant(conn: Connection, participant_id: UUID) -> ParticipantDetailRow | None:
    row = conn.execute(
        """
        SELECT id, study_id, status, availability_any_time
        FROM participant
        WHERE id = %s
        """,
        (participant_id,),
    ).fetchone()
    return ParticipantDetailRow(*row) if row is not None else None


def clear_push_token(conn: Connection, participant_id: UUID, push_token: str) -> bool:
    """Clear a push token that Expo rejected, only if it is still the stored token."""
    cursor = conn.execute(
        """
        UPDATE participant
        SET push_token = NULL
        WHERE id = %s AND push_token = %s
        """,
        (participant_id, push_token),
    )
    return cursor.rowcount == 1


def load_availability(conn: Connection, participant_ids: Iterable[UUID]) -> list[AvailabilityRow]:
    ids = list(participant_ids)
    if not ids:
        return []
    rows = conn.execute(
        """
        SELECT participant_id, start_time, end_time, weekdays
        FROM availability
        WHERE participant_id = ANY(%s)
        ORDER BY participant_id, start_time, end_time, id
        """,
        (ids,),
    ).fetchall()
    return [AvailabilityRow(*row) for row in rows]


def load_availability_state(conn: Connection, study_id: UUID) -> list[AvailabilityStateRow]:
    """The availability of every active participant, for the change marker."""
    rows = conn.execute(
        """
        SELECT p.id, p.availability_any_time, a.start_time, a.end_time, a.weekdays
        FROM participant p
        LEFT JOIN availability a ON a.participant_id = p.id
        WHERE p.study_id = %s AND p.status = 'active'
        ORDER BY p.id, a.start_time, a.end_time, a.id
        """,
        (study_id,),
    ).fetchall()
    return [AvailabilityStateRow(*row) for row in rows]


# Plans, prompts and history


def load_planned_dates(
    conn: Connection,
    study_id: UUID,
    dates: Sequence[date],
    *,
    non_empty_only: bool = False,
) -> set[date]:
    if not dates:
        return set()
    if non_empty_only:
        rows = conn.execute(
            """
            SELECT DISTINCT plan_date
            FROM plan_run
            WHERE study_id = %s
              AND plan_date = ANY(%s)
              AND (planned > 0 OR unplanned > 0)
            """,
            (study_id, list(dates)),
        ).fetchall()
    else:
        rows = conn.execute(
            """
            SELECT DISTINCT plan_date
            FROM plan_run
            WHERE study_id = %s AND plan_date = ANY(%s)
            """,
            (study_id, list(dates)),
        ).fetchall()
    return {row[0] for row in rows}


def has_plan(
    conn: Connection, study_id: UUID, plan_date: date, *, non_empty_only: bool = False
) -> bool:
    if non_empty_only:
        row = conn.execute(
            """
            SELECT EXISTS(
                SELECT 1 FROM plan_run
                WHERE study_id = %s AND plan_date = %s AND (planned > 0 OR unplanned > 0)
            )
            """,
            (study_id, plan_date),
        ).fetchone()
    else:
        row = conn.execute(
            """
            SELECT EXISTS(
                SELECT 1 FROM plan_run WHERE study_id = %s AND plan_date = %s
            )
            """,
            (study_id, plan_date),
        ).fetchone()
    return bool(row and row[0])


def load_history(
    conn: Connection, participant_ids: Iterable[UUID], start: date, end: date
) -> list[HistoryPromptRow]:
    ids = list(participant_ids)
    if not ids or start > end:
        return []
    rows = conn.execute(
        """
        SELECT participant_id, activity_id, occurrence, scheduled_at, plan_date
        FROM prompt
        WHERE participant_id = ANY(%s)
          AND plan_date BETWEEN %s AND %s
          AND scheduled_at IS NOT NULL
          AND status <> 'unplanned'
        ORDER BY scheduled_at, id
        """,
        (ids, start, end),
    ).fetchall()
    return [HistoryPromptRow(*row) for row in rows]


def load_response_history(
    conn: Connection, participant_ids: Iterable[UUID], start: date, end: date
) -> list[ResponsePromptRow]:
    """Prompts that reached participants (sent, answered or expired) in ``[start, end]``."""
    ids = list(participant_ids)
    if not ids or start > end:
        return []
    rows = conn.execute(
        """
        SELECT participant_id, scheduled_at, status
        FROM prompt
        WHERE participant_id = ANY(%s)
          AND plan_date BETWEEN %s AND %s
          AND scheduled_at IS NOT NULL
          AND status IN ('sent', 'answered', 'expired')
        ORDER BY participant_id, scheduled_at, id
        """,
        (ids, start, end),
    ).fetchall()
    return [ResponsePromptRow(*row) for row in rows]


def load_prompts_on(
    conn: Connection, participant_ids: Iterable[UUID], plan_date: date
) -> list[PromptRow]:
    ids = list(participant_ids)
    if not ids:
        return []
    rows = conn.execute(
        """
        SELECT id, participant_id, activity_id, plan_date, occurrence, scheduled_at, status
        FROM prompt
        WHERE participant_id = ANY(%s) AND plan_date = %s
        ORDER BY participant_id, activity_id, occurrence
        """,
        (ids, plan_date),
    ).fetchall()
    return [PromptRow(*row) for row in rows]


def load_study_prompts_on(conn: Connection, study_id: UUID, plan_date: date) -> list[PromptRow]:
    """Every prompt of a study on ``plan_date``, across all participants and occurrences."""
    rows = conn.execute(
        """
        SELECT p.id, p.participant_id, p.activity_id, p.plan_date, p.occurrence, p.scheduled_at,
               p.status
        FROM prompt p
        JOIN activity a ON a.id = p.activity_id
        WHERE a.study_id = %s AND p.plan_date = %s
        ORDER BY p.participant_id, p.activity_id, p.occurrence
        """,
        (study_id, plan_date),
    ).fetchall()
    return [PromptRow(*row) for row in rows]


def write_plan(
    conn: Connection,
    study_id: UUID,
    plan: DayPlan,
    *,
    skip_keys: Iterable[tuple[str, str, int]] = (),
    lease: tuple[str, str] | None = None,
) -> bool:
    """Store one plan and its run record in one transaction.

    The unique key on (participant, activity, plan date, occurrence) makes the write idempotent.
    A prompt that is already sent, answered or expired is never overwritten. When ``lease`` is
    given as ``(name, holder)``, the lease is locked and confirmed inside the transaction before
    writing; if it was lost, nothing is written and ``False`` is returned.
    """
    skipped = set(skip_keys)
    insert = """
        INSERT INTO prompt
            (id, activity_id, participant_id, plan_date, occurrence, scheduled_at, status,
             unplanned_reason)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
        ON CONFLICT (participant_id, activity_id, plan_date, occurrence)
        DO UPDATE SET scheduled_at = EXCLUDED.scheduled_at,
                      status = EXCLUDED.status,
                      unplanned_reason = EXCLUDED.unplanned_reason
        WHERE prompt.status IN ('planned', 'unplanned')
    """
    planned = 0
    params: list[tuple[object, ...]] = []
    for prompt in plan.planned:
        key = (prompt.participant_id, prompt.activity_id, prompt.occurrence)
        if key in skipped:
            continue
        planned += 1
        params.append(
            (
                uuid.uuid4(),
                UUID(prompt.activity_id),
                UUID(prompt.participant_id),
                plan.plan_date,
                prompt.occurrence,
                prompt.scheduled_at,
                "planned",
                None,
            )
        )
    for prompt in plan.unplanned:
        key = (prompt.participant_id, prompt.activity_id, prompt.occurrence)
        if key in skipped:
            continue
        params.append(
            (
                uuid.uuid4(),
                UUID(prompt.activity_id),
                UUID(prompt.participant_id),
                plan.plan_date,
                prompt.occurrence,
                None,
                "unplanned",
                prompt.reason.value,
            )
        )

    with conn.transaction():
        if lease is not None and not lock_lease_if_held(conn, lease[0], lease[1]):
            return False
        if params:
            with conn.cursor() as cursor:
                cursor.executemany(insert, params)
        insert_plan_run(
            conn,
            study_id=study_id,
            plan=plan,
            planned=planned,
            unplanned=len(plan.unplanned),
        )
    return True


def insert_plan_run(
    conn: Connection, *, study_id: UUID, plan: DayPlan, planned: int, unplanned: int
) -> None:
    conn.execute(
        """
        INSERT INTO plan_run
            (id, study_id, plan_date, finished, nodes_expanded, planned, unplanned, solve_ms,
             score, cut_reason)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        """,
        (
            uuid.uuid4(),
            study_id,
            plan.plan_date,
            plan.finished,
            plan.nodes_expanded,
            planned,
            unplanned,
            plan.solve_ms,
            plan.score,
            plan.cut_reason.value if plan.cut_reason is not None else None,
        ),
    )
    # FR-68: one audit row per finished run, written with the run in the same transaction. The
    # actor is the system and the row never names a participant.
    conn.execute(
        """
        INSERT INTO audit_log (actor_type, actor_id, action, target, details, origin_client)
        VALUES ('system'::audit_actor_type, NULL, 'plan_completed', %s, %s, 'scheduled_task')
        """,
        (
            str(study_id),
            Jsonb(
                {
                    "planned": planned,
                    "unplanned": unplanned,
                    "seconds": round(plan.solve_ms / 1000, 1),
                    "search": "complete" if plan.finished else "cut",
                }
            ),
        ),
    )


# Immediate prompt requests


def load_pending_prompt_requests(conn: Connection, limit: int) -> list[PromptRequestRow]:
    rows = conn.execute(
        """
        SELECT id, study_id, activity_id, participant_id, requested_at
        FROM prompt_request
        WHERE status = 'pending'
        ORDER BY requested_at, id
        LIMIT %s
        """,
        (limit,),
    ).fetchall()
    return [PromptRequestRow(*row) for row in rows]


def lock_pending_prompt_request(conn: Connection, request_id: UUID) -> bool:
    """Lock a pending prompt request for update; returns False if already processed."""
    row = conn.execute(
        """
        SELECT id
        FROM prompt_request
        WHERE id = %s AND status = 'pending'
        FOR UPDATE
        """,
        (request_id,),
    ).fetchone()
    return row is not None


def complete_prompt_request_planned(
    conn: Connection,
    *,
    request_id: UUID,
    study_id: UUID,
    activity_id: UUID,
    participant_id: UUID,
    plan_date: date,
    occurrence: int,
    scheduled_at: datetime,
) -> UUID:
    """Create the immediate prompt, mark the request planned, and write the audit row."""
    prompt_id = uuid.uuid4()
    conn.execute(
        """
        INSERT INTO prompt
            (id, activity_id, participant_id, plan_date, occurrence, scheduled_at, status,
             unplanned_reason)
        VALUES (%s, %s, %s, %s, %s, %s, 'planned', NULL)
        """,
        (prompt_id, activity_id, participant_id, plan_date, occurrence, scheduled_at),
    )
    conn.execute(
        """
        UPDATE prompt_request
        SET status = 'planned', prompt_id = %s, reason = NULL, processed_at = now()
        WHERE id = %s AND status = 'pending'
        """,
        (prompt_id, request_id),
    )
    conn.execute(
        """
        INSERT INTO audit_log (actor_type, actor_id, action, target, details, origin_client)
        VALUES ('system'::audit_actor_type, NULL, 'prompt_request_processed', %s, %s,
                'scheduled_task')
        """,
        (
            str(study_id),
            Jsonb(
                {
                    "request_id": str(request_id),
                    "prompt_id": str(prompt_id),
                    "status": "planned",
                }
            ),
        ),
    )
    return prompt_id


def complete_prompt_request_unplanned(
    conn: Connection,
    *,
    request_id: UUID,
    study_id: UUID,
    reason: str,
) -> None:
    """Mark a prompt request unplanned with the blocking reason and write the audit row."""
    conn.execute(
        """
        UPDATE prompt_request
        SET status = 'unplanned', prompt_id = NULL, reason = %s, processed_at = now()
        WHERE id = %s AND status = 'pending'
        """,
        (reason, request_id),
    )
    conn.execute(
        """
        INSERT INTO audit_log (actor_type, actor_id, action, target, details, origin_client)
        VALUES ('system'::audit_actor_type, NULL, 'prompt_request_processed', %s, %s,
                'scheduled_task')
        """,
        (
            str(study_id),
            Jsonb(
                {
                    "request_id": str(request_id),
                    "status": "unplanned",
                    "reason": reason,
                }
            ),
        ),
    )


# Sending and expiry


def load_due_prompts(conn: Connection, at: datetime, limit: int) -> list[DuePromptRow]:
    rows = conn.execute(
        """
        SELECT p.id, p.participant_id, pt.push_token, pt.locale, p.scheduled_at
        FROM prompt p
        JOIN participant pt ON pt.id = p.participant_id
        JOIN study s ON s.id = pt.study_id
        WHERE p.status = 'planned'
          AND p.scheduled_at IS NOT NULL
          AND p.scheduled_at <= %s
          AND p.plan_date = (%s AT TIME ZONE s.timezone)::date
          AND s.status = 'running'
          AND pt.status = 'active'
        ORDER BY p.scheduled_at, p.id
        LIMIT %s
        """,
        (at, at, limit),
    ).fetchall()
    return [DuePromptRow(*row) for row in rows]


def mark_sent_if_leader(conn: Connection, prompt_id: UUID, lease_name: str, holder: str) -> bool:
    """Mark a prompt sent only while this replica still holds the lease.

    The status change and the lease check are one statement, so a standby that took over cannot
    send a prompt the old leader also marked (scheduler.md: running with two replicas).
    """
    cursor = conn.execute(
        """
        UPDATE prompt p
        SET status = 'sent', sent_at = now()
        WHERE p.id = %s
          AND p.status = 'planned'
          AND EXISTS (
              SELECT 1 FROM leader_lease l
              WHERE l.name = %s AND l.holder = %s AND l.expires_at > now()
          )
          AND EXISTS (
              SELECT 1
              FROM participant pt
              JOIN study s ON s.id = pt.study_id
              WHERE pt.id = p.participant_id
                AND pt.status = 'active'
                AND s.status = 'running'
          )
        """,
        (prompt_id, lease_name, holder),
    )
    return cursor.rowcount == 1


def expire_prompts(conn: Connection, at: datetime) -> int:
    cursor = conn.execute(
        """
        UPDATE prompt p
        SET status = 'expired'
        FROM activity a
        JOIN study s ON s.id = a.study_id
        WHERE p.activity_id = a.id
          AND p.status IN ('planned', 'sent')
          AND p.scheduled_at IS NOT NULL
          AND (
              p.plan_date < (%s AT TIME ZONE s.timezone)::date
              OR (
                  p.plan_date = (%s AT TIME ZONE s.timezone)::date
                  AND (%s AT TIME ZONE s.timezone)::time >= a.window_end
              )
          )
        """,
        (at, at, at),
    )
    return cursor.rowcount


# Leader lease


def acquire_lease(conn: Connection, name: str, holder: str, ttl_seconds: int) -> LeaseRow | None:
    row = conn.execute(
        """
        INSERT INTO leader_lease (name, holder, expires_at)
        VALUES (%s, %s, now() + make_interval(secs => %s))
        ON CONFLICT (name) DO UPDATE
        SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
        WHERE leader_lease.holder = EXCLUDED.holder
           OR leader_lease.expires_at IS NULL
           OR leader_lease.expires_at <= now()
        RETURNING holder, expires_at
        """,
        (name, holder, ttl_seconds),
    ).fetchone()
    return LeaseRow(*row) if row is not None else None


def renew_lease(conn: Connection, name: str, holder: str, ttl_seconds: int) -> LeaseRow | None:
    row = conn.execute(
        """
        UPDATE leader_lease
        SET expires_at = now() + make_interval(secs => %s)
        WHERE name = %s AND holder = %s AND expires_at > now()
        RETURNING holder, expires_at
        """,
        (ttl_seconds, name, holder),
    ).fetchone()
    return LeaseRow(*row) if row is not None else None


def release_lease(conn: Connection, name: str, holder: str) -> None:
    conn.execute(
        """
        UPDATE leader_lease
        SET expires_at = now()
        WHERE name = %s AND holder = %s
        """,
        (name, holder),
    )


def lease_is_held(conn: Connection, name: str, holder: str) -> bool:
    row = conn.execute(
        """
        SELECT EXISTS(
            SELECT 1 FROM leader_lease
            WHERE name = %s AND holder = %s AND expires_at > now()
        )
        """,
        (name, holder),
    ).fetchone()
    return bool(row and row[0])


def lock_lease_if_held(conn: Connection, name: str, holder: str) -> bool:
    """Confirm and share-lock the lease row inside a write transaction."""
    row = conn.execute(
        """
        SELECT 1
        FROM leader_lease
        WHERE name = %s AND holder = %s AND expires_at > now()
        FOR SHARE
        """,
        (name, holder),
    ).fetchone()
    return row is not None


__all__ = [
    "ActivityRow",
    "AvailabilityRow",
    "AvailabilityStateRow",
    "DuePromptRow",
    "ExternalPromptRow",
    "HistoryPromptRow",
    "LeaseRow",
    "ParticipantDetailRow",
    "ParticipantRow",
    "PromptRequestRow",
    "PromptRow",
    "ResponsePromptRow",
    "StudyRow",
    "acquire_lease",
    "clear_push_token",
    "complete_prompt_request_planned",
    "complete_prompt_request_unplanned",
    "connect",
    "expire_prompts",
    "has_plan",
    "insert_plan_run",
    "lease_is_held",
    "load_activities",
    "load_active_participants",
    "load_availability",
    "load_availability_state",
    "load_due_prompts",
    "load_history",
    "load_other_study_prompts",
    "load_participant",
    "load_pending_prompt_requests",
    "load_planned_dates",
    "load_prompts_on",
    "load_response_history",
    "load_running_studies",
    "load_study",
    "load_study_prompts_on",
    "lock_lease_if_held",
    "lock_pending_prompt_request",
    "mark_sent_if_leader",
    "release_lease",
    "renew_lease",
    "write_plan",
]
