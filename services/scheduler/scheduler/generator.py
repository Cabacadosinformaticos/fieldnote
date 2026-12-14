"""Deterministic synthetic studies for tests, the evaluation and a later load generator.

Every study is built from a local ``random.Random(seed)`` instance so tests and the tables in
``evaluation_suite.py`` replay the exact same instances on any machine.
"""

from __future__ import annotations

import random
from collections.abc import Sequence
from datetime import UTC, date, datetime, time, timedelta

from .domains import minute_to_time
from .model import (
    ENTRY_TYPE_WEIGHTS,
    Activity,
    AvailabilityInterval,
    HistoricalPrompt,
    History,
    Participant,
    RecentDayParts,
    ScheduleStyle,
    StudyConfig,
    StudyDay,
    TimeWindow,
)

# Fixed Monday (ISO weekday 1) so weekday-based availability stays constant across runs.
DEFAULT_PLAN_DATE = date(2026, 11, 2)
# Bounds of synthetic availability, in minutes after midnight.
EARLIEST = 6 * 60   # 06:00 (slot 24) — earliest synthetic availability start
LATEST = 22 * 60    # 22:00 (slot 88) — latest synthetic availability end


def generate_study(
    seed: int,
    *,
    participant_count: int = 10,
    activity_count: int = 4,
    plan_date: date | None = None,
    with_history: bool = True,
    slot_capacity: int | None = None,
) -> StudyDay:
    """Build a reproducible study from ``seed``.

    The generator varies the schedule style, the limits, the number of prompts, the windows,
    the gaps, the availability intervals (including "any time") and, when asked, yesterday's
    plan and the parts of the day covered in the last three days. Entry types come from their
    own random stream, so the other draws, and every existing expected value, stay the same.
    """
    if participant_count < 0:
        raise ValueError("participant_count must not be negative")
    if activity_count < 0:
        raise ValueError("activity_count must not be negative")
    # Local RNG so we never touch Python's global random module state.
    rng = random.Random(seed)
    # Default date is fixed (a Monday), so the same seed gives the same instance on any day.
    plan_date = plan_date or DEFAULT_PLAN_DATE
    style = rng.choice(list(ScheduleStyle))
    # Daily cap scales with activity count; per-slot cap scales with ~1/4 of participants
    # so bigger studies still have real contention without choking down to 1 prompt per slot.
    max_prompts_per_day = rng.randint(max(1, activity_count), max(2, activity_count * 2 + 1))
    span = max(1, participant_count)
    max_prompts_per_slot = rng.randint(1, max(1, span // 4 + 1))

    # Separate stream added when weighted entry-type capacity came in, keeping all prior draws stable.
    entry_type_rng = random.Random(f"{seed}-entry-types")
    activities = tuple(
        _generate_activity(rng, entry_type_rng, index) for index in range(activity_count)
    )
    participants = tuple(
        _generate_participant(rng, index, plan_date) for index in range(participant_count)
    )
    history = (
        _generate_history(rng, participants, activities, plan_date) if with_history else History()
    )
    # Receptivity (response probability per part of the day) is not part of the study the planner
    # sees. It is drawn separately by generate_response_probabilities below.
    # Synthetic studies stay in UTC so evaluation isn't noisy around DST transitions.
    study = StudyConfig(
        id=f"study-{seed}",
        schedule_style=style,
        max_prompts_per_day=max_prompts_per_day,
        max_prompts_per_slot=max_prompts_per_slot,
        time_zone=UTC,
        slot_capacity=slot_capacity,
    )
    return StudyDay(
        study=study,
        plan_date=plan_date,
        activities=activities,
        participants=participants,
        history=history,
    )


def _generate_activity(rng: random.Random, entry_type_rng: random.Random, index: int) -> Activity:
    """Draw one synthetic activity with a daytime window, daily frequency, gap and entry types."""
    # poor man's weighted choice, keeps the rng draws obvious
    start_hour = rng.choice((7, 8, 8, 9, 9))
    end_hour = rng.choice((19, 20, 21, 22))
    if end_hour <= start_hour:
        end_hour = start_hour + 4
    prompts_per_day = rng.choice((1, 1, 1, 2))  # 75% once a day, 25% twice a day
    gap = rng.choice((0, 30, 45, 60, 90, 120))  # 0..2 h minimum gap in minutes
    # Sort the key list before sampling so entry_type_rng doesn't depend on dict insertion order.
    candidates = sorted(ENTRY_TYPE_WEIGHTS)
    entry_types = tuple(
        sorted(entry_type_rng.sample(candidates, entry_type_rng.randint(1, len(candidates))))
    )
    return Activity(
        id=f"activity-{index:02d}",
        prompts_per_day=prompts_per_day,
        min_gap_minutes=gap,
        window=TimeWindow(time(hour=start_hour), time(hour=end_hour)),
        entry_types=entry_types,
    )


def _generate_participant(rng: random.Random, index: int, plan_date: date) -> Participant:
    """Draw one participant: either 25% 'any time' or 1-2 explicit 15-minute-aligned intervals."""
    # "Any time" participants have no intervals, like participants who did not restrict their
    # availability in the app.
    if rng.random() < 0.25:
        return Participant(id=f"participant-{index:03d}", any_time=True)

    intervals: list[AvailabilityInterval] = []
    for _ in range(rng.randint(1, 2)):
        # Start on a 15-min slot in [06:00, 21:00) so there is at least 1 h left before LATEST.
        start = rng.randrange(EARLIEST // 15, (LATEST - 60) // 15) * 15
        # Interval lasts 1 h (4 slots) to 10 h (40 slots), clipped at 22:00.
        end = min(start + rng.randint(4, 40) * 15, LATEST)
        if end <= start:
            continue
        weekdays = frozenset(rng.sample(range(1, 8), rng.randint(1, 7)))  # ISO 1=Mon..7=Sun
        if rng.random() < 0.05:
            # A few participants are unavailable on the plan date, to exercise the reason.
            alternatives = tuple(day for day in weekdays if day != plan_date.isoweekday())
            # If removing plan_date emptied the set, fall back to the next weekday (e.g. Mon 1 -> Tue 2).
            weekdays = frozenset(alternatives or ((plan_date.isoweekday() % 7) + 1,))
        intervals.append(
            AvailabilityInterval(
                start=minute_to_time(start), end=minute_to_time(end), weekdays=weekdays
            )
        )
    return Participant(id=f"participant-{index:03d}", availability=tuple(intervals))


def _generate_history(
    rng: random.Random,
    participants: tuple[Participant, ...],
    activities: tuple[Activity, ...],
    plan_date: date,
) -> History:
    """Synthesize recent day-part coverage (last 3 days) and yesterday's prompts for V and F."""
    yesterday = plan_date - timedelta(days=1)
    historical: list[HistoricalPrompt] = []
    recent: list[RecentDayParts] = []
    for participant in participants:
        # Four day parts (0..3): 08-11, 11-14, 14-18, 18-22.
        covered = frozenset(rng.sample(range(4), rng.randint(1, 4)))
        recent.append(RecentDayParts(participant.id, covered))
        for activity in activities:
            for occurrence in range(activity.prompts_per_day):
                # ~60% of prompts existed yesterday; the rest leave V/F with no yesterday reference.
                if rng.random() >= 0.6:
                    continue
                start = activity.window.start.hour * 60 + activity.window.start.minute
                end = activity.window.end.hour * 60 + activity.window.end.minute
                slots = max(1, (end - start) // 15)  # 15-min slots inside the activity window
                minute = start + rng.randrange(slots) * 15
                historical.append(
                    HistoricalPrompt(
                        participant_id=participant.id,
                        activity_id=activity.id,
                        occurrence=occurrence,
                        scheduled_at=datetime.combine(
                            yesterday, minute_to_time(minute), tzinfo=UTC
                        ),
                    )
                )
    # yesterday feeds the preference to keep the same hour as the day before. recent_parts feeds
    # the preference to cover parts of the day not covered recently.
    return History(yesterday=tuple(historical), recent_parts=tuple(recent))


def generate_response_probabilities(
    seed: int,
    participants: Sequence[Participant],
) -> dict[str, tuple[float, float, float, float]]:
    """Deterministic hidden answer probability per part of the day (0..3) for each participant.

    Uses its own random stream derived from ``seed`` so :func:`generate_study`'s existing draws
    stay unchanged. Participants are iterated in ID order so the result is invariant to input
    ordering. Each participant receives four distinct receptivity tiers shuffled across the four
    day parts, representing participants who respond reliably at some times of day and rarely at
    others.
    """
    # Why four values: people answer more in some parts of the day (for example evening) than in
    # others. The evaluation uses this to compare plans that spread prompts over the day with
    # plans that do not, which a single probability per participant could not show.
    # The planner never sees these numbers — only the simulated answered/expired outcomes drawn
    # from them during the multi-day receptivity evaluation (Table 4 in the M3 report).
    rng = random.Random(f"{seed}-receptivity")
    # One probability from each band (high, mid-high, mid-low, low), then shuffled per person
    # across the 4 day parts so every participant has clearly better and worse times of day.
    tiers = ((0.75, 0.95), (0.45, 0.65), (0.20, 0.40), (0.05, 0.20))
    probabilities: dict[str, tuple[float, float, float, float]] = {}
    # Sorted by id so the random draws are assigned to the same participant on every run.
    for participant in sorted(participants, key=lambda item: item.id):
        values = [rng.uniform(low, high) for low, high in tiers]
        rng.shuffle(values)
        probabilities[participant.id] = (values[0], values[1], values[2], values[3])
    return probabilities


# Public API of this module, used by the tests and by evaluation_suite.py.
__all__ = ["DEFAULT_PLAN_DATE", "generate_response_probabilities", "generate_study"]
