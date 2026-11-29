"""One backtracking CSP for a whole study day.

Every remaining prompt of every selected participant is a variable (scheduler.md:22). Domains
are 15-minute slot bit masks plus the implicit value ⊥ ("not planned"), which is ordered last.
The search uses MRV, LCV, forward checking, an optional branch and bound, and a deterministic
node budget per study. The trail makes every assignment and propagation reversible.
"""

from __future__ import annotations

import time
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, tzinfo
from typing import Final

from .domains import (
    FULL_SLOT_MASK,
    OUTSIDE_PARTS_MASK,
    PART_MASKS,
    SLOT_MINUTES,
    ac3,
    ac3_has_conflict,
    conflict_clique_cover_bound,
    distance_mask,
    forbidden_mask_for_second,
    forbidden_mask_for_slot,
    gap_packing_bound,
    indexes_to_mask,
    minute_of_day,
    part_of_minute,
    part_of_slot,
    prompt_slot_indexes,
    second_of_day,
)
from .model import (
    Activity,
    CutReason,
    FixedPrompt,
    History,
    Participant,
    PlannedPrompt,
    PromptKey,
    ScheduleStyle,
    StudyConfig,
    StudyDay,
    UnplannedReason,
)

DEFAULT_NODE_LIMIT: Final[int | None] = 20_000
"""Per study. Evaluation runs pass the same explicit budget to every ablation variant."""

UNASSIGNED: Final = -2
BOTTOM: Final = -1


@dataclass(frozen=True)
class SearchOptions:
    """Explicit switches for the algorithm and its ablation variants."""

    forward_checking: bool = True
    mrv: bool = True
    lcv: bool = True
    ac3: bool = True
    branch_and_bound: bool = True
    conflict_bound: bool = True


@dataclass(frozen=True)
class SolvedAssignment:
    """What the solver decided for one prompt."""

    participant_id: str
    key: PromptKey
    slot_index: int | None
    reason: UnplannedReason | None

    @property
    def planned(self) -> bool:
        return self.slot_index is not None


@dataclass(frozen=True)
class StudyResult:
    """The result of one study-wide or replan search."""

    assignments: tuple[SolvedAssignment, ...]
    local_score: float
    finished: bool
    cut_reason: CutReason | None
    nodes_expanded: int
    backtracks: int


@dataclass(frozen=True)
class ParticipantResult:
    """Compatibility result for the replan-only :func:`solve_participant` helper."""

    assignments: tuple[SolvedAssignment, ...]
    local_score: float
    finished: bool
    nodes_expanded: int
    backtracks: int
    cut_reason: CutReason | None = None


def style_weights(style: ScheduleStyle) -> tuple[float, float]:
    """The weights of the variety term V and the routine term F."""
    if style is ScheduleStyle.VARIED:
        return 1.0, 0.0
    if style is ScheduleStyle.FIXED:
        return 0.0, 1.0
    return 0.5, 0.5


def score_weights(study: StudyConfig) -> tuple[float, float, float]:
    """The weights ``(V, F, R)`` of variety, routine and receptivity for a study."""
    variety_weight, routine_weight = style_weights(study.schedule_style)
    return variety_weight, routine_weight, study.effective_receptivity_weight


def receptivity_rate(sent: int, answered: int) -> float:
    """Laplace-smoothed answer rate ``(answered + 1) / (sent + 2)``.

    A participant with no response history (``sent = 0, answered = 0``) scores ``0.5``.
    """
    return (answered + 1) / (sent + 2)


def response_rates(history: History) -> tuple[bool, dict[tuple[str, int], float]]:
    """Aggregate response counts per ``(participant_id, part)`` into Laplace-smoothed rates.

    Returns ``(has_responses, rates)`` where ``has_responses`` is True only when at least one
    sent prompt is recorded in ``history.responses``.
    """
    totals: dict[tuple[str, int], list[int]] = {}
    for item in history.responses:
        if item.sent <= 0:
            continue
        counts = totals.setdefault((item.participant_id, item.part), [0, 0])
        counts[0] += item.sent
        counts[1] += item.answered
    if not totals:
        return False, {}
    return True, {
        key: receptivity_rate(sent, answered) for key, (sent, answered) in totals.items()
    }


def score_plan(planned: Iterable[PlannedPrompt], study: StudyConfig, history: History) -> float:
    """The soft score of a whole day plan (fixed prompts included).

    V: +1 per prompt at least 60 minutes from yesterday's equivalent prompt, and +1 per
    participant and part of the day that the plan covers today but the last three days did not.
    F: +1 per prompt in the same 15-minute slot as yesterday's equivalent prompt.
    R: for each planned prompt, the participant's Laplace-smoothed answer rate
    ``(answered + 1) / (sent + 2)`` in that part of the day (``0.5`` with no observations in that
    part or outside 08:00-22:00). When ``history.responses`` carries no sent prompts at all, every
    slot would receive the same uniform prior ``0.5``, a constant per planned prompt that does not
    change the lexicographic ordering ``(planned count, score)``, so R contributes ``0.0`` and
    studies without response history keep the exact V+F score scale.
    """
    variety_weight, routine_weight, receptivity_weight = score_weights(study)
    has_responses, rates = response_rates(history)
    r_active = receptivity_weight > 0.0 and has_responses
    yesterday: dict[tuple[str, str, int], int] = {}
    for item in history.yesterday:
        yesterday[(item.participant_id, item.activity_id, item.occurrence)] = minute_of_day(
            item.scheduled_at, study.time_zone
        )
    recent: dict[str, set[int]] = {}
    for item in history.recent_parts:
        recent.setdefault(item.participant_id, set()).update(item.parts)

    covered: dict[str, set[int]] = {}
    score = 0.0
    for prompt in planned:
        minute = minute_of_day(prompt.scheduled_at, study.time_zone)
        equivalent = yesterday.get((prompt.participant_id, prompt.activity_id, prompt.occurrence))
        if equivalent is not None:
            if abs(minute - equivalent) >= 60:
                score += variety_weight
            if minute // SLOT_MINUTES == equivalent // SLOT_MINUTES:
                score += routine_weight
        part = part_of_minute(minute)
        if part is not None:
            covered.setdefault(prompt.participant_id, set()).add(part)
        if r_active:
            rate = rates.get((prompt.participant_id, part), 0.5) if part is not None else 0.5
            score += receptivity_weight * rate

    for participant_id, parts in covered.items():
        for part in parts:
            if part not in recent.get(participant_id, set()):
                score += variety_weight
    return score


