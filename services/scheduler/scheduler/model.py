"""Immutable input and output of the scheduler.

The scheduler is a pure library: nothing here reads the database, the network or the clock.
``service.py`` builds a ``StudyDay`` from Postgres rows and hands it to ``plan.py`` / ``immediate.py``.
All times inside a planning day are in the study's time zone; a slot is a quarter of an hour
on the clock (08:00, 08:15, ...), and the end of a window or interval is exclusive.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, tzinfo
from enum import StrEnum

WEEKDAYS = frozenset(range(1, 8))  # ISO 8601: Monday is 1, Sunday is 7
DAY_PARTS = 4  # 08:00-11:00, 11:00-14:00, 14:00-18:00, 18:00-22:00 (see domains.py)

# Approximate load on the media worker queue (media.process has prefetch_count=1).
# Video is 5 mostly because a single upload keeps that worker busy for ages.
ENTRY_TYPE_WEIGHTS: dict[str, int] = {
    "video": 5,
    "photo": 2,
    "audio": 2,
    "text": 1,
    "scale": 1,
    "choice": 1,
}
"""The load one prompt puts on a 15-minute slot, by entry type."""

# Keep this separate: generator.py draws from ENTRY_TYPE_WEIGHTS, whose keys define its stream.
EXTRA_ENTRY_TYPE_WEIGHTS: dict[str, int] = {"drawing": 2}


def entry_type_weight(entry_type: str) -> int:
    """Return a known entry load without changing the generator's fixed type set."""
    if entry_type in ENTRY_TYPE_WEIGHTS:
        return ENTRY_TYPE_WEIGHTS[entry_type]
    if entry_type in EXTRA_ENTRY_TYPE_WEIGHTS:
        return EXTRA_ENTRY_TYPE_WEIGHTS[entry_type]
    raise ValueError(f"unknown entry type {entry_type!r}")


class ScheduleStyle(StrEnum):
    """How a study values varied against routine times (FR-50).

    Maps to the soft-score weights (V, F) in solver.py:
    varied -> (1.0, 0.0), balanced -> (0.5, 0.5), fixed -> (0.0, 1.0).
    """

    FIXED = "fixed"
    BALANCED = "balanced"
    VARIED = "varied"


# Fixed gets 0.25 instead of 0.5 so receptivity doesn't drown out the routine bonus F.
STYLE_RECEPTIVITY_WEIGHTS: dict[ScheduleStyle, float] = {
    ScheduleStyle.VARIED: 0.5,
    ScheduleStyle.BALANCED: 0.5,
    ScheduleStyle.FIXED: 0.25,
}
"""Default weight of the receptivity score term R per schedule style."""


class UnplannedReason(StrEnum):
    """The values stored in ``prompt.unplanned_reason`` (FR-35, FR-51).

    When a prompt ends up assigned to ⊥ ("not planned"), this records which hard constraint
    blocked it -- or ``search_cut`` if the budget ran out before we proved no slot fits.
    """

    OUTSIDE_AVAILABILITY = "outside_availability"  # window ∩ availability is empty
    MIN_GAP_INFEASIBLE = "min_gap_infeasible"  # blocked by min-gap against own fixed/planned prompts
    DAILY_CAP = "daily_cap"  # participant already hit max_prompts_per_day
    SLOT_CAP = "slot_cap"  # every candidate slot hit max_prompts_per_slot or weighted slot_capacity
    SEARCH_CUT = "search_cut"  # node or time limit cut the run; an unexplored branch might still fit


class CutReason(StrEnum):
    """Why a run stopped before proving the plan optimal."""

    NODE_LIMIT = "node_limit"  # deterministic node budget ran out
    TIME_LIMIT = "time_limit"  # wall-clock safety net (10 s in service.py) fired first


# frozen makes the key immutable and hashable (usable as a dict key); order=True gives the
# sort order that breaks MRV ties deterministically.
@dataclass(frozen=True, order=True)
class PromptKey:
    """One occurrence of one activity, the unit the scheduler plans.

    Together with ``participant_id``, this identifies one CSP variable:
    ``(participant_id, activity_id, occurrence)``. Nightly prompts use ``0..prompts_per_day-1``;
    immediate prompts start at 1000 so keys never clash.
    """

    activity_id: str
    occurrence: int

    def __post_init__(self) -> None:
        """Reject an empty activity id or a negative occurrence."""
        if not self.activity_id:
            raise ValueError("activity_id must not be empty")
        if self.occurrence < 0:
            raise ValueError("occurrence must not be negative")


