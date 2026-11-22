"""Immediate prompt placement using the nightly planner's hard constraints.

A researcher may request an activity outside the nightly plan. This module finds the first
15-minute slot from ``now`` (allowing the current slot even when partly elapsed) that respects
availability, the activity window, minimum gap against the participant's other prompts of the day,
the participant's daily cap, the study's per-slot cap and the platform-wide weighted slot capacity.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime

from .domains import (
    SLOTS_PER_DAY,
    forbidden_mask_for_second,
    indexes_to_mask,
    mask_between,
    prompt_slot_indexes,
    second_of_day,
    slot_datetime,
    slot_index_of,
)
from .model import (
    Activity,
    FixedPrompt,
    Participant,
    StudyConfig,
    UnplannedReason,
)

IMMEDIATE_OCCURRENCE_BASE = 1000
"""Immediate prompts start at occurrence 1000 so they never collide with nightly plan keys."""


@dataclass(frozen=True)
class ImmediatePlacement:
    """Result of trying to place one immediate prompt on ``plan_date``."""

    scheduled_at: datetime | None
    reason: UnplannedReason | None

    @property
    def planned(self) -> bool:
        return self.scheduled_at is not None


def find_immediate_slot(
    *,
    study: StudyConfig,
    activity: Activity,
    participant: Participant,
    plan_date: date,
    now: datetime,
    activities_by_id: Mapping[str, Activity],
    own_prompts: Sequence[FixedPrompt] = (),
    slot_counts: Mapping[int, int] | None = None,
    weighted_slot_load: Mapping[int, int] | None = None,
) -> ImmediatePlacement:
    """Return the earliest feasible slot today from ``now``, or the blocking reason.

    ``own_prompts`` are this participant's prompts on ``plan_date`` (planned, sent, answered or
    expired). ``slot_counts`` counts every prompt of ``study`` on ``plan_date`` per slot,
    including ``own_prompts``. ``weighted_slot_load`` is the total weighted load per slot across
    all running studies (including ``study`` and ``own_prompts``).
    """
    local_now = now.astimezone(study.time_zone)
    if local_now.date() != plan_date or local_now.time() >= activity.window.end:
        return ImmediatePlacement(None, UnplannedReason.OUTSIDE_AVAILABILITY)

    first_slot = slot_index_of(local_now)
    remaining_mask = mask_between(first_slot, SLOTS_PER_DAY - 1)
    domain = indexes_to_mask(prompt_slot_indexes(participant, activity, plan_date)) & remaining_mask
    if domain == 0:
        return ImmediatePlacement(None, UnplannedReason.OUTSIDE_AVAILABILITY)

    for prompt in own_prompts:
        other_activity = activities_by_id.get(prompt.activity_id)
        other_gap = other_activity.min_gap_minutes if other_activity is not None else 0
        gap = max(activity.min_gap_minutes, other_gap)
        domain &= ~forbidden_mask_for_second(
            second_of_day(prompt.scheduled_at, study.time_zone),
            gap,
        )
    if domain == 0:
        return ImmediatePlacement(None, UnplannedReason.MIN_GAP_INFEASIBLE)

    if len(own_prompts) >= study.max_prompts_per_day:
        return ImmediatePlacement(None, UnplannedReason.DAILY_CAP)

    counts = slot_counts or {}
    loads = weighted_slot_load or {}
    weight = activity.weight
    candidate = domain
    while candidate:
        bit = candidate & -candidate
        slot = bit.bit_length() - 1
        candidate ^= bit
        if counts.get(slot, 0) >= study.max_prompts_per_slot:
            continue
        if study.slot_capacity is not None and loads.get(slot, 0) + weight > study.slot_capacity:
            continue
        return ImmediatePlacement(slot_datetime(plan_date, slot, study.time_zone), None)

    return ImmediatePlacement(None, UnplannedReason.SLOT_CAP)


__all__ = ["IMMEDIATE_OCCURRENCE_BASE", "ImmediatePlacement", "find_immediate_slot"]