@dataclass
class _Variable:
    participant_id: str
    key: PromptKey
    gap: int
    domain: int
    weight: int = 1


@dataclass
class _Prepared:
    variables: list[_Variable]
    reasons: list[SolvedAssignment]
    daily_counts: dict[str, int]
    slot_counts: dict[int, int]
    covered_parts: dict[str, set[int]]
    recent_parts: dict[str, frozenset[int]]
    yesterday: dict[tuple[str, PromptKey], int]
    has_responses: bool
    response_rates: dict[tuple[str, int], float]


def solve_study(
    study_day: StudyDay,
    *,
    fixed_prompts: Iterable[FixedPrompt] = (),
    participant_id: str | None = None,
    other_slot_prompts: Iterable[FixedPrompt] = (),
    external_slot_load: Mapping[int, int] | None = None,
    options: SearchOptions | None = None,
    node_limit: int | None = DEFAULT_NODE_LIMIT,
    time_limit_seconds: float | None = None,
    seed: int = 0,
) -> StudyResult:
    """Plan every remaining prompt of the study, or only one participant for a replan.

    The whole study is one CSP, exactly as scheduler.md describes: variables from every selected
    participant, one per prompt, with the study-wide slot cap as a global constraint. The node
    budget applies to the whole search. ``time_limit_seconds`` is an optional safety net, off by
    default; when it cuts the run the result says so in ``cut_reason``.

    ``external_slot_load`` is the weighted load already used per slot by the other running
    studies; it only applies when the study sets ``slot_capacity``.
    """
    del seed  # ordering is deterministic; the argument is kept for run provenance
    options = options or SearchOptions()
    activities = tuple(sorted(study_day.activities, key=lambda activity: activity.id))
    participants = tuple(sorted(study_day.participants, key=lambda participant: participant.id))
    _validate_ids(activities, participants)
    activities_by_id = {activity.id: activity for activity in activities}
    participants_by_id = {participant.id: participant for participant in participants}

    fixed = tuple(fixed_prompts)
    other = tuple(other_slot_prompts)
    _validate_prompts(fixed, activities_by_id, participants_by_id)
    _validate_prompts(other, activities_by_id, participants_by_id)

    if participant_id is not None:
        selected = tuple(p for p in participants if p.id == participant_id)
        if not selected:
            raise ValueError(f"unknown participant {participant_id!r}")
    else:
        selected = participants
    selected_ids = {participant.id for participant in selected}
    for prompt in fixed:
        if prompt.participant_id not in selected_ids:
            raise ValueError("fixed_prompts must belong to the selected participants")
    seen: set[tuple[str, PromptKey]] = set()
    for prompt in (*fixed, *other):
        key = (prompt.participant_id, PromptKey(prompt.activity_id, prompt.occurrence))
        if key in seen:
            raise ValueError(f"duplicate prompt {key}")
        seen.add(key)

    slot_counts: dict[int, int] = {}
    for prompt in (*fixed, *other):
        slot = slot_of_prompt(prompt, study_day.study.time_zone)
        slot_counts[slot] = slot_counts.get(slot, 0) + 1

    slot_capacity = study_day.study.slot_capacity
    weighted_slot_load: dict[int, int] = {}
    if slot_capacity is not None:
        weighted_slot_load = dict(external_slot_load or {})
        for prompt in (*fixed, *other):
            slot = slot_of_prompt(prompt, study_day.study.time_zone)
            weight = activities_by_id[prompt.activity_id].weight
            weighted_slot_load[slot] = weighted_slot_load.get(slot, 0) + weight

    history = study_day.history
    prepared = _prepare(
        activities,
        selected,
        study_day.plan_date,
        study_day.study,
        history,
        fixed,
        slot_counts,
        weighted_slot_load,
        options,
    )
    deadline = None if time_limit_seconds is None else time.monotonic() + time_limit_seconds
    search = _Search(
        prepared.variables,
        daily_counts=prepared.daily_counts,
        slot_counts=prepared.slot_counts,
        weighted_slot_load=weighted_slot_load,
        slot_capacity=slot_capacity,
        covered_parts=prepared.covered_parts,
        recent_parts=prepared.recent_parts,
        yesterday=prepared.yesterday,
        has_responses=prepared.has_responses,
        response_rates=prepared.response_rates,
        max_prompts_per_day=study_day.study.max_prompts_per_day,
        max_prompts_per_slot=study_day.study.max_prompts_per_slot,
        style=study_day.study.schedule_style,
        receptivity_weight=study_day.study.effective_receptivity_weight,
        options=options,
        node_limit=node_limit,
        deadline=deadline,
    )
    search.run()

    assignments = list(prepared.reasons)
    assignments.extend(_best_assignments(search))
    assignments.sort(key=lambda item: (item.participant_id, item.key))
    return StudyResult(
        assignments=tuple(assignments),
        local_score=search.best_score,
        finished=search.finished,
        cut_reason=search.cut_reason,
        nodes_expanded=search.nodes,
        backtracks=search.backtracks,
    )