@dataclass(frozen=True)
class TimeWindow:
    """The hours of the day in which an activity may be asked (unary constraint).

    Half-open ``[start, end)`` in the study's local time zone.
    """

    start: time
    end: time

    def __post_init__(self) -> None:
        """Reject reversed or time-zone-aware bounds, so the window is well formed."""
        if self.start.tzinfo is not None or self.end.tzinfo is not None:
            raise ValueError("window times must be naive; the study carries the time zone")
        if self.start >= self.end:
            raise ValueError("window start must be before its end")


@dataclass(frozen=True)
class Activity:
    """What is asked each day and the rules for when it may be asked.

    Defines both a unary constraint (``window``) and the binary constraint (``min_gap_minutes``
    between any two prompts of the same participant; when activities differ, the larger gap wins).
    """

    id: str
    # prompts_per_day creates that many CSP variables (occurrence 0..n-1) per participant.
    prompts_per_day: int
    # min_gap_minutes is the binary constraint between two prompts of one participant.
    min_gap_minutes: int
    window: TimeWindow
    entry_types: tuple[str, ...] = ("text",)

    def __post_init__(self) -> None:
        """Normalise entry types and validate the numbers, so the solver can trust the input."""
        # frozen=True makes normal assignment blow up, so object.__setattr__ it is
        object.__setattr__(self, "entry_types", tuple(self.entry_types))
        if not self.id:
            raise ValueError("activity id must not be empty")
        if self.prompts_per_day < 0:
            raise ValueError("prompts_per_day must not be negative")
        if self.min_gap_minutes < 0:
            raise ValueError("min_gap_minutes must not be negative")
        if not self.entry_types:
            raise ValueError("an activity needs at least one entry type")
        for entry_type in sorted(set(self.entry_types)):
            try:
                entry_type_weight(entry_type)
            except ValueError:
                raise ValueError(f"unknown entry type {entry_type!r}") from None

    @property
    def weight(self) -> int:
        """The load of one prompt, the heaviest of its entry types.

        A participant asked for an activity with several entry types may choose any of them,
        so the activity weighs as its heaviest type.
        """
        return max(entry_type_weight(entry_type) for entry_type in self.entry_types)


@dataclass(frozen=True)
class AvailabilityInterval:
    """One interval of the participant's availability, repeated on some weekdays.

    Half-open ``[start, end)`` in the study's time zone; feeds the unary domain intersection.
    """

    start: time
    end: time
    weekdays: frozenset[int]

    def __post_init__(self) -> None:
        """Reject empty or reversed intervals and weekdays outside 1..7 (ISO 8601)."""
        # Normalise to frozenset so callers can pass any iterable of ISO weekdays.
        object.__setattr__(self, "weekdays", frozenset(self.weekdays))
        if self.start.tzinfo is not None or self.end.tzinfo is not None:
            raise ValueError("availability times must be naive")
        if self.start >= self.end:
            raise ValueError("availability start must be before its end")
        if not self.weekdays:
            raise ValueError("an availability interval needs at least one weekday")
        if not self.weekdays <= WEEKDAYS:
            raise ValueError("weekdays must be in 1..7 (Monday to Sunday)")


@dataclass(frozen=True)
class Participant:
    """A participation with its declared availability (FR-05, FR-46).

    ``any_time`` means the whole activity window; the intervals are ignored then. A participant
    with neither the flag nor intervals has no availability at all, which produces
    ``outside_availability`` for every prompt.
    """

    id: str
    availability: tuple[AvailabilityInterval, ...] = ()
    any_time: bool = False

    def __post_init__(self) -> None:
        """Normalise the availability to a tuple and require a participant id."""
        object.__setattr__(self, "availability", tuple(self.availability))
        if not self.id:
            raise ValueError("participant id must not be empty")


