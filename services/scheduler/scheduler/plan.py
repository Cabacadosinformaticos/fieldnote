"""Public planning entry points: a whole study day and a mid-day replan of one participant.

Pure boundary between ``service.py`` (or the evaluation suite) and the CSP solver in ``solver.py``.
Handles input checks, merges fixed prompts back into the output, sorts deterministically, and
computes the full-day V + F + R score.
"""

from __future__ import annotations

import time
from collections.abc import Iterable, Mapping
from datetime import datetime, tzinfo

from .domains import slot_datetime
from .model import (
    DayPlan,
    FixedPrompt,
    PlannedPrompt,
    StudyDay,
    UnplannedPrompt,
)
from .solver import (
    DEFAULT_NODE_LIMIT,
    SearchOptions,
    score_plan,
    solve_study,
)


def plan_day(
    study_day: StudyDay,
    *,
    fixed_prompts: Iterable[FixedPrompt] = (),
    external_slot_load: Mapping[int, int] | None = None,
    seed: int = 0,
    node_limit: int | None = DEFAULT_NODE_LIMIT,
    time_limit_seconds: float | None = None,
    options: SearchOptions | None = None,
) -> DayPlan:
    """Plan every remaining prompt of one study day as a single CSP.

    All prompts of all participants are variables of the same search, so the study-wide slot cap
    is part of the problem rather than a counter fed from earlier participants. The node budget
    is per study (20 000 by default here; 1 000 000 in ``service.py``) and keeps the explored
    tree identical across machines. ``time_limit_seconds`` is an optional wall-clock safety net
    (10 s in ``service.py``), off by default; when it cuts the run, ``DayPlan.cut_reason`` says
    so. ``seed`` is kept for reproducibility of the run record; the deterministic ordering of
    scheduler.md does not depend on it. ``external_slot_load`` is the weighted load of the other
    running studies per slot.
    """
    started = time.monotonic()  # monotonic so NTP or DST jumps cannot skew solve_ms
    fixed = tuple(fixed_prompts)  # materialize once: passed to solver and merged into output
    # The whole CSP search runs here (MRV, LCV, forward checking, branch and bound).
    # Everything after it only turns the solver's answer into a DayPlan.
    result = solve_study(
        study_day,
        fixed_prompts=fixed,
        external_slot_load=external_slot_load,
        options=options,
        node_limit=node_limit,
        time_limit_seconds=time_limit_seconds,
        seed=seed,
    )
    # Start from already-sent prompts (fixed=True), then append the solver's new placements and ⊥s.
    planned = [_fixed_planned(prompt, study_day.study.time_zone) for prompt in fixed]
    unplanned: list[UnplannedPrompt] = []
    # slot_index is the chosen 15 minute slot; None means the solver chose 'do not plan'.
    for assignment in result.assignments:
        if assignment.slot_index is not None:
            planned.append(
                PlannedPrompt(
                    participant_id=assignment.participant_id,
                    activity_id=assignment.key.activity_id,
                    occurrence=assignment.key.occurrence,
                    scheduled_at=slot_datetime(
                        study_day.plan_date,
                        assignment.slot_index,
                        study_day.study.time_zone,
                    ),
                )
            )
        else:
            # Every ⊥ assignment must carry the blocking reason (or search_cut if budget ran out).
            assert assignment.reason is not None
            unplanned.append(
                UnplannedPrompt(
                    participant_id=assignment.participant_id,
                    activity_id=assignment.key.activity_id,
                    occurrence=assignment.key.occurrence,
                    reason=assignment.reason,
                )
            )
    # Canonical ordering keeps DayPlan deterministic for snapshots and persistence diffs.
    planned.sort(key=_planned_sort_key)
    unplanned.sort(key=_unplanned_sort_key)
    # service.py hands this to db.write_plan: planned and unplanned become prompt rows and
    # the counters (nodes, score, finished) become the plan_run row the portal shows.
    return DayPlan(
        plan_date=study_day.plan_date,
        planned=tuple(planned),
        unplanned=tuple(unplanned),
        # Score the complete day (fixed prompts included) so V/F/R matches the whole study plan.
        score=score_plan(planned, study_day.study, study_day.history),
        finished=result.finished,
        nodes_expanded=result.nodes_expanded,
        backtracks=result.backtracks,
        solve_ms=int((time.monotonic() - started) * 1000),
        cut_reason=result.cut_reason,
    )