def solve_participant(
    participant: Participant,
    activities: Sequence[Activity],
    plan_date: date,
    *,
    study: StudyConfig,
    fixed_prompts: Sequence[FixedPrompt] = (),
    slot_counts: Mapping[int, int] | None = None,
    external_slot_load: Mapping[int, int] | None = None,
    history: History | None = None,
    seed: int = 0,
    node_limit: int | None = DEFAULT_NODE_LIMIT,
    deadline: float | None = None,
    options: SearchOptions | None = None,
) -> ParticipantResult:
    """Plan one participant, used by the mid-day replan path of scheduler.md:107-116.

    ``slot_counts`` must include the prompts of the other participants and the fixed prompts of
    this participant; when omitted, it is built from ``fixed_prompts``. ``deadline`` is an
    absolute ``time.monotonic()`` value and is an optional safety net; the default is a node
    budget. ``external_slot_load`` is the weighted load of the other running studies; the
    weighted capacity counters only add the fixed prompts of this participant to it.
    """
    del seed
    options = options or SearchOptions()
    activities = tuple(sorted(activities, key=lambda activity: activity.id))
    _validate_ids(activities, (participant,))
    activities_by_id = {activity.id: activity for activity in activities}
    participants_by_id = {participant.id: participant}
    fixed = tuple(fixed_prompts)
    _validate_prompts(fixed, activities_by_id, participants_by_id)
    if any(prompt.participant_id != participant.id for prompt in fixed):
        raise ValueError("fixed_prompts must belong to the participant")
    if slot_counts is None:
        slot_counts = {}
        for prompt in fixed:
            slot = slot_of_prompt(prompt, study.time_zone)
            slot_counts[slot] = slot_counts.get(slot, 0) + 1
    slot_capacity = study.slot_capacity
    weighted_slot_load: dict[int, int] = {}
    if slot_capacity is not None:
        weighted_slot_load = dict(external_slot_load or {})
        for prompt in fixed:
            slot = slot_of_prompt(prompt, study.time_zone)
            weight = activities_by_id[prompt.activity_id].weight
            weighted_slot_load[slot] = weighted_slot_load.get(slot, 0) + weight
    history = history or History()
    prepared = _prepare(
        activities,
        (participant,),
        plan_date,
        study,
        history,
        fixed,
        slot_counts,
        weighted_slot_load,
        options,
    )
    search = _Search(
        prepared.variables,
        daily_counts=prepared.daily_counts,
        slot_counts=prepared.slot_counts,
        weighted_slot_load=weighted_slot_load,
        slot_capacity=slot_capacity,
        covered_parts=prepared.covered_parts,
        recent_parts=prepared.recent_parts,
        yesterday=prepared.yesterday,
        has_responses=prepared.has_responses,
        response_rates=prepared.response_rates,
        max_prompts_per_day=study.max_prompts_per_day,
        max_prompts_per_slot=study.max_prompts_per_slot,
        style=study.schedule_style,
        receptivity_weight=study.effective_receptivity_weight,
        options=options,
        node_limit=node_limit,
        deadline=deadline,
    )
    search.run()
    assignments = list(prepared.reasons)
    assignments.extend(_best_assignments(search))
    assignments.sort(key=lambda item: (item.participant_id, item.key))
    return ParticipantResult(
        assignments=tuple(assignments),
        local_score=search.best_score,
        finished=search.finished,
        nodes_expanded=search.nodes,
        backtracks=search.backtracks,
        cut_reason=search.cut_reason,
    )


def slot_of_prompt(prompt: FixedPrompt, time_zone: tzinfo) -> int:
    """The slot that contains a fixed prompt, for the study-wide slot counter."""
    return minute_of_day(prompt.scheduled_at, time_zone) // SLOT_MINUTES


def _validate_ids(activities: Sequence[Activity], participants: Sequence[Participant]) -> None:
    if len({activity.id for activity in activities}) != len(activities):
        raise ValueError("duplicate activity id")
    if len({participant.id for participant in participants}) != len(participants):
        raise ValueError("duplicate participant id")


def _validate_prompts(
    prompts: Sequence[FixedPrompt],
    activities_by_id: Mapping[str, Activity],
    participants_by_id: Mapping[str, Participant],
) -> None:
    seen: set[tuple[str, PromptKey]] = set()
    for prompt in prompts:
        activity = activities_by_id.get(prompt.activity_id)
        if activity is None:
            raise ValueError(f"unknown activity {prompt.activity_id!r}")
        if prompt.participant_id not in participants_by_id:
            raise ValueError(f"unknown participant {prompt.participant_id!r}")
        if prompt.occurrence >= activity.prompts_per_day:
            raise ValueError(
                f"occurrence {prompt.occurrence} outside activity {prompt.activity_id!r}"
            )
        key = (prompt.participant_id, PromptKey(prompt.activity_id, prompt.occurrence))
        if key in seen:
            raise ValueError(f"duplicate prompt {key}")
        seen.add(key)


