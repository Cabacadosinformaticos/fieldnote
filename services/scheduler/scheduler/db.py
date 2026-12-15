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


# Thin frozen row types mirroring the SQL projections below. Keeping them separate from
# model.py lets the pure planner stay completely unaware of psycopg or table schemas.


@dataclass(frozen=True)
class StudyRow:
    """Study configuration fields needed for planning, sending and expiry."""

    id: UUID
    status: str
    # IANA name such as Europe/Lisbon; Settings.zone() turns it into a ZoneInfo.
    timezone: str
    max_prompts_per_day: int
    max_prompts_per_slot: int
    # varied, balanced or fixed: picks the weights of the V and F score terms.
    schedule_style: str
    starts_on: date | None
    ends_on: date | None


@dataclass(frozen=True)
class ActivityRow:
    """One activity's scheduling rules and entry types (used for weighted slot load)."""

    id: UUID
    study_id: UUID
    # Media types the activity collects; the heaviest one sets the weight in slot capacity.
    entry_types: tuple[str, ...]
    prompts_per_day: int
    min_gap_minutes: int
    window_start: time
    window_end: time

    def __post_init__(self) -> None:
        # psycopg gives us a list for text[], freeze it here or frozen=True is a lie
        object.__setattr__(self, "entry_types", tuple(self.entry_types))


@dataclass(frozen=True)
class ParticipantRow:
    """Active participant row used during planning and push delivery."""

    id: UUID
    study_id: UUID
    availability_any_time: bool
    # NULL when the app never registered a token; its prompts are still marked sent.
    push_token: str | None
    locale: str | None


@dataclass(frozen=True)
class ParticipantDetailRow:
    """Lightweight lookup for immediate prompt requests (needs status, not push info)."""

    id: UUID
    study_id: UUID
    status: str
    availability_any_time: bool


@dataclass(frozen=True)
class AvailabilityRow:
    """Single availability interval belonging to a participant."""

    participant_id: UUID
    start_time: time
    end_time: time
    # ISO weekdays, Monday is 1 and Sunday is 7.
    weekdays: Sequence[int]


@dataclass(frozen=True)
class AvailabilityStateRow:
    """LEFT JOIN row of participant + availability, used to compute replan fingerprints."""

    participant_id: UUID
    any_time: bool
    start_time: time | None
    end_time: time | None
    weekdays: Sequence[int] | None


@dataclass(frozen=True)
class HistoryPromptRow:
    """Past scheduled prompt from the last few days, used for variety (V) and routine (F)."""

    participant_id: UUID
    activity_id: UUID
    occurrence: int
    scheduled_at: datetime
    plan_date: date


@dataclass(frozen=True)
class ResponsePromptRow:
    """Past prompt that actually reached the participant, used for receptivity (R)."""

    participant_id: UUID
    scheduled_at: datetime
    status: str


@dataclass(frozen=True)
class PromptRow:
    """Existing prompt on a given day, loaded for replanning and immediate-slot checks."""

    id: UUID
    participant_id: UUID
    activity_id: UUID
    plan_date: date
    # 0..prompts_per_day-1 for the nightly plan, 1000 or more for 'send now' prompts.
    occurrence: int
    scheduled_at: datetime | None
    status: str


@dataclass(frozen=True)
class DuePromptRow:
    """Planned prompt whose scheduled time has arrived, joined with push target info."""

    id: UUID
    participant_id: UUID
    push_token: str | None
    locale: str | None
    scheduled_at: datetime


@dataclass(frozen=True)
class PromptRequestRow:
    """Researcher 'send now' request queued in prompt_request."""

    id: UUID
    study_id: UUID
    activity_id: UUID
    participant_id: UUID
    requested_at: datetime


@dataclass(frozen=True)
class LeaseRow:
    """Current holder and expiry timestamp returned after acquiring or renewing the lease."""

    holder: str | None
    expires_at: datetime | None


@dataclass(frozen=True)
class ExternalPromptRow:
    """Prompt from another running study, read to enforce shared weighted slot capacity."""

    study_id: UUID
    activity_id: UUID
    entry_types: tuple[str, ...]
    scheduled_at: datetime

    def __post_init__(self) -> None:
        object.__setattr__(self, "entry_types", tuple(self.entry_types))


def connect(settings: Settings) -> Connection:
    """Open a PostgreSQL connection in autocommit mode.

    Single-statement reads/writes commit right away; multi-step writes open an explicit
    transaction with ``conn.transaction()``. Keeping connect_timeout short makes DB failovers
    surface quickly so the active replica drops its lease instead of hanging.
    """
    return psycopg.connect(
        settings.libpq_database_url,
        autocommit=True,
        connect_timeout=settings.database_connect_timeout_seconds,
    )


# Studies, activities, participants and availability