@dataclass(frozen=True)
class StudyConfig:
    """The settings of a study that the constraints and the score use.

    Carries the three global hard-constraint limits (``max_prompts_per_day`` per participant,
    ``max_prompts_per_slot`` across the study, and the optional cross-study weighted
    ``slot_capacity``) plus the soft-objective style and receptivity weight.
    """

    id: str
    schedule_style: ScheduleStyle = ScheduleStyle.VARIED
    max_prompts_per_day: int = 4  # global cap per participant
    max_prompts_per_slot: int = 1  # global cap per 15-min slot inside this study
    time_zone: tzinfo = UTC
    slot_capacity: int | None = None  # global weighted cap shared across all running studies (None = off)
    receptivity_weight: float | None = None  # overrides STYLE_RECEPTIVITY_WEIGHTS when set (0.0 disables R)

    def __post_init__(self) -> None:
        """Reject limits below one, which would make the daily cap or slot cap unsatisfiable."""
        if not self.id:
            raise ValueError("study id must not be empty")
        if self.max_prompts_per_day < 1:
            raise ValueError("max_prompts_per_day must be at least 1")
        if self.max_prompts_per_slot < 1:
            raise ValueError("max_prompts_per_slot must be at least 1")
        if self.slot_capacity is not None and self.slot_capacity < 1:
            raise ValueError("slot_capacity must be at least 1 when set")
        if self.receptivity_weight is not None and self.receptivity_weight < 0:
            raise ValueError("receptivity_weight must not be negative")

    @property
    def effective_receptivity_weight(self) -> float:
        """The weight of the receptivity term R, defaulting to the style's moderate weight."""
        if self.receptivity_weight is not None:
            return self.receptivity_weight
        return STYLE_RECEPTIVITY_WEIGHTS[self.schedule_style]


@dataclass(frozen=True)
class FixedPrompt:
    """A prompt already sent today. It stays fixed and still uses the counters and the gap.

    Also reused by ``replan_participant`` to pass other participants' already-planned prompts
    as fixed occupancy in the per-slot and weighted-capacity counters.
    """

    participant_id: str
    activity_id: str
    occurrence: int
    scheduled_at: datetime

    def __post_init__(self) -> None:
        """Reject empty ids and a negative occurrence."""
        if not self.participant_id or not self.activity_id:
            raise ValueError("fixed prompt ids must not be empty")
        if self.occurrence < 0:
            raise ValueError("occurrence must not be negative")


@dataclass(frozen=True)
class HistoricalPrompt:
    """A prompt of an earlier day, used by the soft preference score (V and F).

    Compared against today's matching ``(participant_id, activity_id, occurrence)``:
    >= 60 min away earns V, same 15-min slot earns F.
    """

    participant_id: str
    activity_id: str
    occurrence: int
    scheduled_at: datetime

    def __post_init__(self) -> None:
        """Reject empty ids and a negative occurrence."""
        if not self.participant_id or not self.activity_id:
            raise ValueError("historical prompt ids must not be empty")
        if self.occurrence < 0:
            raise ValueError("occurrence must not be negative")


@dataclass(frozen=True)
class RecentDayParts:
    """The parts of the day a participant already had prompts in over the last three days.

    Covering a part that is *not* in this set today earns +1 on the variety term V.
    """

    participant_id: str
    parts: frozenset[int]

    def __post_init__(self) -> None:
        """Reject day parts outside 0..3 and freeze the set."""
        object.__setattr__(self, "parts", frozenset(self.parts))
        if not self.participant_id:
            raise ValueError("participant id must not be empty")
        if not self.parts <= frozenset(range(DAY_PARTS)):
            raise ValueError("parts must be in 0..3")


@dataclass(frozen=True)
class PartResponses:
    """How a participant answered the prompts sent in one part of the day, over recent days.

    ``sent`` counts every prompt that reached the participant (sent, answered or expired) over
    the last 14 days; ``answered`` counts the ones they answered. The receptivity term R turns
    this into a Laplace-smoothed rate ``(answered + 1) / (sent + 2)`` (0.5 with no history).
    """

    participant_id: str
    part: int
    sent: int
    answered: int

    def __post_init__(self) -> None:
        """Reject counts that make no sense (answered must not exceed sent)."""
        if not self.participant_id:
            raise ValueError("participant id must not be empty")
        if not 0 <= self.part < DAY_PARTS:
            raise ValueError("part must be in 0..3")
        if self.sent < 0 or not 0 <= self.answered <= self.sent:
            raise ValueError("answered must be between 0 and sent")


