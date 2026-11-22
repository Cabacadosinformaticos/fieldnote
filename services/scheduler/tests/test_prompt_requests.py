"""Immediate prompt requests: first feasible slot, hard constraints, audit and idempotency."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from datetime import UTC, date, datetime, time, timedelta
from uuid import UUID, uuid4

import pytest
from psycopg import Connection

from scheduler import db
from scheduler.immediate import IMMEDIATE_OCCURRENCE_BASE, find_immediate_slot
from scheduler.model import (
    Activity,
    AvailabilityInterval,
    FixedPrompt,
    Participant,
    StudyConfig,
    TimeWindow,
    UnplannedReason,
)
from scheduler.push import PushMessage, PushResult
from scheduler.service import SchedulerService
from scheduler.settings import Settings

TODAY = date(2026, 11, 2)
NOW = datetime(2026, 11, 2, 10, 7, 30, tzinfo=UTC)
EVERY_DAY = [1, 2, 3, 4, 5, 6, 7]


class RecordingPush:
    def __init__(self) -> None:
        self.messages: list[PushMessage] = []

    def send(self, messages: Sequence[PushMessage]) -> list[PushResult]:
        self.messages.extend(messages)
        return [PushResult(message.prompt_id, delivered=True) for message in messages]


@pytest.fixture
def push() -> RecordingPush:
    return RecordingPush()


@pytest.fixture
def service(settings: Settings, conn: Connection, push: RecordingPush) -> SchedulerService:
    return SchedulerService(
        settings,
        connection_factory=lambda: conn,
        push_client=push,  # type: ignore[arg-type]
        monotonic=lambda: 0.0,
        replica_id="replica-1",
    )


def _insert_participant(
    conn: Connection,
    study_id: UUID,
    *,
    status: str = "active",
    availability_any_time: bool = False,
    push_token: str | None = "ExponentPushToken[test]",
    locale: str | None = "pt",
) -> UUID:
    """Insert a participant with a unique alias so tests can add several to one study."""
    participant_id = uuid4()
    conn.execute(
        """
        INSERT INTO participant
            (id, study_id, alias, status, availability_any_time, push_token, locale)
        VALUES (%s, %s, %s, %s, %s, %s, %s)
        """,
        (
            participant_id,
            study_id,
            f"alias-{participant_id.hex[:8]}",
            status,
            availability_any_time,
            push_token,
            locale,
        ),
    )
    return participant_id


def _insert_request(
    conn: Connection,
    study_id: UUID,
    activity_id: UUID,
    participant_id: UUID,
    *,
    requested_at: datetime = NOW,
) -> UUID:
    request_id = uuid4()
    conn.execute(
        """
        INSERT INTO prompt_request
            (id, study_id, activity_id, participant_id, requested_at, status)
        VALUES (%s, %s, %s, %s, %s, 'pending')
        """,
        (request_id, study_id, activity_id, participant_id, requested_at),
    )
    return request_id


def _load_request(
    conn: Connection, request_id: UUID
) -> tuple[str, UUID | None, str | None, datetime | None]:
    row = conn.execute(
        "SELECT status, prompt_id, reason, processed_at FROM prompt_request WHERE id = %s",
        (request_id,),
    ).fetchone()
    assert row is not None
    return row


def test_immediate_prompt_uses_current_partly_elapsed_slot_and_sends_same_tick(
    service: SchedulerService,
    conn: Connection,
    push: RecordingPush,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    make_availability: Callable[..., UUID],
) -> None:
    study_id = make_study()
    activity_id = make_activity(
        study_id, prompts_per_day=0, window_start=time(8), window_end=time(18)
    )
    participant_id = make_participant(study_id)
    make_availability(participant_id, start_time=time(8), end_time=time(18), weekdays=EVERY_DAY)
    first_request = _insert_request(conn, study_id, activity_id, participant_id, requested_at=NOW)

    service.run_once(NOW)

    status, prompt_id, reason, processed_at = _load_request(conn, first_request)
    assert status == "planned"
    assert prompt_id is not None
    assert reason is None
    assert processed_at is not None

    prompt = conn.execute(
        "SELECT occurrence, scheduled_at, status FROM prompt WHERE id = %s", (prompt_id,)
    ).fetchone()
    assert prompt == (IMMEDIATE_OCCURRENCE_BASE, datetime(2026, 11, 2, 10, 0, tzinfo=UTC), "sent")
    assert [message.prompt_id for message in push.messages] == [prompt_id]

    audits = conn.execute(
        """
        SELECT actor_type, actor_id, action, target, details, origin_client
        FROM audit_log
        WHERE action = 'prompt_request_processed' AND target = %s
        """,
        (str(study_id),),
    ).fetchall()
    assert len(audits) == 1
    actor_type, actor_id, action, target, details, origin_client = audits[0]
    assert (actor_type, actor_id, action, target, origin_client) == (
        "system",
        None,
        "prompt_request_processed",
        str(study_id),
        "scheduled_task",
    )
    assert details["request_id"] == str(first_request)
    assert details["status"] == "planned"
    assert str(participant_id) not in str(details)

    # A second immediate request on the same day gets occurrence 1001.
    second_request = _insert_request(
        conn, study_id, activity_id, participant_id, requested_at=NOW + timedelta(seconds=10)
    )
    service.process_prompt_requests(conn, NOW + timedelta(seconds=10))
    status2, prompt_id2, _, _ = _load_request(conn, second_request)
    assert status2 == "planned" and prompt_id2 is not None
    occ2 = conn.execute("SELECT occurrence FROM prompt WHERE id = %s", (prompt_id2,)).fetchone()
    assert occ2 == (IMMEDIATE_OCCURRENCE_BASE + 1,)


def test_immediate_prompt_respects_min_gap(
    service: SchedulerService,
    conn: Connection,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    make_availability: Callable[..., UUID],
    insert_prompt: Callable[..., UUID],
) -> None:
    study_id = make_study()
    activity_id = make_activity(
        study_id, min_gap_minutes=60, window_start=time(8), window_end=time(18)
    )
    participant_id = make_participant(study_id)
    make_availability(participant_id, start_time=time(8), end_time=time(18), weekdays=EVERY_DAY)
    insert_prompt(
        participant_id,
        activity_id,
        plan_date=TODAY,
        occurrence=0,
        scheduled_at=datetime(2026, 11, 2, 10, 0, tzinfo=UTC),
        status="sent",
    )
    request_id = _insert_request(conn, study_id, activity_id, participant_id)
    assert service.lease.refresh(conn)

    assert service.process_prompt_requests(conn, NOW) == 1

    status, prompt_id, reason, _ = _load_request(conn, request_id)
    assert status == "planned" and prompt_id is not None and reason is None
    scheduled = conn.execute(
        "SELECT scheduled_at FROM prompt WHERE id = %s", (prompt_id,)
    ).fetchone()
    assert scheduled == (datetime(2026, 11, 2, 11, 0, tzinfo=UTC),)


def test_immediate_prompt_unplanned_when_min_gap_leaves_no_slot(
    service: SchedulerService,
    conn: Connection,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    make_availability: Callable[..., UUID],
    insert_prompt: Callable[..., UUID],
) -> None:
    study_id = make_study()
    activity_id = make_activity(
        study_id, min_gap_minutes=120, window_start=time(8), window_end=time(12)
    )
    participant_id = make_participant(study_id)
    make_availability(participant_id, start_time=time(8), end_time=time(12), weekdays=EVERY_DAY)
    insert_prompt(
        participant_id,
        activity_id,
        plan_date=TODAY,
        occurrence=0,
        scheduled_at=datetime(2026, 11, 2, 11, 0, tzinfo=UTC),
        status="planned",
    )
    request_id = _insert_request(conn, study_id, activity_id, participant_id)
    assert service.lease.refresh(conn)

    assert service.process_prompt_requests(conn, NOW) == 1

    status, prompt_id, reason, processed_at = _load_request(conn, request_id)
    assert (status, prompt_id, reason) == ("unplanned", None, "min_gap_infeasible")
    assert processed_at is not None


def test_immediate_prompt_respects_daily_cap(
    service: SchedulerService,
    conn: Connection,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    make_availability: Callable[..., UUID],
    insert_prompt: Callable[..., UUID],
) -> None:
    study_id = make_study(max_prompts_per_day=2)
    activity_id = make_activity(study_id, window_start=time(8), window_end=time(18))
    participant_id = make_participant(study_id)
    make_availability(participant_id, start_time=time(8), end_time=time(18), weekdays=EVERY_DAY)
    insert_prompt(
        participant_id,
        activity_id,
        plan_date=TODAY,
        occurrence=0,
        scheduled_at=datetime(2026, 11, 2, 8, 0, tzinfo=UTC),
        status="sent",
    )
    insert_prompt(
        participant_id,
        activity_id,
        plan_date=TODAY,
        occurrence=1,
        scheduled_at=datetime(2026, 11, 2, 14, 0, tzinfo=UTC),
        status="planned",
    )
    request_id = _insert_request(conn, study_id, activity_id, participant_id)
    assert service.lease.refresh(conn)

    assert service.process_prompt_requests(conn, NOW) == 1

    status, prompt_id, reason, _ = _load_request(conn, request_id)
    assert (status, prompt_id, reason) == ("unplanned", None, "daily_cap")


def test_immediate_prompt_respects_study_slot_cap(
    service: SchedulerService,
    conn: Connection,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_availability: Callable[..., UUID],
    insert_prompt: Callable[..., UUID],
) -> None:
    study_id = make_study(max_prompts_per_slot=1)
    activity_id = make_activity(study_id, window_start=time(10), window_end=time(10, 30))
    p1 = _insert_participant(conn, study_id)
    p2 = _insert_participant(conn, study_id)
    p3 = _insert_participant(conn, study_id)
    for pid in (p1, p2, p3):
        make_availability(pid, start_time=time(10), end_time=time(10, 30), weekdays=EVERY_DAY)

    # Slot 10:00 is already taken by p1.
    insert_prompt(
        p1,
        activity_id,
        plan_date=TODAY,
        occurrence=0,
        scheduled_at=datetime(2026, 11, 2, 10, 0, tzinfo=UTC),
        status="sent",
    )
    # p2 arrives first and gets 10:15; p3 arrives second and finds no slot left.
    req_p2 = _insert_request(conn, study_id, activity_id, p2, requested_at=NOW)
    req_p3 = _insert_request(
        conn, study_id, activity_id, p3, requested_at=NOW + timedelta(seconds=1)
    )
    assert service.lease.refresh(conn)

    assert service.process_prompt_requests(conn, NOW) == 2

    status2, prompt2, reason2, _ = _load_request(conn, req_p2)
    assert status2 == "planned" and prompt2 is not None and reason2 is None
    scheduled2 = conn.execute(
        "SELECT scheduled_at FROM prompt WHERE id = %s", (prompt2,)
    ).fetchone()
    assert scheduled2 == (datetime(2026, 11, 2, 10, 15, tzinfo=UTC),)

    status3, prompt3, reason3, _ = _load_request(conn, req_p3)
    assert (status3, prompt3, reason3) == ("unplanned", None, "slot_cap")


def test_immediate_prompt_respects_weighted_capacity_across_studies(
    settings: Settings,
    conn: Connection,
    push: RecordingPush,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    insert_prompt: Callable[..., UUID],
) -> None:
    service = SchedulerService(
        settings.model_copy(update={"slot_capacity": 5}),
        connection_factory=lambda: conn,
        push_client=push,  # type: ignore[arg-type]
        monotonic=lambda: 0.0,
        replica_id="replica-1",
    )
    other_study = make_study()
    other_activity = make_activity(
        other_study, window_start=time(10), window_end=time(11), entry_types=["video"]
    )
    other_participant = make_participant(other_study, availability_any_time=True)
    # Video prompt uses all 5 units of capacity at 10:00.
    insert_prompt(
        other_participant,
        other_activity,
        plan_date=TODAY,
        occurrence=0,
        scheduled_at=datetime(2026, 11, 2, 10, 0, tzinfo=UTC),
        status="planned",
    )

    study_id = make_study()
    activity_id = make_activity(
        study_id, window_start=time(10), window_end=time(10, 30), entry_types=["text"]
    )
    participant_id = _insert_participant(conn, study_id, availability_any_time=True)
    req_fits = _insert_request(conn, study_id, activity_id, participant_id, requested_at=NOW)
    assert service.lease.refresh(conn)

    assert service.process_prompt_requests(conn, NOW) == 1
    status, prompt_id, _, _ = _load_request(conn, req_fits)
    assert status == "planned" and prompt_id is not None
    scheduled = conn.execute(
        "SELECT scheduled_at FROM prompt WHERE id = %s", (prompt_id,)
    ).fetchone()
    assert scheduled == (datetime(2026, 11, 2, 10, 15, tzinfo=UTC),)

    # Fill 10:15 with another study's video prompt as well -> next request hits slot_cap.
    insert_prompt(
        other_participant,
        other_activity,
        plan_date=TODAY,
        occurrence=1,
        scheduled_at=datetime(2026, 11, 2, 10, 15, tzinfo=UTC),
        status="planned",
    )
    p2 = _insert_participant(conn, study_id, availability_any_time=True)
    req_full = _insert_request(
        conn, study_id, activity_id, p2, requested_at=NOW + timedelta(seconds=5)
    )
    assert service.process_prompt_requests(conn, NOW) == 1
    status_full, prompt_full, reason_full, _ = _load_request(conn, req_full)
    assert (status_full, prompt_full, reason_full) == ("unplanned", None, "slot_cap")


def test_immediate_prompt_outside_availability_and_inactive_targets(
    service: SchedulerService,
    conn: Connection,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_availability: Callable[..., UUID],
) -> None:
    study_id = make_study()
    activity_id = make_activity(study_id, window_start=time(8), window_end=time(12))
    unavailable = _insert_participant(conn, study_id)
    make_availability(unavailable, start_time=time(14), end_time=time(18), weekdays=EVERY_DAY)
    withdrawn = _insert_participant(conn, study_id, status="withdrawn", availability_any_time=True)

    closed_study = make_study(status="closed")
    closed_activity = make_activity(closed_study, window_start=time(8), window_end=time(18))
    closed_participant = _insert_participant(conn, closed_study, availability_any_time=True)

    req_outside = _insert_request(conn, study_id, activity_id, unavailable, requested_at=NOW)
    req_withdrawn = _insert_request(
        conn, study_id, activity_id, withdrawn, requested_at=NOW + timedelta(seconds=1)
    )
    req_closed = _insert_request(
        conn,
        closed_study,
        closed_activity,
        closed_participant,
        requested_at=NOW + timedelta(seconds=2),
    )
    assert service.lease.refresh(conn)

    assert service.process_prompt_requests(conn, NOW) == 3

    assert _load_request(conn, req_outside)[:3] == ("unplanned", None, "outside_availability")
    assert _load_request(conn, req_withdrawn)[:3] == ("unplanned", None, "not_active")
    assert _load_request(conn, req_closed)[:3] == ("unplanned", None, "not_active")


def test_immediate_prompt_idempotency_and_lease_takeover(
    settings: Settings,
    conn: Connection,
    push: RecordingPush,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
) -> None:
    study_id = make_study()
    activity_id = make_activity(study_id, window_start=time(8), window_end=time(18))
    participant_id = make_participant(study_id, availability_any_time=True)
    request_id = _insert_request(conn, study_id, activity_id, participant_id)

    replica_one = SchedulerService(
        settings,
        connection_factory=lambda: conn,
        push_client=push,  # type: ignore[arg-type]
        monotonic=lambda: 0.0,
        replica_id="replica-1",
    )
    replica_two = SchedulerService(
        settings,
        connection_factory=lambda: conn,
        push_client=push,  # type: ignore[arg-type]
        monotonic=lambda: 0.0,
        replica_id="replica-2",
    )

    # Replica 1 holds the lease, then loses it before processing -> nothing written.
    assert replica_one.lease.refresh(conn)
    conn.execute(
        "UPDATE leader_lease SET expires_at = now() - interval '1 second' WHERE name = %s",
        (replica_one.lease.name,),
    )
    assert replica_one.process_prompt_requests(conn, NOW) == 0
    assert not replica_one.lease.held
    assert _load_request(conn, request_id)[0] == "pending"

    # Replica 2 takes over and processes the request once.
    assert replica_two.lease.refresh(conn)
    pending_snapshot = db.load_pending_prompt_requests(conn, 10)
    assert len(pending_snapshot) == 1
    assert replica_two.process_prompt_requests(conn, NOW) == 1

    # Even if an overlapping tick tries to process the already-loaded row again, it is a no-op.
    assert replica_two._process_prompt_request(conn, pending_snapshot[0], NOW) is False

    prompts = db.load_prompts_on(conn, [participant_id], TODAY)
    assert len(prompts) == 1
    audits = conn.execute(
        "SELECT count(*) FROM audit_log WHERE action = 'prompt_request_processed' AND target = %s",
        (str(study_id),),
    ).fetchone()
    assert audits == (1,)


def test_find_immediate_slot_pure_constraints() -> None:
    activity = Activity(
        id="act-1",
        prompts_per_day=1,
        min_gap_minutes=60,
        window=TimeWindow(start=time(8), end=time(12)),
        entry_types=("video",),
    )
    activities_by_id = {activity.id: activity}
    participant = Participant(
        id="p-1",
        availability=(
            AvailabilityInterval(start=time(9), end=time(12), weekdays=frozenset(EVERY_DAY)),
        ),
    )
    study = StudyConfig(
        id="study-1",
        max_prompts_per_day=2,
        max_prompts_per_slot=1,
        slot_capacity=5,
    )

    # Current partly-elapsed slot 10:00 is allowed when free.
    placed = find_immediate_slot(
        study=study,
        activity=activity,
        participant=participant,
        plan_date=TODAY,
        now=NOW,
        activities_by_id=activities_by_id,
    )
    assert placed.planned
    assert placed.scheduled_at == datetime(2026, 11, 2, 10, 0, tzinfo=UTC)
    assert placed.reason is None

    # Existing prompt at 10:00 with 60-minute gap pushes placement to 11:00.
    existing = FixedPrompt("p-1", "act-1", 0, datetime(2026, 11, 2, 10, 0, tzinfo=UTC))
    after_gap = find_immediate_slot(
        study=study,
        activity=activity,
        participant=participant,
        plan_date=TODAY,
        now=NOW,
        activities_by_id=activities_by_id,
        own_prompts=(existing,),
        slot_counts={40: 1},
        weighted_slot_load={40: 5},
    )
    assert after_gap.scheduled_at == datetime(2026, 11, 2, 11, 0, tzinfo=UTC)

    # Weighted capacity full at 11:00 pushes placement to 11:15.
    after_load = find_immediate_slot(
        study=study,
        activity=activity,
        participant=participant,
        plan_date=TODAY,
        now=NOW,
        activities_by_id=activities_by_id,
        own_prompts=(existing,),
        slot_counts={40: 1},
        weighted_slot_load={40: 5, 44: 1},
    )
    assert after_load.scheduled_at == datetime(2026, 11, 2, 11, 15, tzinfo=UTC)

    # Daily cap reached -> DAILY_CAP.
    second_existing = FixedPrompt("p-1", "act-1", 1, datetime(2026, 11, 2, 8, 30, tzinfo=UTC))
    capped = find_immediate_slot(
        study=study,
        activity=activity,
        participant=participant,
        plan_date=TODAY,
        now=NOW,
        activities_by_id=activities_by_id,
        own_prompts=(existing, second_existing),
    )
    assert not capped.planned and capped.reason is UnplannedReason.DAILY_CAP

    # Window already ended -> OUTSIDE_AVAILABILITY.
    late = find_immediate_slot(
        study=study,
        activity=activity,
        participant=participant,
        plan_date=TODAY,
        now=datetime(2026, 11, 2, 12, 5, tzinfo=UTC),
        activities_by_id=activities_by_id,
    )
    assert not late.planned and late.reason is UnplannedReason.OUTSIDE_AVAILABILITY

    # Every remaining slot over slot_capacity -> SLOT_CAP.
    over_capacity = find_immediate_slot(
        study=StudyConfig(
            id="study-1", max_prompts_per_day=2, max_prompts_per_slot=5, slot_capacity=4
        ),
        activity=activity,
        participant=participant,
        plan_date=TODAY,
        now=NOW,
        activities_by_id=activities_by_id,
    )
    assert not over_capacity.planned and over_capacity.reason is UnplannedReason.SLOT_CAP