def load_running_studies(conn: Connection) -> list[StudyRow]:
    """Return all currently running studies in deterministic ID order.

    Studies are planned sequentially in this order, so the shared weighted capacity is
    allocated greedily one study after another rather than as one giant multi-study CSP.
    """
    # Only 'running' studies are planned or sent. The API owns study.status; this service
    # never writes it.
    rows = conn.execute(
        """
        SELECT id, status, timezone, max_prompts_per_day, max_prompts_per_slot,
               schedule_style, starts_on, ends_on
        FROM study
        WHERE status = 'running' AND kind = 'participants'
        ORDER BY id
        """
    ).fetchall()
    return [StudyRow(*row) for row in rows]


def load_study(conn: Connection, study_id: UUID) -> StudyRow | None:
    """Fetch a single study by ID to re-check status/bounds right before planning."""
    # Called again right before planning: the researcher may have paused the study since
    # the list was read.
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
    """Return every activity of a study, sorted by ID for reproducible CSP variable order."""
    # Read only: window, gap and prompts per day are written by the API and the portal.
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
    # Only 'planned' and 'sent' count toward active slot load (answered/expired ones are done),
    # and study_id <> %s avoids double-counting the study we are about to plan.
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
    """Return active participants of a study; paused or withdrawn ones are skipped."""
    # Read only: participants and their availability are written by the app through the API.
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
    """Fetch one participant regardless of status, so immediate requests can reject inactive ones."""
    # Not filtered by status on purpose: a paused participant must be visible so the
    # request can be closed with reason not_active instead of staying pending.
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
    # Compare-and-clear on push_token so if the app registered a new token while our Expo batch
    # was in flight, we don't accidentally wipe the fresh token.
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
    """Batch-load all availability intervals for a set of participants in one query."""
    ids = list(participant_ids)
    if not ids:
        # postgres handles ANY('{}') fine, just saves a pointless round trip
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
    # LEFT JOIN keeps 'any_time' participants (who have zero availability rows) in the result,
    # and the deterministic ORDER BY guarantees identical SHA-256 fingerprints across polls.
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
    """Return which of ``dates`` already have a plan_run record for this study.

    When ``non_empty_only`` is True, empty runs (0 planned and 0 unplanned) are ignored so that
    a study started before any participant joined still gets planned once someone enrols.
    """
    # plan_run is the marker for 'this day was planned'. A row is written for every run,
    # even an empty one, so the same day is never planned twice.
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
    """Single-date EXISTS check mirroring :func:`load_planned_dates`."""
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
    """Load scheduled prompts in ``[start, end]`` (last 3 days) for V and F scoring.

    Unplanned prompts have no clock time and are excluded; everything else (planned, sent,
    answered, expired) counts as a scheduled time from the recent days.
    """
    # History is part of the CSP input: V compares with yesterday and with the last three
    # days, F rewards repeating yesterday's slot. Without it each day is planned alone.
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
    # Excludes 'planned' (not sent yet) and 'unplanned' so the Laplace receptivity rate
    # (answered + 1) / (sent + 2) only counts prompts the participant actually had a chance to answer.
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
    """Load all prompts for specific participants on one day (used by replanning)."""
    # Replanning splits these rows: sent, answered and expired ones stay fixed, planned
    # ones of the replanned participant are free for the solver to move.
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
    # Joined through activity so immediate-prompt placement sees both the target participant's
    # own prompts (for min-gap/daily cap) and everyone else's (for slot cap/weighted load).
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
    # skip_keys holds prompts already fixed in place during a replan (sent/answered/expired or
    # immediate prompts with occurrence >= 1000) so we leave those rows alone.
    skipped = set(skip_keys)
    # Idempotent upsert: ON CONFLICT updates only rows still in ('planned', 'unplanned'),
    # protecting anything the sender or API has already moved to sent/answered/expired.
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
    # Counts only rows really written, so plan_run.planned excludes skipped (sent) prompts.
    planned = 0
    params: list[tuple[object, ...]] = []
    # Build the batch for planned prompts first, counting only the ones we are actually writing.
    for prompt in plan.planned:
        key = (prompt.participant_id, prompt.activity_id, prompt.occurrence)
        if key in skipped:
            continue
        planned += 1
        params.append(
            (
                # A new id is only used for a new row. On conflict the existing row keeps its id, so
                # references the API already holds stay valid.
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
    # Append unplanned prompts with NULL scheduled_at and the solver's diagnostic reason.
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

    # Atomic commit of prompts + plan_run + audit_log.
    with conn.transaction():
        # isto tem de correr dentro da transação, senão o lease pode cair a meio
        if lease is not None and not lock_lease_if_held(conn, lease[0], lease[1]):
            # Lease lost: leaving the with-block rolls back, so no prompt, plan_run or audit row
            # from this plan is stored.
            return False
        if params:
            with conn.cursor() as cursor:
                cursor.executemany(insert, params)
        # Always write plan_run even if params is empty (e.g. 0 participants yet) so the
        # next tick knows we already checked this date.
        insert_plan_run(
            conn,
            study_id=study_id,
            plan=plan,
            planned=planned,
            unplanned=len(plan.unplanned),
        )
    # plan_run and audit_log are committed together with the prompts, never separately.
    return True


def insert_plan_run(
    conn: Connection, *, study_id: UUID, plan: DayPlan, planned: int, unplanned: int
) -> None:
    """Record solver stats in ``plan_run`` and append the matching ``audit_log`` entry."""
    # plan_run is what the portal's plan page reads. Only the scheduler writes it, and the
    # caller's transaction makes the plan and its record appear together or not at all.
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
    """Fetch pending researcher 'send now' requests in FIFO order, capped per tick."""
    # A plain read without locks. The real lock is taken per request, in its own
    # transaction, so a listing never blocks the API that is creating new requests.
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
    # The API creates the pending row and only the scheduler closes it (one writer per
    # field), so the lock only has to arbitrate between the two scheduler replicas.
    # Must be called inside conn.transaction(). FOR UPDATE blocks a standby that took over mid-flight
    # from creating a duplicate prompt; re-checking status='pending' handles already-closed rows.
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
    # Caller runs this inside the same transaction that locked the lease and prompt_request.
    # Occurrence is >= 1000 (IMMEDIATE_OCCURRENCE_BASE) so it never collides with daily plans.
    # The prompt, the request state and the audit row commit together. The portal polls
    # prompt_request, so it never sees a request closed without its prompt.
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
    # Link the created prompt back to the request so the researcher portal can track it.
    conn.execute(
        """
        UPDATE prompt_request
        SET status = 'planned', prompt_id = %s, reason = NULL, processed_at = now()
        WHERE id = %s AND status = 'pending'
        """,
        (prompt_id, request_id),
    )
    # Audit record (system actor, target is the study, never names the participant).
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
    # The reason is a planner reason (daily_cap, min_gap_infeasible, ...) or not_active.
    # The portal reads it from prompt_request.reason and shows it to the researcher.
    # Used when find_immediate_slot finds no valid slot or the study/participant became inactive.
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
    """Load one batch of planned prompts whose scheduled time has passed.

    ``plan_date`` is matched against today's date in each study's own time zone so an overdue
    prompt from yesterday is never sent after midnight before :func:`expire_prompts` clears it.
    Participants without a push token are still returned so their prompt is marked ``sent`` and
    becomes visible when they open the app.
    """
    # A read, not a claim. A prompt only becomes 'sent' in mark_sent_if_leader, one
    # statement per prompt, so two replicas cannot both take the same row.
    # LIMIT keeps a batch at the 100 messages Expo accepts.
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
    # Learned this the hard way in the failover tests: checking the lease in Python before the
    # UPDATE is not enough, it has to be part of the same SQL statement. Re-checking active/running
    # also catches a study paused between load_due_prompts and the actual send.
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
    return cursor.rowcount == 1  # False means either already claimed, paused, or we lost the lease


def expire_prompts(conn: Connection, at: datetime) -> int:
    """Expire planned or sent prompts once their day ends or their activity window closes.

    Leaves ``answered`` and ``unplanned`` rows untouched and returns the number of expired rows.
    """
    # Letting Postgres do AT TIME ZONE saves us from Lisbon DST headaches in March and October.
    # Two expiry cases: the prompt belongs to a past local date, or it's today and we passed window_end.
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


# Leader lease — one row in leader_lease coordinates the active/standby replicas.
# Everything uses Postgres now() rather than Python clocks so clock skew can't cause split-brain.


def acquire_lease(conn: Connection, name: str, holder: str, ttl_seconds: int) -> LeaseRow | None:
    """Try to take leadership; returns the lease row on success or None if another replica holds it."""
    # Atomic upsert: on conflict, only overwrite if we already own it or the previous holder's
    # lease expired. If someone else still holds it, WHERE fails and RETURNING gives zero rows.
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
    """Extend our active lease by ``ttl_seconds``, or return None if it already lapsed."""
    # Note expires_at > now(): even if nobody took over yet, an expired lease must fail renewal
    # so the caller treats leadership as lost and aborts any stale in-flight work.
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
    """Expire our lease immediately on graceful shutdown so the standby takes over in <1 s."""
    # Filtering by holder ensures a standby shutting down never revokes the active leader's lease.
    conn.execute(
        """
        UPDATE leader_lease
        SET expires_at = now()
        WHERE name = %s AND holder = %s
        """,
        (name, holder),
    )


def lease_is_held(conn: Connection, name: str, holder: str) -> bool:
    """Read-only check used after a failed claim to distinguish lost leadership from a raced row."""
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
    """Confirm and share-lock the lease row inside a write transaction.

    ``FOR SHARE`` pins the ``leader_lease`` row until the surrounding transaction commits or
    rolls back, preventing a standby from stealing leadership right before we commit a plan or
    an immediate prompt.
    """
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


# Public names of the module. Everything the service needs from SQL is listed here.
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
