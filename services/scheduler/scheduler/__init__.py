"""Fieldnote scheduler: a pure constraint-satisfaction planner for prompts.

Only the pure planning API (model, plan, solver) is re-exported here; the daemon,
PostgreSQL layer, and Expo client live in their own submodules so offline tests and
the evaluation suite can import ``scheduler`` without pulling in runtime I/O.
"""

from .model import (
    Activity,
    AvailabilityInterval,
    CutReason,
    DayPlan,
    FixedPrompt,
    HistoricalPrompt,
    History,
    Participant,
    PlannedPrompt,
    PromptKey,
    RecentDayParts,
    ScheduleStyle,
    StudyConfig,
    StudyDay,
    TimeWindow,
    UnplannedPrompt,
    UnplannedReason,
)
from .plan import plan_day, replan_participant
from .solver import DEFAULT_NODE_LIMIT, SearchOptions, solve_study

__all__ = [
    "Activity",
    "AvailabilityInterval",
    "CutReason",
    "DEFAULT_NODE_LIMIT",
    "DayPlan",
    "FixedPrompt",
    "HistoricalPrompt",
    "History",
    "Participant",
    "PlannedPrompt",
    "PromptKey",
    "RecentDayParts",
    "ScheduleStyle",
    "SearchOptions",
    "StudyConfig",
    "StudyDay",
    "TimeWindow",
    "UnplannedPrompt",
    "UnplannedReason",
    "plan_day",
    "replan_participant",
    "solve_study",
]