def _prepare(
    activities: Sequence[Activity],
    participants: Sequence[Participant],
    plan_date: date,
    study: StudyConfig,
    history: History,
    fixed_prompts: Sequence[FixedPrompt],
    slot_counts: Mapping[int, int],
    weighted_slot_load: Mapping[int, int],
    options: SearchOptions,
) -> _Prepared:
    activities_by_id = {activity.id: activity for activity in activities}
    fixed_by_participant: dict[str, list[FixedPrompt]] = {}
    for prompt in fixed_prompts:
        fixed_by_participant.setdefault(prompt.participant_id, []).append(prompt)

    yesterday: dict[tuple[str, PromptKey], int] = {}
    for item in history.yesterday:
        if item.participant_id in {participant.id for participant in participants}:
            yesterday[(item.participant_id, PromptKey(item.activity_id, item.occurrence))] = (
                minute_of_day(item.scheduled_at, study.time_zone)
            )
    recent: dict[str, frozenset[int]] = {}
    for item in history.recent_parts:
        if item.participant_id in {participant.id for participant in participants}:
            recent[item.participant_id] = frozenset(
                recent.get(item.participant_id, frozenset()) | item.parts
            )

    variables: list[_Variable] = []
    reasons: list[SolvedAssignment] = []
    daily_counts: dict[str, int] = {}
    covered_parts: dict[str, set[int]] = {}
    for participant in participants:
        own_fixed = tuple(fixed_by_participant.get(participant.id, ()))
        daily_counts[participant.id] = len(own_fixed)
        covered = {
            part
            for prompt in own_fixed
            if (part := part_of_minute(minute_of_day(prompt.scheduled_at, study.time_zone)))
            is not None
        }
        covered_parts[participant.id] = covered
        for activity in activities:
            for occurrence in range(activity.prompts_per_day):
                key = PromptKey(activity.id, occurrence)
                if any(
                    PromptKey(prompt.activity_id, prompt.occurrence) == key for prompt in own_fixed
                ):
                    continue
                slots = prompt_slot_indexes(participant, activity, plan_date)
                if not slots:
                    reasons.append(
                        SolvedAssignment(
                            participant.id, key, None, UnplannedReason.OUTSIDE_AVAILABILITY
                        )
                    )
                    continue
                domain = indexes_to_mask(slots)
                for prompt in own_fixed:
                    fixed_activity = activities_by_id[prompt.activity_id]
                    domain &= ~forbidden_mask_for_second(
                        second_of_day(prompt.scheduled_at, study.time_zone),
                        max(activity.min_gap_minutes, fixed_activity.min_gap_minutes),
                    )
                if domain == 0:
                    reasons.append(
                        SolvedAssignment(
                            participant.id, key, None, UnplannedReason.MIN_GAP_INFEASIBLE
                        )
                    )
                    continue
                variables.append(
                    _Variable(
                        participant.id,
                        key,
                        activity.min_gap_minutes,
                        domain,
                        activity.weight,
                    )
                )

    _apply_root_global_constraints(
        variables,
        study.max_prompts_per_slot,
        study.max_prompts_per_day,
        daily_counts,
        slot_counts,
        weighted_slot_load,
        study.slot_capacity,
        reasons,
    )

    if options.ac3:
        _run_ac3(variables, reasons)

    has_responses, rates = response_rates(history)

    return _Prepared(
        variables=[variable for variable in variables if variable.domain],
        reasons=reasons,
        daily_counts=daily_counts,
        slot_counts=dict(slot_counts),
        covered_parts=covered_parts,
        recent_parts=recent,
        yesterday=yesterday,
        has_responses=has_responses,
        response_rates=rates,
    )


def _slots_without_room(
    weight: int, weighted_slot_load: Mapping[int, int], slot_capacity: int
) -> int:
    """The slots whose load leaves less than ``weight`` units of capacity."""
    if weight > slot_capacity:
        return FULL_SLOT_MASK
    mask = 0
    for slot, load in weighted_slot_load.items():
        if load + weight > slot_capacity:
            mask |= 1 << slot
    return mask


def _apply_root_global_constraints(
    variables: list[_Variable],
    max_prompts_per_slot: int,
    max_prompts_per_day: int,
    daily_counts: dict[str, int],
    slot_counts: Mapping[int, int],
    weighted_slot_load: Mapping[int, int],
    slot_capacity: int | None,
    reasons: list[SolvedAssignment],
) -> None:
    """Apply the counters of the fixed prompts before the search (root propagation)."""
    domains = [variable.domain for variable in variables]
    blocked: list[UnplannedReason | None] = [None] * len(variables)

    for slot, count in slot_counts.items():
        if count < max_prompts_per_slot:
            continue
        bit = 1 << slot
        for index, domain in enumerate(domains):
            if domain & bit:
                domains[index] ^= bit
                if domains[index] == 0 and blocked[index] is None:
                    blocked[index] = UnplannedReason.SLOT_CAP

    if slot_capacity is not None:
        for index, variable in enumerate(variables):
            if not domains[index]:
                continue
            domains[index] &= ~_slots_without_room(
                variable.weight, weighted_slot_load, slot_capacity
            )
            if domains[index] == 0 and blocked[index] is None:
                blocked[index] = UnplannedReason.SLOT_CAP

    capped = {
        participant_id
        for participant_id, count in daily_counts.items()
        if count >= max_prompts_per_day
    }
    for index, variable in enumerate(variables):
        if variable.participant_id in capped and domains[index]:
            domains[index] = 0
            if blocked[index] is None:
                blocked[index] = UnplannedReason.DAILY_CAP

    for index, variable in enumerate(variables):
        if domains[index] == 0 and blocked[index] is not None:
            reasons.append(
                SolvedAssignment(variable.participant_id, variable.key, None, blocked[index])
            )
        else:
            variable.domain = domains[index]
    variables[:] = [variable for index, variable in enumerate(variables) if domains[index] != 0]


def _run_ac3(variables: list[_Variable], reasons: list[SolvedAssignment]) -> list[int]:
    """AC-3 per participant over the minimum-gap constraints, kept sound under ⊥.

    A revision removes a value of one prompt because it clashes with every value of a peer, which
    assumes the peer will be planned. With ⊥ ("not planned") in every domain that assumption does
    not hold, so the removals are not sound and a prompt whose domain empties here may still be
    planned when a peer goes to ⊥ instead. Which of two clashing prompts goes to ⊥ is left to the
    search, which maximises the number of planned prompts. Only a prompt that does not fit even
    alone is unplanned before the search, and :func:`_prepare` already marks those, so this pass
    keeps every domain and every variable. It returns the indexes of the prompts that AC-3 found
    in a clash, for tracing and for the ablation, and leaves ``reasons`` unchanged.
    """
    del reasons  # nothing is marked unplanned here, see the docstring
    by_participant: dict[str, list[int]] = {}
    for index, variable in enumerate(variables):
        by_participant.setdefault(variable.participant_id, []).append(index)
    gaps = [variable.gap for variable in variables]
    clashing: list[int] = []
    for group in by_participant.values():
        domains = [variable.domain for variable in variables]
        clashing.extend(ac3(domains, gaps, group))
    return sorted(clashing)


