"""The service loop: startup planning, replanning, sending and lease safety."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from datetime import UTC, date, datetime, time, timedelta
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import psycopg
import pytest
from psycopg import Connection

from scheduler import db
from scheduler.model import PartResponses, UnplannedReason
from scheduler.push import PushMessage, PushResult
from scheduler.service import SchedulerService, _cutoff_time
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


class FailingConnection:
    def execute(self, *_args: object, **_kwargs: object) -> None:
        raise psycopg.OperationalError("database is gone")

    def close(self) -> None:
        return None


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
        replica_id="replica-test",
    )


def _service_with_capacity(
    settings: Settings, conn: Connection, push: RecordingPush, capacity: int
) -> SchedulerService:
    return SchedulerService(
        settings.model_copy(update={"slot_capacity": capacity}),
        connection_factory=lambda: conn,
        push_client=push,  # type: ignore[arg-type]
        monotonic=lambda: 0.0,
        replica_id="replica-test",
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


def test_planning_a_study_sees_another_studys_planned_prompts_as_load(
    settings: Settings,
    conn: Connection,
    push: RecordingPush,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
) -> None:
    service = _service_with_capacity(settings, conn, push, 5)
    first_study = make_study()
    make_activity(first_study, window_start=time(8), window_end=time(8, 15), entry_types=["video"])
    make_participant(first_study, availability_any_time=True)
    second_study = make_study()
    make_activity(second_study, window_start=time(8), window_end=time(8, 15), entry_types=["text"])
    make_participant(second_study, availability_any_time=True)
    at = datetime(2026, 11, 2, 7, 0, tzinfo=UTC)
    assert service.lease.refresh(conn)

    first = service.plan_study(conn, first_study, TODAY, at)
    second = service.plan_study(conn, second_study, TODAY, at)

    assert first is not None and first.planned_count == 1
    assert second is not None
    assert second.planned_count == 0
    assert [prompt.reason for prompt in second.unplanned] == [UnplannedReason.SLOT_CAP]


def test_planning_sees_another_studys_load_in_another_time_zone(
    settings: Settings,
    conn: Connection,
    push: RecordingPush,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
) -> None:
    service = _service_with_capacity(settings, conn, push, 5)
    utc_study = make_study()
    make_activity(utc_study, window_start=time(23), window_end=time(23, 15), entry_types=["video"])
    make_participant(utc_study, availability_any_time=True)
    auckland_study = make_study(timezone="Pacific/Auckland")
    make_activity(
        auckland_study, window_start=time(12), window_end=time(12, 15), entry_types=["text"]
    )
    make_participant(auckland_study, availability_any_time=True)
    assert service.lease.refresh(conn)

    first = service.plan_study(
        conn, utc_study, date(2026, 11, 2), datetime(2026, 11, 2, 20, 0, tzinfo=UTC)
    )
    second = service.plan_study(
        conn, auckland_study, date(2026, 11, 3), datetime(2026, 11, 2, 21, 0, tzinfo=UTC)
    )

    assert first is not None and first.planned_count == 1
    assert [
        prompt.scheduled_at.astimezone(ZoneInfo("Pacific/Auckland")).strftime("%H:%M")
        for prompt in first.planned
    ] == ["12:00"]
    assert second is not None
    assert second.planned_count == 0
    assert [prompt.reason for prompt in second.unplanned] == [UnplannedReason.SLOT_CAP]


def test_run_once_plans_today_on_startup_only_once(
    service: SchedulerService,
    conn: Connection,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    make_availability: Callable[..., UUID],
) -> None:
    study_id = make_study()
    make_activity(study_id)
    participant_id = make_participant(study_id)
    make_availability(participant_id, start_time=time(8), end_time=time(12), weekdays=EVERY_DAY)

    service.run_once(NOW)
    prompts = db.load_prompts_on(conn, [participant_id], TODAY)

    assert len(prompts) == 1
    assert prompts[0].status == "planned"
    local = prompts[0].scheduled_at.astimezone(ZoneInfo("UTC"))
    assert local.date() == TODAY
    assert time(10, 15) <= local.time() < time(12)
    runs = conn.execute(
        "SELECT count(*) FROM plan_run WHERE study_id = %s AND plan_date = %s",
        (study_id, TODAY),
    ).fetchone()
    assert runs is not None and runs[0] == 1

    service.run_once(NOW + timedelta(seconds=1))

    assert len(db.load_prompts_on(conn, [participant_id], TODAY)) == 1
    runs = conn.execute(
        "SELECT count(*) FROM plan_run WHERE study_id = %s AND plan_date = %s",
        (study_id, TODAY),
    ).fetchone()
    assert runs is not None and runs[0] == 1


def test_availability_change_replans_the_remaining_prompts(
    service: SchedulerService,
    conn: Connection,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    make_availability: Callable[..., UUID],
) -> None:
    study_id = make_study()
    make_activity(
        study_id,
        prompts_per_day=2,
        window_start=time(8),
        window_end=time(20),
    )
    participant_id = make_participant(study_id)
    make_availability(participant_id, start_time=time(8), end_time=time(10), weekdays=EVERY_DAY)

    service.run_once(datetime(2026, 11, 2, 7, 0, tzinfo=UTC))
    before = db.load_prompts_on(conn, [participant_id], TODAY)
    assert len(before) == 2
    assert all(row.scheduled_at is not None and row.scheduled_at.hour < 10 for row in before)

    sent_prompt = min(before, key=lambda row: row.scheduled_at or datetime.min.replace(tzinfo=UTC))
    conn.execute(
        "UPDATE prompt SET status = 'sent', sent_at = now() WHERE id = %s",
        (sent_prompt.id,),
    )
    conn.execute("DELETE FROM availability WHERE participant_id = %s", (participant_id,))
    make_availability(participant_id, start_time=time(15), end_time=time(18), weekdays=EVERY_DAY)

    changed = service.poll_availability_changes(conn, datetime(2026, 11, 2, 12, 0, tzinfo=UTC))

    assert changed == [(study_id, participant_id)]
    after = db.load_prompts_on(conn, [participant_id], TODAY)
    assert len(after) == 2
    unchanged = next(row for row in after if row.id == sent_prompt.id)
    assert unchanged.status == "sent"
    assert unchanged.scheduled_at == sent_prompt.scheduled_at
    remaining = next(row for row in after if row.id != sent_prompt.id)
    assert remaining.status == "planned"
    assert remaining.scheduled_at is not None
    assert time(15) <= remaining.scheduled_at.time() < time(18)

    assert service.poll_availability_changes(conn, datetime(2026, 11, 2, 12, 0, tzinfo=UTC)) == []


def test_replanning_twice_keeps_one_prompt_per_occurrence(
    service: SchedulerService,
    conn: Connection,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    make_availability: Callable[..., UUID],
) -> None:
    study_id = make_study()
    make_activity(study_id, window_start=time(8), window_end=time(20))
    participant_id = make_participant(study_id)
    make_availability(participant_id, start_time=time(8), end_time=time(10), weekdays=EVERY_DAY)
    service.run_once(datetime(2026, 11, 2, 7, 0, tzinfo=UTC))
    first = db.load_prompts_on(conn, [participant_id], TODAY)
    conn.execute("DELETE FROM availability WHERE participant_id = %s", (participant_id,))
    make_availability(participant_id, start_time=time(15), end_time=time(18), weekdays=EVERY_DAY)

    service.replan_study_participant(conn, study_id, participant_id, TODAY, NOW)
    once = db.load_prompts_on(conn, [participant_id], TODAY)
    service.replan_study_participant(conn, study_id, participant_id, TODAY, NOW)
    twice = db.load_prompts_on(conn, [participant_id], TODAY)

    assert len(first) == len(once) == len(twice) == 1
    assert once[0].id == twice[0].id
    assert once[0].scheduled_at == twice[0].scheduled_at


def test_send_due_prompts_marks_sent_and_pushes(
    service: SchedulerService,
    conn: Connection,
    push: RecordingPush,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    insert_prompt: Callable[..., UUID],
) -> None:
    study_id = make_study()
    activity_id = make_activity(study_id)
    participant_id = make_participant(study_id)
    prompt_id = insert_prompt(
        participant_id,
        activity_id,
        plan_date=TODAY,
        scheduled_at=NOW - timedelta(minutes=1),
    )
    assert service.lease.refresh(conn)

    assert service.send_due_prompts(conn, NOW) == 1

    assert [message.prompt_id for message in push.messages] == [prompt_id]
    row = conn.execute("SELECT status, sent_at FROM prompt WHERE id = %s", (prompt_id,)).fetchone()
    assert row is not None and row[0] == "sent" and row[1] is not None
    assert service.send_due_prompts(conn, NOW) == 0


def test_send_stops_when_the_lease_is_gone(
    service: SchedulerService,
    conn: Connection,
    push: RecordingPush,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    insert_prompt: Callable[..., UUID],
) -> None:
    study_id = make_study()
    activity_id = make_activity(study_id)
    participant_id = make_participant(study_id)
    prompt_id = insert_prompt(
        participant_id,
        activity_id,
        plan_date=TODAY,
        scheduled_at=NOW - timedelta(minutes=1),
    )
    assert service.lease.refresh(conn)
    conn.execute(
        "UPDATE leader_lease SET expires_at = now() - interval '1 second' WHERE name = %s",
        (service.lease.name,),
    )

    assert service.send_due_prompts(conn, NOW) == 0
    assert push.messages == []
    assert not service.lease.held
    row = conn.execute("SELECT status FROM prompt WHERE id = %s", (prompt_id,)).fetchone()
    assert row is not None and row[0] == "planned"


def test_a_failed_database_call_stops_the_cycle(settings: Settings, push: RecordingPush) -> None:
    service = SchedulerService(
        settings,
        connection_factory=FailingConnection,  # type: ignore[arg-type]
        push_client=push,  # type: ignore[arg-type]
        monotonic=lambda: 0.0,
        replica_id="replica-test",
    )

    service.run_once(NOW)

    assert not service.lease.held
    assert push.messages == []


def test_the_planning_hour_plans_the_next_day(
    service: SchedulerService,
    conn: Connection,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    make_availability: Callable[..., UUID],
) -> None:
    study_id = make_study()
    make_activity(study_id)
    participant_id = make_participant(study_id)
    make_availability(participant_id, start_time=time(8), end_time=time(12), weekdays=EVERY_DAY)

    service.run_once(datetime(2026, 11, 2, 22, 5, tzinfo=UTC))

    runs = conn.execute(
        "SELECT plan_date FROM plan_run WHERE study_id = %s ORDER BY plan_date", (study_id,)
    ).fetchall()
    assert [row[0] for row in runs] == [TODAY, TODAY + timedelta(days=1)]
    tomorrow = db.load_prompts_on(conn, [participant_id], TODAY + timedelta(days=1))
    assert len(tomorrow) == 1 and tomorrow[0].status == "planned"
    assert tomorrow[0].scheduled_at is not None
    assert time(8) <= tomorrow[0].scheduled_at.time() < time(12)


def test_the_study_time_zone_decides_which_day_is_today(
    service: SchedulerService,
    conn: Connection,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    make_availability: Callable[..., UUID],
) -> None:
    study_id = make_study(timezone="Pacific/Auckland")
    make_activity(study_id, window_start=time(14), window_end=time(16))
    participant_id = make_participant(study_id)
    make_availability(participant_id, start_time=time(14), end_time=time(16), weekdays=EVERY_DAY)

    # 23:30 UTC on 1 November is 12:30 on 2 November in Auckland (UTC+13, daylight saving).
    service.run_once(datetime(2026, 11, 1, 23, 30, tzinfo=UTC))

    prompts = db.load_prompts_on(conn, [participant_id], date(2026, 11, 2))
    assert len(prompts) == 1
    assert prompts[0].scheduled_at is not None
    local = prompts[0].scheduled_at.astimezone(ZoneInfo("Pacific/Auckland"))
    assert local.date() == date(2026, 11, 2)
    assert time(14) <= local.time() < time(16)


def test_cutoff_is_the_next_quarter_hour() -> None:
    assert _cutoff_time(datetime(2026, 11, 2, 10, 7, 30)) == time(10, 15)
    assert _cutoff_time(datetime(2026, 11, 2, 10, 15, 0)) == time(10, 15)
    assert _cutoff_time(datetime(2026, 11, 2, 10, 15, 1)) == time(10, 30)
    assert _cutoff_time(datetime(2026, 11, 2, 23, 59, 0)) == time(23, 59, 59)


def test_unknown_participant_is_not_replanned(service: SchedulerService, conn: Connection) -> None:
    assert service.replan_study_participant(conn, uuid4(), uuid4(), TODAY, NOW) is None


def test_participant_without_push_token_gets_marked_sent_without_push(
    service: SchedulerService,
    conn: Connection,
    push: RecordingPush,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    insert_prompt: Callable[..., UUID],
) -> None:
    study_id = make_study()
    activity_id = make_activity(study_id)
    without_token = _insert_participant(conn, study_id, push_token=None)
    with_token = _insert_participant(conn, study_id, push_token="ExponentPushToken[ok]")
    no_token_prompt = insert_prompt(
        without_token,
        activity_id,
        plan_date=TODAY,
        scheduled_at=NOW - timedelta(minutes=2),
    )
    token_prompt = insert_prompt(
        with_token,
        activity_id,
        plan_date=TODAY,
        scheduled_at=NOW - timedelta(minutes=1),
    )
    assert service.lease.refresh(conn)

    assert service.send_due_prompts(conn, NOW) == 1

    assert [message.prompt_id for message in push.messages] == [token_prompt]
    rows = dict(
        conn.execute(
            "SELECT id, status FROM prompt WHERE id = ANY(%s)",
            ([no_token_prompt, token_prompt],),
        ).fetchall()
    )
    assert rows == {no_token_prompt: "sent", token_prompt: "sent"}


def test_device_not_registered_clears_participant_push_token(
    settings: Settings,
    conn: Connection,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    insert_prompt: Callable[..., UUID],
) -> None:
    class RejectingPush:
        def __init__(self, rejected_prompt: UUID) -> None:
            self.rejected_prompt = rejected_prompt

        def send(self, messages: Sequence[PushMessage]) -> list[PushResult]:
            return [
                PushResult(
                    message.prompt_id,
                    delivered=False,
                    error="not registered",
                    error_code="DeviceNotRegistered",
                )
                if message.prompt_id == self.rejected_prompt
                else PushResult(message.prompt_id, delivered=True)
                for message in messages
            ]

    study_id = make_study()
    activity_id = make_activity(study_id)
    stale_participant = _insert_participant(conn, study_id, push_token="ExponentPushToken[dead]")
    healthy_participant = _insert_participant(conn, study_id, push_token="ExponentPushToken[live]")
    stale_prompt = insert_prompt(
        stale_participant,
        activity_id,
        plan_date=TODAY,
        scheduled_at=NOW - timedelta(minutes=2),
    )
    insert_prompt(
        healthy_participant,
        activity_id,
        plan_date=TODAY,
        scheduled_at=NOW - timedelta(minutes=1),
    )
    service = SchedulerService(
        settings,
        connection_factory=lambda: conn,
        push_client=RejectingPush(stale_prompt),  # type: ignore[arg-type]
        monotonic=lambda: 0.0,
        replica_id="replica-test",
    )
    assert service.lease.refresh(conn)

    assert service.send_due_prompts(conn, NOW) == 1

    tokens = dict(
        conn.execute(
            "SELECT id, push_token FROM participant WHERE id = ANY(%s)",
            ([stale_participant, healthy_participant],),
        ).fetchall()
    )
    assert tokens == {
        stale_participant: None,
        healthy_participant: "ExponentPushToken[live]",
    }


def test_new_participant_joining_after_plan_gets_prompts_same_day_after_now(
    settings: Settings,
    conn: Connection,
    push: RecordingPush,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_availability: Callable[..., UUID],
) -> None:
    clock = [0.0]
    service = SchedulerService(
        settings,
        connection_factory=lambda: conn,
        push_client=push,  # type: ignore[arg-type]
        monotonic=lambda: clock[0],
        replica_id="replica-test",
    )
    study_id = make_study()
    make_activity(study_id, window_start=time(8), window_end=time(18))
    first = _insert_participant(conn, study_id)
    make_availability(first, start_time=time(8), end_time=time(18), weekdays=EVERY_DAY)

    service.run_once(datetime(2026, 11, 2, 7, 0, tzinfo=UTC))
    first_before = db.load_prompts_on(conn, [first], TODAY)
    assert len(first_before) == 1

    latecomer = _insert_participant(conn, study_id)
    make_availability(latecomer, start_time=time(8), end_time=time(18), weekdays=EVERY_DAY)
    clock[0] = 20.0

    service.run_once(NOW)

    late_prompts = db.load_prompts_on(conn, [latecomer], TODAY)
    assert len(late_prompts) == 1
    assert late_prompts[0].status == "planned"
    assert late_prompts[0].scheduled_at is not None
    assert late_prompts[0].scheduled_at.astimezone(UTC).time() >= time(10, 15)
    # The first participant is not replanned (its due prompt may have been sent).
    first_after = db.load_prompts_on(conn, [first], TODAY)
    assert [(row.id, row.occurrence, row.scheduled_at) for row in first_after] == [
        (row.id, row.occurrence, row.scheduled_at) for row in first_before
    ]


def test_empty_plan_run_is_replanned_once_a_participant_joins(
    settings: Settings,
    conn: Connection,
    push: RecordingPush,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    make_availability: Callable[..., UUID],
) -> None:
    clock = [0.0]
    service = SchedulerService(
        settings,
        connection_factory=lambda: conn,
        push_client=push,  # type: ignore[arg-type]
        monotonic=lambda: clock[0],
        replica_id="replica-test",
    )
    study_id = make_study()
    make_activity(study_id, window_start=time(8), window_end=time(18))

    service.run_once(datetime(2026, 11, 2, 7, 0, tzinfo=UTC))
    clock[0] = 20.0
    service.run_once(datetime(2026, 11, 2, 7, 5, tzinfo=UTC))
    runs_empty = conn.execute(
        "SELECT planned, unplanned FROM plan_run WHERE study_id = %s AND plan_date = %s",
        (study_id, TODAY),
    ).fetchall()
    assert runs_empty == [(0, 0)]

    participant_id = make_participant(study_id)
    make_availability(participant_id, start_time=time(8), end_time=time(18), weekdays=EVERY_DAY)
    clock[0] = 40.0
    service.run_once(NOW)

    prompts = db.load_prompts_on(conn, [participant_id], TODAY)
    assert len(prompts) == 1
    assert prompts[0].status == "planned"
    assert prompts[0].scheduled_at is not None
    assert prompts[0].scheduled_at.astimezone(UTC).time() >= time(10, 15)
    runs_after = conn.execute(
        "SELECT planned, unplanned FROM plan_run WHERE study_id = %s AND plan_date = %s "
        "ORDER BY created_at, id",
        (study_id, TODAY),
    ).fetchall()
    assert len(runs_after) == 2
    assert (1, 0) in runs_after


def test_availability_change_after_plan_hour_also_replans_tomorrow(
    service: SchedulerService,
    conn: Connection,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    make_availability: Callable[..., UUID],
) -> None:
    study_id = make_study()
    make_activity(study_id, window_start=time(8), window_end=time(20))
    participant_id = make_participant(study_id)
    make_availability(participant_id, start_time=time(8), end_time=time(10), weekdays=EVERY_DAY)

    service.run_once(datetime(2026, 11, 2, 22, 5, tzinfo=UTC))
    tomorrow = TODAY + timedelta(days=1)
    before = db.load_prompts_on(conn, [participant_id], tomorrow)
    assert len(before) == 1
    assert before[0].scheduled_at is not None and before[0].scheduled_at.hour < 10

    conn.execute("DELETE FROM availability WHERE participant_id = %s", (participant_id,))
    make_availability(participant_id, start_time=time(15), end_time=time(18), weekdays=EVERY_DAY)

    changed = service.poll_availability_changes(conn, datetime(2026, 11, 2, 22, 15, tzinfo=UTC))

    assert changed == [(study_id, participant_id)]
    after = db.load_prompts_on(conn, [participant_id], tomorrow)
    assert len(after) == 1
    assert after[0].status == "planned"
    assert after[0].scheduled_at is not None
    assert time(15) <= after[0].scheduled_at.astimezone(UTC).time() < time(18)


def test_restart_rebuilds_fingerprints_without_mass_replans(
    settings: Settings,
    conn: Connection,
    push: RecordingPush,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_availability: Callable[..., UUID],
) -> None:
    study_id = make_study()
    make_activity(study_id, window_start=time(8), window_end=time(20))
    p1 = _insert_participant(conn, study_id)
    p2 = _insert_participant(conn, study_id)
    # Schedule after the 09:00 failover so prompts are still planned when p1 edits at 09:05.
    make_availability(p1, start_time=time(10), end_time=time(12), weekdays=EVERY_DAY)
    make_availability(p2, start_time=time(10), end_time=time(12), weekdays=EVERY_DAY)

    replica_one = SchedulerService(
        settings,
        connection_factory=lambda: conn,
        push_client=push,  # type: ignore[arg-type]
        monotonic=lambda: 0.0,
        replica_id="replica-1",
    )
    replica_one.run_once(datetime(2026, 11, 2, 7, 0, tzinfo=UTC))
    replica_one.lease.release(conn)
    runs_before = conn.execute(
        "SELECT count(*) FROM plan_run WHERE study_id = %s", (study_id,)
    ).fetchone()
    assert runs_before == (1,)

    # Simulate failover: fresh replica starts with empty in-memory fingerprints.
    clock = [0.0]
    replica_two = SchedulerService(
        settings,
        connection_factory=lambda: conn,
        push_client=push,  # type: ignore[arg-type]
        monotonic=lambda: clock[0],
        replica_id="replica-2",
    )
    replica_two.run_once(datetime(2026, 11, 2, 9, 0, tzinfo=UTC))
    runs_after_failover = conn.execute(
        "SELECT count(*) FROM plan_run WHERE study_id = %s", (study_id,)
    ).fetchone()
    assert runs_after_failover == (1,)

    # After rebuilding fingerprints, a subsequent edit by p1 is detected and replanned.
    conn.execute("DELETE FROM availability WHERE participant_id = %s", (p1,))
    make_availability(p1, start_time=time(15), end_time=time(18), weekdays=EVERY_DAY)
    clock[0] = 20.0
    replica_two.run_once(datetime(2026, 11, 2, 9, 5, tzinfo=UTC))

    p1_prompts = db.load_prompts_on(conn, [p1], TODAY)
    assert len(p1_prompts) == 1
    assert p1_prompts[0].scheduled_at is not None
    assert time(15) <= p1_prompts[0].scheduled_at.astimezone(UTC).time() < time(18)
    runs_after_edit = conn.execute(
        "SELECT count(*) FROM plan_run WHERE study_id = %s", (study_id,)
    ).fetchone()
    assert runs_after_edit == (2,)


def test_reduced_prompts_per_day_treats_sent_overflow_as_fixed_without_aborting(
    service: SchedulerService,
    conn: Connection,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    make_availability: Callable[..., UUID],
) -> None:
    study_id = make_study()
    activity_id = make_activity(
        study_id,
        prompts_per_day=3,
        min_gap_minutes=60,
        window_start=time(8),
        window_end=time(20),
    )
    participant_id = make_participant(study_id)
    make_availability(participant_id, start_time=time(8), end_time=time(20), weekdays=EVERY_DAY)

    service.run_once(datetime(2026, 11, 2, 7, 0, tzinfo=UTC))
    before = db.load_prompts_on(conn, [participant_id], TODAY)
    assert len(before) == 3

    # Occurrence 2 was already sent at 15:00; researcher then lowers prompts_per_day to 1.
    overflow = next(row for row in before if row.occurrence == 2)
    sent_at = datetime(2026, 11, 2, 15, 0, tzinfo=UTC)
    conn.execute(
        "UPDATE prompt SET status = 'sent', scheduled_at = %s, sent_at = now() WHERE id = %s",
        (sent_at, overflow.id),
    )
    conn.execute("UPDATE activity SET prompts_per_day = 1 WHERE id = %s", (activity_id,))
    conn.execute("DELETE FROM availability WHERE participant_id = %s", (participant_id,))
    make_availability(participant_id, start_time=time(14), end_time=time(18), weekdays=EVERY_DAY)

    changed = service.poll_availability_changes(conn, datetime(2026, 11, 2, 13, 30, tzinfo=UTC))

    assert changed == [(study_id, participant_id)]
    after = {row.occurrence: row for row in db.load_prompts_on(conn, [participant_id], TODAY)}
    assert after[2].status == "sent"
    assert after[2].scheduled_at == sent_at
    assert after[0].status == "planned"
    assert after[0].scheduled_at is not None
    # Occurrence 0 must respect the 60-minute gap against the sent overflow occurrence 2.
    assert abs((after[0].scheduled_at - sent_at).total_seconds()) >= 60 * 60


def test_replan_error_keeps_old_fingerprint_and_does_not_stop_other_studies(
    service: SchedulerService,
    conn: Connection,
    monkeypatch: pytest.MonkeyPatch,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    make_availability: Callable[..., UUID],
) -> None:
    broken_study = make_study()
    make_activity(broken_study, window_start=time(8), window_end=time(20))
    broken_participant = make_participant(broken_study)
    make_availability(broken_participant, start_time=time(8), end_time=time(12), weekdays=EVERY_DAY)

    healthy_study = make_study()
    make_activity(healthy_study, window_start=time(8), window_end=time(20))
    healthy_participant = make_participant(healthy_study)
    make_availability(
        healthy_participant, start_time=time(8), end_time=time(12), weekdays=EVERY_DAY
    )

    service.run_once(datetime(2026, 11, 2, 7, 0, tzinfo=UTC))
    for participant_id in (broken_participant, healthy_participant):
        conn.execute("DELETE FROM availability WHERE participant_id = %s", (participant_id,))
        make_availability(participant_id, start_time=time(15), end_time=time(18), weekdays=EVERY_DAY)

    original = service.replan_study_participant
    fail_once = [True]

    def flaky(
        c: Connection, s_id: UUID, p_id: UUID, d: date, at: datetime
    ) -> object:
        if s_id == broken_study and fail_once[0]:
            raise RuntimeError("boom")
        return original(c, s_id, p_id, d, at)

    monkeypatch.setattr(service, "replan_study_participant", flaky)

    changed_first = service.poll_availability_changes(conn, NOW)
    assert changed_first == [(healthy_study, healthy_participant)]

    # Once the error is gone, the broken participant is retried because its fingerprint stayed old.
    fail_once[0] = False
    changed_second = service.poll_availability_changes(conn, NOW)
    assert changed_second == [(broken_study, broken_participant)]


def test_lease_lost_before_write_plan_writes_nothing(
    service: SchedulerService,
    conn: Connection,
    monkeypatch: pytest.MonkeyPatch,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    make_availability: Callable[..., UUID],
) -> None:
    study_id = make_study()
    make_activity(study_id)
    participant_id = make_participant(study_id)
    make_availability(participant_id, start_time=time(8), end_time=time(12), weekdays=EVERY_DAY)
    assert service.lease.refresh(conn)

    from scheduler import service as service_module

    real_plan_day = service_module.plan_day

    def slow_plan_day(*args: object, **kwargs: object) -> object:
        plan = real_plan_day(*args, **kwargs)
        # Another replica took over while the search was running.
        conn.execute(
            "UPDATE leader_lease SET holder = 'other-replica' WHERE name = %s",
            (service.lease.name,),
        )
        return plan

    monkeypatch.setattr(service_module, "plan_day", slow_plan_day)

    result = service.plan_study(conn, study_id, TODAY, datetime(2026, 11, 2, 7, 0, tzinfo=UTC))

    assert result is None
    assert not service.lease.held
    assert db.load_prompts_on(conn, [participant_id], TODAY) == []
    runs = conn.execute("SELECT count(*) FROM plan_run WHERE study_id = %s", (study_id,)).fetchone()
    assert runs == (0,)
    audits = conn.execute(
        "SELECT count(*) FROM audit_log WHERE target = %s", (str(study_id),)
    ).fetchone()
    assert audits == (0,)


def test_load_history_fills_14_day_response_history_in_study_timezone(
    service: SchedulerService,
    conn: Connection,
    make_study: Callable[..., UUID],
    make_activity: Callable[..., UUID],
    make_participant: Callable[..., UUID],
    insert_prompt: Callable[..., UUID],
) -> None:
    # Pacific/Auckland is UTC+13 in November.
    study_id = make_study(timezone="Pacific/Auckland")
    activity_id = make_activity(study_id)
    participant_id = make_participant(study_id)
    auckland = ZoneInfo("Pacific/Auckland")
    plan_date = date(2026, 11, 15)

    # Local 09:00 -> part 0 (morning); local 15:00 -> part 2 (afternoon); local 07:00 -> None.
    for day_offset, local_hour, status in [
        (1, 9, "answered"),
        (2, 9, "sent"),
        (3, 9, "expired"),
        (4, 9, "planned"),
        (5, 9, "unplanned"),
        (14, 15, "answered"),
        (15, 15, "answered"),
        (0, 15, "answered"),
        (2, 7, "answered"),
    ]:
        day = plan_date - timedelta(days=day_offset)
        scheduled = (
            None
            if status == "unplanned"
            else datetime.combine(day, time(local_hour, 0), tzinfo=auckland).astimezone(UTC)
        )
        insert_prompt(
            participant_id,
            activity_id,
            plan_date=day,
            occurrence=local_hour,
            scheduled_at=scheduled,
            status=status,
        )

    history = service._load_history(conn, [participant_id], plan_date, auckland)

    assert history.responses == (
        PartResponses(participant_id=str(participant_id), part=0, sent=3, answered=1),
        PartResponses(participant_id=str(participant_id), part=2, sent=1, answered=1),
    )