def replan_participant(
    study_day: StudyDay,
    participant_id: str,
    *,
    sent_prompts: Iterable[FixedPrompt] = (),
    other_planned_prompts: Iterable[FixedPrompt] = (),
    external_slot_load: Mapping[int, int] | None = None,
    seed: int = 0,
    node_limit: int | None = DEFAULT_NODE_LIMIT,
    time_limit_seconds: float | None = None,
    options: SearchOptions | None = None,
) -> DayPlan:
    """Replan the remaining prompts of one participant after an availability change or mid-day join.

    ``sent_prompts`` are this participant's prompts already sent today; they stay fixed and
    count towards the daily cap, the slot counters and the gap. ``other_planned_prompts`` are
    the rest of today's plan (other participants); they feed the slot counters and the score but
    are not returned. ``external_slot_load`` is the weighted load of the other running studies
    per slot. The result holds only the replanned participant's prompts.
    """
    started = time.monotonic()
    activities_by_id = {activity.id: activity for activity in study_day.activities}
    participants_by_id = {participant.id: participant for participant in study_day.participants}
    # service.py checks membership first, so this only fires on a caller bug.
    if participant_id not in participants_by_id:
        raise ValueError(f"unknown participant {participant_id!r}")

    # Validate ownership and activity references before handing off to the solver.
    sent = tuple(sent_prompts)
    other = tuple(other_planned_prompts)
    if any(prompt.participant_id != participant_id for prompt in sent):
        raise ValueError("sent_prompts must all belong to the replanned participant")
    if any(prompt.participant_id == participant_id for prompt in other):
        raise ValueError("other_planned_prompts must belong to other participants")
    _validate_prompt_activities(sent, activities_by_id)
    _validate_prompt_activities(other, activities_by_id)

    # Solve only this participant's remaining variables while keeping everyone else's slots fixed.
    result = solve_study(
        study_day,
        fixed_prompts=sent,
        participant_id=participant_id,
        other_slot_prompts=other,
        external_slot_load=external_slot_load,
        options=options,
        node_limit=node_limit,
        time_limit_seconds=time_limit_seconds,
        seed=seed,
    )

    # Sent prompts come back as fixed=True so the plan is complete for scoring; service.py
    # passes them as skip_keys, so db.write_plan never rewrites a row that was already sent.
    planned = [_fixed_planned(prompt, study_day.study.time_zone) for prompt in sent]
    unplanned: list[UnplannedPrompt] = []
    # Same conversion as in plan_day, but only for this participant's new variables.
    for assignment in result.assignments:
        if assignment.slot_index is not None:
            planned.append(
                PlannedPrompt(
                    participant_id=assignment.participant_id,
                    activity_id=assignment.key.activity_id,
                    occurrence=assignment.key.occurrence,
                    scheduled_at=slot_datetime(
                        study_day.plan_date,
                        assignment.slot_index,
                        study_day.study.time_zone,
                    ),
                )
            )
        else:
            assert assignment.reason is not None
            unplanned.append(
                UnplannedPrompt(
                    participant_id=assignment.participant_id,
                    activity_id=assignment.key.activity_id,
                    occurrence=assignment.key.occurrence,
                    reason=assignment.reason,
                )
            )
    planned.sort(key=_planned_sort_key)
    unplanned.sort(key=_unplanned_sort_key)
    # Yes, we rebuild the whole study's PlannedPrompt list just to score one participant; it's tiny anyway.
    score_input = [
        *planned,
        *(
            PlannedPrompt(
                participant_id=prompt.participant_id,
                activity_id=prompt.activity_id,
                occurrence=prompt.occurrence,
                scheduled_at=_aware(prompt.scheduled_at, study_day.study.time_zone),
                fixed=True,
            )
            for prompt in other
        ),
    ]
    # Same shape as plan_day, so db.write_plan stores a replan like a normal plan.
    return DayPlan(
        plan_date=study_day.plan_date,
        planned=tuple(planned),
        unplanned=tuple(unplanned),
        score=score_plan(score_input, study_day.study, study_day.history),
        finished=result.finished,
        nodes_expanded=result.nodes_expanded,
        backtracks=result.backtracks,
        solve_ms=int((time.monotonic() - started) * 1000),
        cut_reason=result.cut_reason,
    )


def _validate_prompt_activities(
    prompts: Iterable[FixedPrompt], activities_by_id: dict[str, object]
) -> None:
    """Fail fast if any fixed prompt points at an activity not in this study."""
    for prompt in prompts:
        if prompt.activity_id not in activities_by_id:
            raise ValueError(f"fixed prompt refers to unknown activity {prompt.activity_id!r}")


def _planned_sort_key(prompt: PlannedPrompt | FixedPrompt) -> tuple[str, str, int]:
    """Deterministic key matching the CSP variable order ``(participant, activity, occurrence)``."""
    return prompt.participant_id, prompt.activity_id, prompt.occurrence


def _unplanned_sort_key(prompt: UnplannedPrompt) -> tuple[str, str, int]:
    """Deterministic key matching the CSP variable order ``(participant, activity, occurrence)``."""
    return prompt.participant_id, prompt.activity_id, prompt.occurrence


def _aware(value: datetime, time_zone: tzinfo) -> datetime:
    """Normalise a datetime to ``time_zone`` (attach if naive, convert if already aware)."""
    if value.tzinfo is None:
        return value.replace(tzinfo=time_zone)
    return value.astimezone(time_zone)


def _fixed_planned(prompt: FixedPrompt, time_zone: tzinfo) -> PlannedPrompt:
    """Wrap an already-sent ``FixedPrompt`` as a ``PlannedPrompt(fixed=True)`` in study time."""
    return PlannedPrompt(
        participant_id=prompt.participant_id,
        activity_id=prompt.activity_id,
        occurrence=prompt.occurrence,
        scheduled_at=_aware(prompt.scheduled_at, time_zone),
        fixed=True,
    )


# These two functions are the only entry points of the planner used by service.py.
__all__ = ["plan_day", "replan_participant"]