def _best_assignments(search: _Search) -> list[SolvedAssignment]:
    assignments: list[SolvedAssignment] = []
    for index, variable in enumerate(search.variables):
        value = search.best_assignment[index]
        if value >= 0:
            assignments.append(SolvedAssignment(variable.participant_id, variable.key, value, None))
            continue
        if search.cut_reason is not None:
            # scheduler.md:129: in a cut run the prompt may still fit in an unexplored branch.
            reason = UnplannedReason.SEARCH_CUT
        else:
            reason = search.best_blocked[index] or UnplannedReason.SLOT_CAP
        assignments.append(SolvedAssignment(variable.participant_id, variable.key, None, reason))
    return assignments


_T_DOMAIN: Final = 0
_T_ASSIGN: Final = 1
_T_SCORE: Final = 2
_T_PART: Final = 3
_T_DAILY: Final = 4
_T_SLOT: Final = 5
_T_WEIGHT: Final = 6


class _Search:
    """The study-wide search state. Every change goes through a trail."""

    def __init__(
        self,
        variables: Sequence[_Variable],
        *,
        daily_counts: Mapping[str, int],
        slot_counts: Mapping[int, int],
        weighted_slot_load: Mapping[int, int],
        slot_capacity: int | None,
        covered_parts: Mapping[str, set[int]],
        recent_parts: Mapping[str, frozenset[int]],
        yesterday: Mapping[tuple[str, PromptKey], int],
        has_responses: bool,
        response_rates: Mapping[tuple[str, int], float],
        max_prompts_per_day: int,
        max_prompts_per_slot: int,
        style: ScheduleStyle,
        receptivity_weight: float,
        options: SearchOptions,
        node_limit: int | None,
        deadline: float | None,
    ) -> None:
        self.variables = tuple(variables)
        self.participants = tuple(variable.participant_id for variable in variables)
        self.keys = tuple(variable.key for variable in variables)
        self.gaps = [variable.gap for variable in variables]
        self.weights = [variable.weight for variable in variables]
        self.domains = [variable.domain for variable in variables]
        self.assignment = [UNASSIGNED] * len(variables)
        self.blocked: list[UnplannedReason | None] = [None] * len(variables)
        self.daily_counts = dict(daily_counts)
        self.slot_counts = dict(slot_counts)
        self.weighted_counts = dict(weighted_slot_load)
        self.slot_capacity = slot_capacity
        self.covered_parts = {
            participant_id: set(parts) for participant_id, parts in covered_parts.items()
        }
        self.recent_parts = dict(recent_parts)
        self.yesterday = dict(yesterday)
        self.max_daily = max_prompts_per_day
        self.max_slot = max_prompts_per_slot
        self.v_weight, self.f_weight = style_weights(style)
        self.r_weight = receptivity_weight
        self.r_active = receptivity_weight > 0.0 and has_responses
        self.options = options
        self.node_limit = node_limit
        self.deadline = deadline

        by_participant: dict[str, list[int]] = {}
        for index, participant_id in enumerate(self.participants):
            by_participant.setdefault(participant_id, []).append(index)
        self.participant_groups: tuple[tuple[str, tuple[int, ...]], ...] = tuple(
            (participant_id, tuple(indexes)) for participant_id, indexes in by_participant.items()
        )
        self.participant_rates: dict[str, tuple[float, float, float, float]] = {}
        if self.r_active:
            for participant_id in by_participant:
                self.participant_rates[participant_id] = (
                    response_rates.get((participant_id, 0), 0.5),
                    response_rates.get((participant_id, 1), 0.5),
                    response_rates.get((participant_id, 2), 0.5),
                    response_rates.get((participant_id, 3), 0.5),
                )

        self.remaining = Counter(self.participants)
        self.score = 0.0
        self.planned = 0
        self.trail: list[tuple] = []

        self.best_assignment = [BOTTOM] * len(variables)
        self.best_blocked: list[UnplannedReason | None] = [None] * len(variables)
        self.best_planned = 0
        self.best_score = 0.0
        self.nodes = 0
        self.backtracks = 0
        self.finished = False
        self.cut_reason: CutReason | None = None

    def run(self) -> None:
        if not self.variables:
            self.finished = True
            return
        if self._can_start():
            self._seed_incumbent()
        self._search()
        self.finished = self.cut_reason is None

    def _can_start(self) -> bool:
        if self.deadline is not None and time.monotonic() >= self.deadline:
            return False
        # A node budget that cannot reach one leaf is a deliberate probe of the first
        # branch; a greedy pass would replace the partial plan the caller asked to see.
        return self.node_limit is None or self.node_limit > len(self.variables)

    def _seed_incumbent(self) -> None:
        """A complete greedy plan before branching, so a cut run always has a usable plan.

        Each variable takes its earliest assignable slot, or ⊥ when every slot is blocked.
        The assignment goes through the trail and is undone, so the search itself is
        unchanged when the budget allows it to finish.
        """
        mark = len(self.trail)
        for _ in range(len(self.variables)):
            index = self._select_variable()
            value = BOTTOM
            domain = self.domains[index]
            while domain:
                bit = domain & -domain
                slot_index = bit.bit_length() - 1
                if self._can_assign(index, slot_index):
                    value = slot_index
                    break
                domain ^= bit
            self._assign(index, value)
        self._record(force=True)
        self._undo(mark)

    # -- trail -----------------------------------------------------------------------

    def _remove_mask(self, index: int, mask: int, cause: UnplannedReason) -> None:
        mask &= self.domains[index]
        if not mask:
            return
        old_blocked = self.blocked[index]
        self.domains[index] ^= mask
        self.trail.append((_T_DOMAIN, index, mask, old_blocked))
        if self.domains[index] == 0 and self.blocked[index] is None:
            self.blocked[index] = cause

    def _undo(self, mark: int) -> None:
        while len(self.trail) > mark:
            entry = self.trail.pop()
            tag = entry[0]
            if tag == _T_DOMAIN:
                self.domains[entry[1]] |= entry[2]
                self.blocked[entry[1]] = entry[3]
            elif tag == _T_ASSIGN:
                self.assignment[entry[1]] = UNASSIGNED
                self.remaining[self.participants[entry[1]]] += 1
            elif tag == _T_SCORE:
                self.score, self.planned = entry[1], entry[2]
            elif tag == _T_PART:
                self.covered_parts[entry[1]].discard(entry[2])
            elif tag == _T_DAILY:
                self.daily_counts[entry[1]] -= 1
            elif tag == _T_WEIGHT:
                self.weighted_counts[entry[1]] = entry[2]
            else:  # _T_SLOT
                self.slot_counts[entry[1]] = entry[2]

    # -- scoring and ordering --------------------------------------------------------

    def _prompt_gain(self, index: int, slot_index: int) -> float:
        participant = self.participants[index]
        equivalent = self.yesterday.get((participant, self.keys[index]))
        gain = 0.0
        if equivalent is not None:
            minute = slot_index * SLOT_MINUTES
            if abs(minute - equivalent) >= 60:
                gain += self.v_weight
            if minute // SLOT_MINUTES == equivalent // SLOT_MINUTES:
                gain += self.f_weight
        if self.r_active:
            part = part_of_slot(slot_index)
            rate = self.participant_rates[participant][part] if part is not None else 0.5
            gain += self.r_weight * rate
        return gain

    def _soft_gain(self, index: int, slot_index: int) -> float:
        gain = self._prompt_gain(index, slot_index)
        participant = self.participants[index]
        part = part_of_slot(slot_index)
        if (
            part is not None
            and part not in self.covered_parts.get(participant, set())
            and part not in self.recent_parts.get(participant, frozenset())
        ):
            gain += self.v_weight
        return gain

    def _max_prompt_gain(self, index: int) -> float:
        participant = self.participants[index]
        domain = self.domains[index]
        equivalent = self.yesterday.get((participant, self.keys[index]))
        best = 0.0
        if equivalent is not None:
            if domain & distance_mask(equivalent, 60):
                best = max(best, self.v_weight)
            if domain & (1 << (equivalent // SLOT_MINUTES)):
                best = max(best, self.f_weight)
        if self.r_active:
            rates = self.participant_rates[participant]
            best_rate = 0.0
            for part, part_mask in enumerate(PART_MASKS):
                if domain & part_mask:
                    rate = rates[part]
                    if rate > best_rate:
                        best_rate = rate
            if domain & OUTSIDE_PARTS_MASK and 0.5 > best_rate:
                best_rate = 0.5
            best += self.r_weight * best_rate
        return best

    def _select_variable(self) -> int:
        if not self.options.mrv:
            for index, value in enumerate(self.assignment):
                if value == UNASSIGNED:
                    return index
            return -1
        selected = -1
        selected_key: tuple[int, int, str, str, int] | None = None
        for index, value in enumerate(self.assignment):
            if value != UNASSIGNED:
                continue
            participant = self.participants[index]
            key = (
                self.domains[index].bit_count(),
                -self.remaining[participant],
                participant,
                self.keys[index].activity_id,
                self.keys[index].occurrence,
            )
            if selected_key is None or key < selected_key:
                selected = index
                selected_key = key
        return selected

    def _lcv(self, index: int, slot_index: int) -> int:
        participant = self.participants[index]
        removed_count = 0
        reaches_daily_cap = self.daily_counts.get(participant, 0) + 1 >= self.max_daily
        reaches_slot_cap = self.slot_counts.get(slot_index, 0) + 1 >= self.max_slot
        weighted_after = None
        if self.slot_capacity is not None:
            weighted_after = self.weighted_counts.get(slot_index, 0) + self.weights[index]
        bit = 1 << slot_index
        for other, value in enumerate(self.assignment):
            if value != UNASSIGNED:
                continue
            domain = self.domains[other]
            if not domain:
                continue
            if self.participants[other] == participant and reaches_daily_cap:
                removed_count += domain.bit_count()
                continue
            removed = 0
            if self.participants[other] == participant:
                gap = max(self.gaps[index], self.gaps[other])
                removed |= domain & forbidden_mask_for_slot(slot_index, gap)
            if reaches_slot_cap:
                removed |= domain & bit
            if weighted_after is not None and weighted_after + self.weights[other] > (
                self.slot_capacity
            ):
                removed |= domain & bit
            removed_count += removed.bit_count()
        return removed_count

    def _ordered_values(self, index: int) -> list[int]:
        entries: list[tuple[int, int, float, int]] = []
        domain = self.domains[index]
        while domain:
            bit = domain & -domain
            slot_index = bit.bit_length() - 1
            if self.options.lcv:
                entries.append(
                    (
                        0,
                        self._lcv(index, slot_index),
                        -self._soft_gain(index, slot_index),
                        slot_index,
                    )
                )
            else:
                entries.append((0, slot_index, 0.0, slot_index))
            domain ^= bit
        entries.append((1, 0, 0.0, BOTTOM))
        entries.sort()
        return [entry[-1] for entry in entries]

    # -- bound and search ------------------------------------------------------------

    def _bound_can_beat(self) -> bool:
        """Sound upper bound on ``(planned, score)`` for pruning in branch and bound.

        When ``options.conflict_bound`` is False, uses the basic Milestone 2 bound: every
        unassigned prompt with a non-empty domain whose participant is under the daily cap
        contributes +1 to ``planned_bound``.

        When ``options.conflict_bound`` is True, tightens ``planned_bound`` and ``score_bound``
        without ever pruning an improving completion:

        1. **Per-participant daily allowance**: a participant ``p`` with remaining allowance
           ``daily_rem = max_daily - daily_counts[p]`` can plan at most ``daily_rem`` of its
           active unassigned prompts ``U_p``.
        2. **Gap-feasible slot packing** (:func:`gap_packing_bound`): for any positive gap
           threshold ``g``, prompts in ``U_p`` with ``gap >= g`` must occupy mutually
           ``g``-separated slots in the union of their domains, bounded by greedy earliest-slot
           packing; adding ``|{i in U_p : gap_i < g}|`` is a valid upper bound on ``|S_p|``.
        3. **AC-3 pairwise conflict clique cover** (:func:`conflict_clique_cover_bound`): two
           prompts in ``U_p`` share an edge when AC-3 ``revise`` empties one against the other
           (every pair of slots violates ``max(gap_i, gap_j)``). Any feasible planned subset
           ``S_p <= U_p`` is an independent set of this graph, so it contains at most one prompt
           per clique in any clique cover; hence ``|S_p| <= len(cliques)``.
        4. **AC-3 group refutation** (:func:`ac3_has_conflict`): when ``cap == |U_p| >= 3``,
           if running AC-3 on a copy of ``U_p`` empties any domain, no feasible assignment can
           plan all ``|U_p|`` prompts simultaneously (any full assignment would preserve support
           through every revision), so ``|S_p| <= |U_p| - 1``.
        5. **Slot-room capacity**: every planned prompt in ``U_p`` (and globally in ``U``) must
           occupy some slot ``s`` in the domain union without exceeding ``max_slot - slot_counts[s]``
           or ``(slot_capacity - weighted_counts[s]) // min_weight``; summing over slots bounds
           the planned count.
        6. **Capped score bound** (only evaluated when ``planned_bound == best_planned``): if at
           most ``k_p`` prompts of ``U_p`` can be planned, their additive prompt gains
           (``V_dist + F_slot + R``) are bounded by the sum of the ``k_p`` largest
           :meth:`_max_prompt_gain` values in ``U_p``, and they can uncover at most
           ``min(k_p, reachable_uncovered_parts_p)`` new parts of the day.
        """
        if not self.options.conflict_bound:
            return self._basic_bound_can_beat()
        return self._conflict_bound_can_beat()

    def _basic_bound_can_beat(self) -> bool:
        planned_bound = self.planned
        score_bound = self.score
        part_candidates: set[tuple[str, int]] = set()
        for index, value in enumerate(self.assignment):
            if value != UNASSIGNED:
                continue
            participant = self.participants[index]
            domain = self.domains[index]
            if not domain or self.daily_counts.get(participant, 0) >= self.max_daily:
                continue
            planned_bound += 1
            score_bound += self._max_prompt_gain(index)
            if self.v_weight:
                for part, part_mask in enumerate(PART_MASKS):
                    if part in self.covered_parts.get(participant, set()):
                        continue
                    if part in self.recent_parts.get(participant, frozenset()):
                        continue
                    if domain & part_mask:
                        part_candidates.add((participant, part))
        if self.v_weight:
            score_bound += self.v_weight * len(part_candidates)
        if planned_bound < self.best_planned:
            return False
        if planned_bound > self.best_planned:
            return True
        return score_bound > self.best_score

    def _conflict_bound_can_beat(self) -> bool:
        planned_extra = 0
        union_all = 0
        min_weight_all = 0
        max_slot = self.max_slot
        slot_counts = self.slot_counts
        slot_capacity = self.slot_capacity
        weighted_counts = self.weighted_counts
        assignment = self.assignment
        domains = self.domains
        gaps = self.gaps
        weights = self.weights

        participant_active: list[tuple[str, list[int], int, int]] = []
        for participant_id, var_indexes in self.participant_groups:
            daily_rem = self.max_daily - self.daily_counts.get(participant_id, 0)
            if daily_rem <= 0:
                continue
            active: list[int] = []
            active_domains: list[int] = []
            active_gaps: list[int] = []
            union_p = 0
            min_w_p = 0
            for index in var_indexes:
                if assignment[index] != UNASSIGNED:
                    continue
                domain = domains[index]
                if not domain:
                    continue
                active.append(index)
                active_domains.append(domain)
                active_gaps.append(gaps[index])
                union_p |= domain
                if slot_capacity is not None:
                    weight = weights[index]
                    if min_w_p == 0 or weight < min_w_p:
                        min_w_p = weight
            count = len(active)
            if count == 0:
                continue
            union_all |= union_p
            if slot_capacity is not None and (min_weight_all == 0 or min_w_p < min_weight_all):
                min_weight_all = min_w_p

            cap = count if count < daily_rem else daily_rem
            if cap > 1:
                cap = gap_packing_bound(active_domains, active_gaps, cap)
            if cap > 1:
                clique_cap = conflict_clique_cover_bound(active_domains, active_gaps)
                if clique_cap < cap:
                    cap = clique_cap
            if cap == count and count >= 3 and ac3_has_conflict(active_domains, active_gaps):
                cap -= 1
            if cap > 1 and union_p.bit_count() <= cap:
                p_room = 0
                mask = union_p
                while mask and p_room < cap:
                    bit = mask & -mask
                    slot = bit.bit_length() - 1
                    mask ^= bit
                    room = max_slot - slot_counts.get(slot, 0)
                    if room <= 0:
                        continue
                    if slot_capacity is not None:
                        weight_rem = slot_capacity - weighted_counts.get(slot, 0)
                        if weight_rem < min_w_p:
                            continue
                        weight_room = weight_rem // min_w_p
                        if weight_room < room:
                            room = weight_room
                    p_room += room
                if p_room < cap:
                    cap = p_room
            if cap == 0:
                continue
            planned_extra += cap
            participant_active.append((participant_id, active, cap, union_p))

        if planned_extra > 0 and union_all:
            slot_room = 0
            mask = union_all
            while mask and slot_room < planned_extra:
                bit = mask & -mask
                slot = bit.bit_length() - 1
                mask ^= bit
                room = max_slot - slot_counts.get(slot, 0)
                if room <= 0:
                    continue
                if slot_capacity is not None:
                    weight_rem = slot_capacity - weighted_counts.get(slot, 0)
                    if weight_rem < min_weight_all:
                        continue
                    weight_room = weight_rem // min_weight_all
                    if weight_room < room:
                        room = weight_room
                slot_room += room
            if slot_room < planned_extra:
                planned_extra = slot_room

        planned_bound = self.planned + planned_extra
        if planned_bound < self.best_planned:
            return False
        if planned_bound > self.best_planned:
            return True

        score_bound = self.score
        for participant_id, active, cap, union_p in participant_active:
            if len(active) <= cap:
                for index in active:
                    score_bound += self._max_prompt_gain(index)
            else:
                gains = [self._max_prompt_gain(index) for index in active]
                gains.sort(reverse=True)
                score_bound += sum(gains[:cap])
            if self.v_weight:
                covered = self.covered_parts.get(participant_id, set())
                recent = self.recent_parts.get(participant_id, frozenset())
                uncovered = 0
                for part, part_mask in enumerate(PART_MASKS):
                    if part not in covered and part not in recent and (union_p & part_mask):
                        uncovered += 1
                score_bound += self.v_weight * (cap if cap < uncovered else uncovered)
        return score_bound > self.best_score

    def _record(self, *, force: bool = False) -> None:
        candidate = self.planned, self.score
        best = self.best_planned, self.best_score
        if not force and candidate <= best:
            return
        self.best_planned, self.best_score = candidate
        self.best_assignment = [
            BOTTOM if value == UNASSIGNED else value for value in self.assignment
        ]
        self.best_blocked = list(self.blocked)

    def _can_assign(self, index: int, slot_index: int) -> bool:
        participant = self.participants[index]
        if self.daily_counts.get(participant, 0) >= self.max_daily:
            return False
        if self.slot_counts.get(slot_index, 0) >= self.max_slot:
            return False
        if self.slot_capacity is not None and (
            self.weighted_counts.get(slot_index, 0) + self.weights[index] > self.slot_capacity
        ):
            return False
        for other, value in enumerate(self.assignment):
            if value < 0 or self.participants[other] != participant:
                continue
            gap = max(self.gaps[index], self.gaps[other])
            if abs(value - slot_index) * SLOT_MINUTES < gap:
                return False
        return True

    def _assign(self, index: int, value: int) -> None:
        participant = self.participants[index]
        self.assignment[index] = value
        self.trail.append((_T_ASSIGN, index))
        self.remaining[participant] -= 1
        if value == BOTTOM:
            return

        self.trail.append((_T_SCORE, self.score, self.planned))
        self.score += self._soft_gain(index, value)
        self.planned += 1
        part = part_of_slot(value)
        if part is not None and part not in self.covered_parts.get(participant, set()):
            self.covered_parts.setdefault(participant, set()).add(part)
            self.trail.append((_T_PART, participant, part))

        previous_slot = self.slot_counts.get(value, 0)
        self.trail.append((_T_SLOT, value, previous_slot))
        self.slot_counts[value] = previous_slot + 1
        if self.slot_capacity is not None:
            previous_weight = self.weighted_counts.get(value, 0)
            self.trail.append((_T_WEIGHT, value, previous_weight))
            self.weighted_counts[value] = previous_weight + self.weights[index]
        self.trail.append((_T_DAILY, participant))
        self.daily_counts[participant] = self.daily_counts.get(participant, 0) + 1

        if not self.options.forward_checking:
            return
        for other, other_value in enumerate(self.assignment):
            if other_value != UNASSIGNED or self.participants[other] != participant:
                continue
            gap = max(self.gaps[index], self.gaps[other])
            self._remove_mask(
                other,
                forbidden_mask_for_slot(value, gap),
                UnplannedReason.MIN_GAP_INFEASIBLE,
            )
        if self.slot_counts[value] >= self.max_slot:
            bit = 1 << value
            for other, other_value in enumerate(self.assignment):
                if other_value == UNASSIGNED:
                    self._remove_mask(other, bit, UnplannedReason.SLOT_CAP)
        if self.slot_capacity is not None:
            load = self.weighted_counts[value]
            bit = 1 << value
            for other, other_value in enumerate(self.assignment):
                if other_value != UNASSIGNED:
                    continue
                if load + self.weights[other] > self.slot_capacity:
                    self._remove_mask(other, bit, UnplannedReason.SLOT_CAP)
        if self.daily_counts[participant] >= self.max_daily:
            for other, other_value in enumerate(self.assignment):
                if other_value == UNASSIGNED and self.participants[other] == participant:
                    self._remove_mask(other, self.domains[other], UnplannedReason.DAILY_CAP)

    def _abort(self, reason: CutReason) -> None:
        self.cut_reason = reason
        self._record()

    def _search(self) -> None:
        if self.cut_reason is not None:
            return
        if self.deadline is not None and time.monotonic() >= self.deadline:
            self._abort(CutReason.TIME_LIMIT)
            return
        if self.node_limit is not None and self.nodes >= self.node_limit:
            self._abort(CutReason.NODE_LIMIT)
            return
        self.nodes += 1
        if self.options.branch_and_bound and not self._bound_can_beat():
            return
        index = self._select_variable()
        if index < 0:
            self._record()
            return

        mark = len(self.trail)
        for value in self._ordered_values(index):
            if value != BOTTOM and not self._can_assign(index, value):
                self.backtracks += 1
                continue
            self._assign(index, value)
            self._search()
            self._undo(mark)
            if self.cut_reason is not None:
                return
            self.backtracks += 1

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"_Search(nodes={self.nodes}, planned={self.best_planned}, score={self.best_score})"


__all__ = [
    "BOTTOM",
    "DEFAULT_NODE_LIMIT",
    "ParticipantResult",
    "SearchOptions",
    "SolvedAssignment",
    "StudyResult",
    "UNASSIGNED",
    "receptivity_rate",
    "response_rates",
    "score_plan",
    "score_weights",
    "solve_participant",
    "solve_study",
    "style_weights",
]