@dataclass(frozen=True)
class History:
    """What the soft score needs to know about the previous days.

    When ``responses`` has no sent prompts at all, R contributes 0.0 instead of a flat 0.5 prior
    so studies with no response history keep the exact V+F scale.
    """

    yesterday: tuple[HistoricalPrompt, ...] = ()
    recent_parts: tuple[RecentDayParts, ...] = ()
    responses: tuple[PartResponses, ...] = ()

    def __post_init__(self) -> None:
        """Freeze the incoming sequences so the history is immutable."""
        # Freeze incoming sequences so History stays hashable/immutable.
        object.__setattr__(self, "yesterday", tuple(self.yesterday))
        object.__setattr__(self, "recent_parts", tuple(self.recent_parts))
        object.__setattr__(self, "responses", tuple(self.responses))


@dataclass(frozen=True)
class StudyDay:
    """The whole input of one planning run for one study and one day."""

    study: StudyConfig
    plan_date: date
    activities: tuple[Activity, ...]
    participants: tuple[Participant, ...]
    history: History = field(default_factory=History)

    def __post_init__(self) -> None:
        """Freeze the activity and participant sequences into tuples."""
        object.__setattr__(self, "activities", tuple(self.activities))
        object.__setattr__(self, "participants", tuple(self.participants))


@dataclass(frozen=True)
class PlannedPrompt:
    """A prompt placed at a slot. ``fixed`` marks a prompt that was already sent today."""

    participant_id: str
    activity_id: str
    occurrence: int
    scheduled_at: datetime
    fixed: bool = False

    @property
    def key(self) -> PromptKey:
        """Compound ``(activity_id, occurrence)`` identifier for this prompt."""
        return PromptKey(self.activity_id, self.occurrence)


@dataclass(frozen=True)
class UnplannedPrompt:
    """A prompt the scheduler could not place (assigned to ⊥), with the reason stored in the database."""

    participant_id: str
    activity_id: str
    occurrence: int
    reason: UnplannedReason

    @property
    def key(self) -> PromptKey:
        """Compound ``(activity_id, occurrence)`` identifier for this prompt."""
        return PromptKey(self.activity_id, self.occurrence)


@dataclass(frozen=True)
class DayPlan:
    """The result of one run.

    ``planned`` includes prompts already sent today (``fixed=True``). Plans are ranked
    lexicographically by ``(planned_count, score)``, so soft preferences never trade away a
    plannable prompt. ``finished`` is false when a node or time limit cut the search, so the
    plan is the best found and not proven optimal; ``cut_reason`` records which limit fired.
    ``solve_ms`` is measured and therefore excluded from equality.
    """

    plan_date: date
    planned: tuple[PlannedPrompt, ...] = ()
    unplanned: tuple[UnplannedPrompt, ...] = ()
    score: float = 0.0
    finished: bool = True
    nodes_expanded: int = 0
    backtracks: int = 0
    solve_ms: int = field(default=0, compare=False)  # excluded from == so tests don't fight the clock
    cut_reason: CutReason | None = None

    def __post_init__(self) -> None:
        """Reject a finished plan that still carries a cut reason."""
        if self.finished and self.cut_reason is not None:
            raise ValueError("a finished plan cannot have a cut reason")

    @property
    def planned_count(self) -> int:
        """Primary term of the lexicographic objective ``(planned_count, score)``."""
        return len(self.planned)

    @property
    def unplanned_count(self) -> int:
        """Number of prompts left at ⊥."""
        return len(self.unplanned)

    @property
    def cut(self) -> bool:
        """True when the search was cut and the plan is not proven optimal."""
        return not self.finished


__all__ = [
    "Activity",
    "AvailabilityInterval",
    "CutReason",
    "DAY_PARTS",
    "DayPlan",
    "ENTRY_TYPE_WEIGHTS",
    "EXTRA_ENTRY_TYPE_WEIGHTS",
    "FixedPrompt",
    "HistoricalPrompt",
    "History",
    "PartResponses",
    "Participant",
    "PlannedPrompt",
    "PromptKey",
    "RecentDayParts",
    "STYLE_RECEPTIVITY_WEIGHTS",
    "ScheduleStyle",
    "StudyConfig",
    "StudyDay",
    "TimeWindow",
    "UnplannedPrompt",
    "UnplannedReason",
    "WEEKDAYS",
    "entry_type_weight",
]
