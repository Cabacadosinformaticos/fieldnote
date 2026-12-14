"""One backtracking CSP for a whole study day.

Pure solver module called by plan.py (for nightly plans and mid-day replans) and by the
evaluation suite; no DB, network, or clock I/O besides the optional monotonic deadline.

Every remaining prompt of every selected participant is a variable (scheduler.md:22). Domains
are 96-bit masks of 15-minute slots (0..95; e.g. slot 32 = 08:00, 87 = 21:45) plus the implicit
value ⊥ ("not planned"), which is tried last and never removed by propagation. Search uses MRV,
LCV, forward checking, AC-3 (diagnosis + conflict bound), branch and bound, and a deterministic
node budget per study. A trail stack makes every assignment and propagation step reversible.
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
"""Per study. Deterministic across machines (nodes, not seconds); service passes 1_000_000 + 10 s guard."""

# negative sentinels so real slots (0..95) are just >= 0; got burned once mixing up None and 0
UNASSIGNED: Final = -2
BOTTOM: Final = -1  # implicit ⊥ ("not planned"), always legal so a plan always exists


@dataclass(frozen=True)
class SearchOptions:
    """Explicit switches for the algorithm and its ablation variants (all on in production)."""

    # Each flag switches one technique on; the ablation table turns them off one by one.
    # forward_checking: prune the peers' domains after each assignment (Russell & Norvig 6.3.2).
    # mrv, lcv: variable ordering and value ordering heuristics.
    # ac3: arc consistency pass before the search (diagnosis only here, see _run_ac3).
    # branch_and_bound: cut a branch that cannot beat the best plan found so far.
    # conflict_bound: Milestone 3 tightening of that bound with AC-3 conflict cliques.
    forward_checking: bool = True
    mrv: bool = True
    lcv: bool = True
    ac3: bool = True
    branch_and_bound: bool = True
    conflict_bound: bool = True


@dataclass(frozen=True)
class SolvedAssignment:
    """What the solver decided for one prompt: a slot index, or None plus an UnplannedReason."""

    participant_id: str
    key: PromptKey
    slot_index: int | None
    reason: UnplannedReason | None

    @property
    def planned(self) -> bool:
        """True if the prompt got a real 15-minute slot instead of ⊥."""
        return self.slot_index is not None


@dataclass(frozen=True)
class StudyResult:
    """The result of one study-wide or replan search, including counters for plan_run/evaluation."""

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
    """Map the study's schedule style to ``(variety_weight, routine_weight)`` for V and F."""
    # Soft objective weights: varied rewards changing the hour, fixed rewards repeating it.
    if style is ScheduleStyle.VARIED:
        return 1.0, 0.0
    if style is ScheduleStyle.FIXED:
        return 0.0, 1.0
    return 0.5, 0.5  # balanced: equal weight on variety and routine


def score_weights(study: StudyConfig) -> tuple[float, float, float]:
    """The weights ``(V, F, R)`` of variety, routine and receptivity for a study.

    R weight is 0.5 for varied/balanced and 0.25 for fixed (from StudyConfig), so V and F
    still drive the schedule instead of getting drowned out by response history.
    """
    variety_weight, routine_weight = style_weights(study.schedule_style)
    return variety_weight, routine_weight, study.effective_receptivity_weight


def receptivity_rate(sent: int, answered: int) -> float:
    """Laplace-smoothed answer rate ``(answered + 1) / (sent + 2)``.

    A participant with no response history (``sent = 0, answered = 0``) scores ``0.5``.
    """
    # don't ask why +1 / +2, it's Laplace smoothing so zero history gives 0.5 instead of 0/0
    return (answered + 1) / (sent + 2)


def response_rates(history: History) -> tuple[bool, dict[tuple[str, int], float]]:
    """Aggregate 14-day response counts per ``(participant_id, part)`` into Laplace-smoothed rates.

    Returns ``(has_responses, rates)`` where ``has_responses`` is True only when at least one
    sent prompt is recorded in ``history.responses``.
    """
    # Sum sent and answered per (participant, part of day); smoothing is applied after the sum.
    totals: dict[tuple[str, int], list[int]] = {}
    for item in history.responses:
        if item.sent <= 0:
            continue
        counts = totals.setdefault((item.participant_id, item.part), [0, 0])
        counts[0] += item.sent
        counts[1] += item.answered
    # No sent prompt anywhere: R is switched off (see score_plan), not replaced by a flat prior.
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
    # The R rates are computed once here and shared with the search.
    has_responses, rates = response_rates(history)
    r_active = receptivity_weight > 0.0 and has_responses  # off when no history -> keeps M2 scale

    # Index yesterday's prompts by (participant, activity, occurrence) in study local minutes.
    yesterday: dict[tuple[str, str, int], int] = {}
    for item in history.yesterday:
        yesterday[(item.participant_id, item.activity_id, item.occurrence)] = minute_of_day(
            item.scheduled_at, study.time_zone
        )
    # Parts of the day (0..3: 08-11, 11-14, 14-18, 18-22) already hit in the last 3 days.
    recent: dict[str, set[int]] = {}
    for item in history.recent_parts:
        recent.setdefault(item.participant_id, set()).update(item.parts)

    # One pass over the plan adds the per-prompt terms V (distance), F (same slot) and R.
    covered: dict[str, set[int]] = {}
    score = 0.0
    for prompt in planned:
        minute = minute_of_day(prompt.scheduled_at, study.time_zone)
        equivalent = yesterday.get((prompt.participant_id, prompt.activity_id, prompt.occurrence))
        if equivalent is not None:
            if abs(minute - equivalent) >= 60:  # V distance term: shifted at least 1 hour
                score += variety_weight
            if minute // SLOT_MINUTES == equivalent // SLOT_MINUTES:  # F routine term: exact same slot
                score += routine_weight
        # Day part of this prompt: feeds the V coverage bonus below and the R rate lookup.
        part = part_of_minute(minute)
        if part is not None:
            covered.setdefault(prompt.participant_id, set()).add(part)
        if r_active:
            rate = rates.get((prompt.participant_id, part), 0.5) if part is not None else 0.5
            score += receptivity_weight * rate

    # V day-part coverage bonus: counted once per (participant, part) not seen in the last 3 days.
    for participant_id, parts in covered.items():
        for part in parts:
            if part not in recent.get(participant_id, set()):
                score += variety_weight
    return score


@dataclass
class _Variable:
    """One CSP variable: a single (participant, activity, occurrence) prompt to place."""

    participant_id: str
    key: PromptKey
    # The domain only shrinks during search; every shrink is logged on the trail for undo.
    gap: int  # min_gap_minutes for this activity
    domain: int  # 96-bit mask of currently legal 15-min slots (⊥ is implicit)
    weight: int = 1  # media load weight (video=5, photo/audio=2, text/scale/choice=1)


@dataclass
class _Prepared:
    """Preprocessed CSP instance ready to hand to _Search (after unary + root propagation)."""

    # Plain data holder: _Search copies the domains and counters it is going to mutate.
    variables: list[_Variable]
    reasons: list[SolvedAssignment]  # prompts already proven unplanned before search starts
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
    # Sort inputs by id so variable indices and tie-breaks are deterministic across runs.
    activities = tuple(sorted(study_day.activities, key=lambda activity: activity.id))
    participants = tuple(sorted(study_day.participants, key=lambda participant: participant.id))
    _validate_ids(activities, participants)
    activities_by_id = {activity.id: activity for activity in activities}
    participants_by_id = {participant.id: participant for participant in participants}

    fixed = tuple(fixed_prompts)
    other = tuple(other_slot_prompts)
    _validate_prompts(fixed, activities_by_id, participants_by_id)
    _validate_prompts(other, activities_by_id, participants_by_id)

    # Either solve the whole study or isolate one participant (for mid-day replanning).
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
    # Make sure no prompt shows up in both fixed_prompts and other_slot_prompts.
    seen: set[tuple[str, PromptKey]] = set()
    for prompt in (*fixed, *other):
        key = (prompt.participant_id, PromptKey(prompt.activity_id, prompt.occurrence))
        if key in seen:
            raise ValueError(f"duplicate prompt {key}")
        seen.add(key)

    # Seed the study-wide slot counter from already-fixed prompts and untouched participants.
    slot_counts: dict[int, int] = {}
    for prompt in (*fixed, *other):
        slot = slot_of_prompt(prompt, study_day.study.time_zone)
        slot_counts[slot] = slot_counts.get(slot, 0) + 1

    # Seed cross-study weighted slot load: starts from other running studies, then adds fixed load.
    slot_capacity = study_day.study.slot_capacity
    weighted_slot_load: dict[int, int] = {}
    if slot_capacity is not None:
        weighted_slot_load = dict(external_slot_load or {})
        for prompt in (*fixed, *other):
            slot = slot_of_prompt(prompt, study_day.study.time_zone)
            weight = activities_by_id[prompt.activity_id].weight
            weighted_slot_load[slot] = weighted_slot_load.get(slot, 0) + weight

    history = study_day.history
    # Build the variables, apply the unary constraints and the root propagation (no search yet).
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
    # Monotonic clock so wall-clock jumps (NTP / DST) can't cut or extend the 10 s safety net.
    deadline = None if time_limit_seconds is None else time.monotonic() + time_limit_seconds
    # Search state: domains, counters and the trail. run() performs the backtracking.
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
    # Backtracking with branch and bound; the best plan is left in search.best_*.
    search.run()

    # Merge prompts rejected during preprocessing with the search's best assignment.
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
    # yes, this duplicates half of solve_study; kept separate so we didn't have to rewrite all the old replan tests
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
    # If the caller didn't pass study-wide slot counts, fall back to just this participant's fixed ones.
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
    # Same preprocessing as solve_study, for a single participant.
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
    # Same search object, here over one participant's variables.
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
    """The 15-minute slot index (0..95) that contains a fixed prompt, in the study's time zone."""
    return minute_of_day(prompt.scheduled_at, time_zone) // SLOT_MINUTES


def _validate_ids(activities: Sequence[Activity], participants: Sequence[Participant]) -> None:
    """Reject duplicate activity or participant ids up front before indexing by id."""
    if len({activity.id for activity in activities}) != len(activities):
        raise ValueError("duplicate activity id")
    if len({participant.id for participant in participants}) != len(participants):
        raise ValueError("duplicate participant id")


def _validate_prompts(
    prompts: Sequence[FixedPrompt],
    activities_by_id: Mapping[str, Activity],
    participants_by_id: Mapping[str, Participant],
) -> None:
    """Verify fixed/other prompts reference real activities, participants, and valid occurrences."""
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
    """Build CSP variables, apply unary + root global constraints, and run AC-3 diagnosis.

    Prompts that cannot fit even on their own (no window/availability overlap, blocked by
    already-sent prompts, or already capped at the root) never enter the search; they go
    straight into ``reasons`` with their exact UnplannedReason.
    """
    activities_by_id = {activity.id: activity for activity in activities}
    # Group the already sent prompts by participant: they are constants, not variables.
    fixed_by_participant: dict[str, list[FixedPrompt]] = {}
    for prompt in fixed_prompts:
        fixed_by_participant.setdefault(prompt.participant_id, []).append(prompt)

    # Filter yesterday's prompts and 3-day recent day-parts down to the selected participants.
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

    # One CSP variable per (participant, activity, occurrence) not sent yet; ⊥ stays implicit.
    variables: list[_Variable] = []
    reasons: list[SolvedAssignment] = []
    daily_counts: dict[str, int] = {}
    covered_parts: dict[str, set[int]] = {}
    for participant in participants:
        own_fixed = tuple(fixed_by_participant.get(participant.id, ()))
        daily_counts[participant.id] = len(own_fixed)  # fixed prompts already eat into daily cap
        # Day parts the fixed prompts already cover, so V does not reward them a second time.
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
                # Already sent/fixed today, so it isn't a decision variable.
                if any(
                    PromptKey(prompt.activity_id, prompt.occurrence) == key for prompt in own_fixed
                ):
                    continue
                # Unary constraint: activity window intersected with participant availability.
                slots = prompt_slot_indexes(participant, activity, plan_date)
                if not slots:
                    reasons.append(
                        SolvedAssignment(
                            participant.id, key, None, UnplannedReason.OUTSIDE_AVAILABILITY
                        )
                    )
                    continue
                domain = indexes_to_mask(slots)
                # Drop slots too close to the prompts already fixed for this participant.
                # Uses second precision because fixed prompts may not sit on a 15-min boundary,
                # and takes the larger of the two activities' min_gap_minutes.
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
                # Surviving variable: window and availability, minus the slots
                # too close to sent prompts.
                variables.append(
                    _Variable(
                        participant.id,
                        key,
                        activity.min_gap_minutes,
                        domain,
                        activity.weight,
                    )
                )

    # atenção: aplicar os limites fixos antes do AC-3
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
    """Bit mask of slots whose current weighted load leaves less than ``weight`` units free."""
    if weight > slot_capacity:
        return FULL_SLOT_MASK  # prompt is heavier than the entire slot capacity -> blocked everywhere
    # A slot is full for this weight when load + weight would exceed the slot capacity.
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
    """Apply the counters of fixed/external prompts before search starts (root propagation).

    Enforces all three global constraints (slot cap, cross-study weighted capacity, daily cap)
    against already-used counts so doomed slots/variables are stripped once up front.
    """
    # Work on plain lists first; a variable is only changed once we know why it was emptied.
    domains = [variable.domain for variable in variables]
    # First constraint that emptied each domain; it becomes the UnplannedReason.
    blocked: list[UnplannedReason | None] = [None] * len(variables)

    # Global constraint 1: study-wide max_prompts_per_slot already hit by fixed/other prompts.
    for slot, count in slot_counts.items():
        if count < max_prompts_per_slot:
            continue
        bit = 1 << slot
        for index, domain in enumerate(domains):
            if domain & bit:
                domains[index] ^= bit  # clear this slot bit
                if domains[index] == 0 and blocked[index] is None:
                    blocked[index] = UnplannedReason.SLOT_CAP

    # Global constraint 2: shared weighted slot capacity across all running studies.
    # Checked per variable because activities have different weights (e.g. video=5 vs text=1).
    if slot_capacity is not None:
        for index, variable in enumerate(variables):
            if not domains[index]:
                continue
            domains[index] &= ~_slots_without_room(
                variable.weight, weighted_slot_load, slot_capacity
            )
            if domains[index] == 0 and blocked[index] is None:
                blocked[index] = UnplannedReason.SLOT_CAP

    # Global constraint 3: participants who already hit max_prompts_per_day can only take ⊥.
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

    # Record wipe-out reasons and drop emptied variables before entering _Search.
    for index, variable in enumerate(variables):
        if domains[index] == 0 and blocked[index] is not None:
            reasons.append(
                SolvedAssignment(variable.participant_id, variable.key, None, blocked[index])
            )
        else:
            variable.domain = domains[index]
    # Emptied variables leave the CSP; their reason is already stored in ``reasons``.
    variables[:] = [variable for index, variable in enumerate(variables) if domains[index] != 0]


def _run_ac3(variables: list[_Variable], reasons: list[SolvedAssignment]) -> list[int]:
    """AC-3 (Mackworth, 1977) per participant over minimum-gap constraints, kept sound under ⊥.

    A revision removes a value of one prompt because it clashes with every value of a peer, which
    assumes the peer will be planned. With ⊥ ("not planned") in every domain that assumption does
    not hold, so the removals are not sound and a prompt whose domain empties here may still be
    planned when a peer goes to ⊥ instead. Which of two clashing prompts goes to ⊥ is left to the
    search, which maximises the number of planned prompts. Only a prompt that does not fit even
    alone is unplanned before the search, and :func:`_prepare` already marks those, so this pass
    keeps every domain and every variable. It returns the indexes of the prompts that AC-3 found
    in a clash, for tracing and for the ablation, and leaves ``reasons`` unchanged.
    """
    # remember: AC-3 here is diagnosis only, do NOT prune domains (see test_optimality)
    del reasons  # nothing is marked unplanned here, see the docstring
    # The min-gap constraint only links prompts of one participant, so AC-3 runs per participant.
    by_participant: dict[str, list[int]] = {}
    for index, variable in enumerate(variables):
        by_participant.setdefault(variable.participant_id, []).append(index)
    # One gap per variable; revise() applies the larger gap of the two prompts of an arc.
    gaps = [variable.gap for variable in variables]
    clashing: list[int] = []
    for group in by_participant.values():
        # Copy domains so ac3's internal queue/revise mutations stay isolated from real variables.
        domains = [variable.domain for variable in variables]
        clashing.extend(ac3(domains, gaps, group))
    # Diagnosis only: report which prompts clash and prune nothing.
    return sorted(clashing)


def _best_assignments(search: _Search) -> list[SolvedAssignment]:
    """Convert the incumbent assignment vector into SolvedAssignment records with reasons."""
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
            # Finished search left this prompt at ⊥: use the wipe-out cause recorded on the
            # winning branch, falling back to SLOT_CAP if search chose ⊥ without a domain wipe-out.
            reason = search.best_blocked[index] or UnplannedReason.SLOT_CAP
        assignments.append(SolvedAssignment(variable.participant_id, variable.key, None, reason))
    return assignments


# The trail is the undo log: a stack of records, one per state change. _undo pops them in
# reverse order, which restores domains, counters and score exactly (backtracking undo).
# Trail entry tags (small ints instead of strings/enums to keep append/pop fast in the hot loop).
_T_DOMAIN: Final = 0  # (tag, var_idx, cleared_bits_mask, previous_blocked_reason)
_T_ASSIGN: Final = 1  # (tag, var_idx) -> reverts assignment to UNASSIGNED and remaining[p] += 1
_T_SCORE: Final = 2   # (tag, previous_score, previous_planned)
_T_PART: Final = 3    # (tag, participant_id, part_idx) -> removes newly covered day part
_T_DAILY: Final = 4   # (tag, participant_id) -> decrements daily_counts[p]
_T_SLOT: Final = 5    # (tag, slot_idx, previous_slot_count)
_T_WEIGHT: Final = 6  # (tag, slot_idx, previous_weighted_load)


class _Search:
    """Mutable search state for one study-wide CSP run. Every state change goes through a trail."""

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
        """Copy the prepared variables into mutable parallel lists (index = variable number).

        Also sets up the counters, the score weights and the incumbent.
        """
        # Store variable attributes in parallel lists for cheaper indexing inside the recursion.
        self.variables = tuple(variables)
        self.participants = tuple(variable.participant_id for variable in variables)
        self.keys = tuple(variable.key for variable in variables)
        self.gaps = [variable.gap for variable in variables]
        self.weights = [variable.weight for variable in variables]
        self.domains = [variable.domain for variable in variables]
        # assignment[i] is a slot, BOTTOM or UNASSIGNED; domains[i] shrinks by forward checking.
        self.assignment = [UNASSIGNED] * len(variables)
        self.blocked: list[UnplannedReason | None] = [None] * len(variables)  # first wipe-out cause
        # Counters of the global constraints (daily cap, slot cap, weighted capacity).
        # They are copied so the caller's dicts stay untouched; changes go through the trail.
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
        # Weights of the soft terms V, F and R; R is active only when there is response history.
        self.v_weight, self.f_weight = style_weights(style)
        self.r_weight = receptivity_weight
        self.r_active = receptivity_weight > 0.0 and has_responses
        self.options = options
        self.node_limit = node_limit
        self.deadline = deadline

        # Group variable indices by participant so the conflict bound can iterate per participant.
        by_participant: dict[str, list[int]] = {}
        for index, participant_id in enumerate(self.participants):
            by_participant.setdefault(participant_id, []).append(index)
        self.participant_groups: tuple[tuple[str, tuple[int, ...]], ...] = tuple(
            (participant_id, tuple(indexes)) for participant_id, indexes in by_participant.items()
        )
        # Pre-pack each participant's 4 day-part rates (0..3) into a flat tuple; 0.5 prior if unseen.
        self.participant_rates: dict[str, tuple[float, float, float, float]] = {}
        if self.r_active:
            for participant_id in by_participant:
                self.participant_rates[participant_id] = (
                    response_rates.get((participant_id, 0), 0.5),
                    response_rates.get((participant_id, 1), 0.5),
                    response_rates.get((participant_id, 2), 0.5),
                    response_rates.get((participant_id, 3), 0.5),
                )

        self.remaining = Counter(self.participants)  # unassigned count per participant (MRV tie-break)
        self.score = 0.0
        self.planned = 0
        # Undo log of every domain, counter and score change made since the root.
        self.trail: list[tuple] = []

        # Best complete plan found so far (the branch-and-bound incumbent).
        self.best_assignment = [BOTTOM] * len(variables)
        self.best_blocked: list[UnplannedReason | None] = [None] * len(variables)
        self.best_planned = 0
        self.best_score = 0.0
        # nodes is the budget counter; backtracks counts failed values;
        # cut_reason says which budget stopped the search.
        self.nodes = 0
        self.backtracks = 0
        self.finished = False
        self.cut_reason: CutReason | None = None

    def run(self) -> None:
        """Seed a greedy incumbent if budget allows, then run backtracking search."""
        if not self.variables:
            self.finished = True
            return
        if self._can_start():
            self._seed_incumbent()
        # Complete backtracking: if the budget lasts, the incumbent ends up proven optimal.
        self._search()
        # Finished only if no budget cut the search; then the plan is optimal for (planned, score).
        self.finished = self.cut_reason is None

    def _can_start(self) -> bool:
        """True if we have enough time and node budget to justify seeding a greedy incumbent."""
        if self.deadline is not None and time.monotonic() >= self.deadline:
            return False
        # A node budget that cannot reach one leaf is a deliberate probe of the first
        # branch; a greedy pass would replace the partial plan the caller asked to see.
        return self.node_limit is None or self.node_limit > len(self.variables)

    def _seed_incumbent(self) -> None:
        """A complete greedy plan before branching, so a cut run always has a usable plan.

        Each variable takes its earliest assignable slot, or ⊥ when every slot is blocked.
        Also gives branch and bound a non-zero lower bound right at the root. The assignment
        goes through the trail and is undone, so the search itself is unchanged when the budget
        allows it to finish.
        """
        # Trail position to return to once the greedy pass is done.
        mark = len(self.trail)
        for _ in range(len(self.variables)):
            # The same MRV order as the real search is used for the greedy pass.
            index = self._select_variable()
            value = BOTTOM
            domain = self.domains[index]
            while domain:
                bit = domain & -domain  # isolate lowest set bit (earliest slot in the mask)
                slot_index = bit.bit_length() - 1
                if self._can_assign(index, slot_index):
                    value = slot_index
                    break
                domain ^= bit  # clear that bit and try the next slot
            self._assign(index, value)
        # Store the greedy plan as the first incumbent: a lower bound for branch and bound.
        self._record(force=True)
        self._undo(mark)

    # -- trail -----------------------------------------------------------------------

    def _remove_mask(self, index: int, mask: int, cause: UnplannedReason) -> None:
        """Strip ``mask`` bits from variable ``index``'s domain and log the removal on the trail.

        Never removes ⊥ (it isn't in the bit mask). If this empties the domain (wipe-out),
        records ``cause`` as the reason the variable became unplanned on this branch.
        """
        mask &= self.domains[index]  # only record bits that were actually present
        if not mask:
            return
        # Save the old reason too, so that undo restores it exactly.
        old_blocked = self.blocked[index]
        self.domains[index] ^= mask
        self.trail.append((_T_DOMAIN, index, mask, old_blocked))
        # Wipe-out: remember the first cause; it explains why the prompt ends at ⊥.
        if self.domains[index] == 0 and self.blocked[index] is None:
            self.blocked[index] = cause

    def _undo(self, mark: int) -> None:
        """Rewind every state mutation back to ``mark`` in LIFO order on backtrack."""
        # Pop in reverse order, so each record is undone against the state it was written for.
        while len(self.trail) > mark:
            entry = self.trail.pop()
            tag = entry[0]
            if tag == _T_DOMAIN:
                self.domains[entry[1]] |= entry[2]  # restore the exact bits cleared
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
        """Per-prompt additive soft score (V_dist + F_slot + R) for placing ``index`` at ``slot_index``."""
        participant = self.participants[index]
        equivalent = self.yesterday.get((participant, self.keys[index]))
        gain = 0.0
        if equivalent is not None:
            minute = slot_index * SLOT_MINUTES
            if abs(minute - equivalent) >= 60:  # >= 1 h from yesterday -> variety point
                gain += self.v_weight
            if minute // SLOT_MINUTES == equivalent // SLOT_MINUTES:  # same slot -> routine point
                gain += self.f_weight
        if self.r_active:
            part = part_of_slot(slot_index)
            rate = self.participant_rates[participant][part] if part is not None else 0.5
            gain += self.r_weight * rate
        return gain

    def _soft_gain(self, index: int, slot_index: int) -> float:
        """Full immediate score delta of assigning ``slot_index``: ``_prompt_gain`` plus new day-part V bonus."""
        gain = self._prompt_gain(index, slot_index)
        participant = self.participants[index]
        part = part_of_slot(slot_index)
        # First prompt today to land in a part (08-11, 11-14, 14-18, 18-22) missing from the last 3 days.
        if (
            part is not None
            and part not in self.covered_parts.get(participant, set())
            and part not in self.recent_parts.get(participant, frozenset())
        ):
            gain += self.v_weight
        return gain

    def _max_prompt_gain(self, index: int) -> float:
        """Sound upper bound on :meth:`_prompt_gain` over all remaining slots in ``domains[index]``."""
        participant = self.participants[index]
        domain = self.domains[index]
        equivalent = self.yesterday.get((participant, self.keys[index]))
        best = 0.0
        if equivalent is not None:
            # A single slot cannot both be >= 60 min away and in the same 15-min slot,
            # so taking max(v_weight, f_weight) instead of their sum is tighter and still sound.
            if domain & distance_mask(equivalent, 60):
                best = max(best, self.v_weight)
            if domain & (1 << (equivalent // SLOT_MINUTES)):
                best = max(best, self.f_weight)
        if self.r_active:
            rates = self.participant_rates[participant]
            best_rate = 0.0
            # Best rate among the day parts the domain reaches (optimistic, keeps the bound sound).
            for part, part_mask in enumerate(PART_MASKS):
                if domain & part_mask:
                    rate = rates[part]
                    if rate > best_rate:
                        best_rate = rate
            # Slots outside 08:00-22:00 carry the neutral 0.5 prior.
            if domain & OUTSIDE_PARTS_MASK and 0.5 > best_rate:
                best_rate = 0.5
            best += self.r_weight * best_rate
        return best

    def _select_variable(self) -> int:
        """Pick the next unassigned variable via MRV (Minimum Remaining Values), or -1 at a leaf.

        Counts only real slots in the bit mask (⊥ is excluded). Ties break by the participant
        with the most unassigned prompts left (degree-like heuristic), then by
        ``(participant_id, activity_id, occurrence)`` so variable order is deterministic.
        """
        if not self.options.mrv:
            # Ablation path (MRV off): first unassigned variable in sorted index order.
            for index, value in enumerate(self.assignment):
                if value == UNASSIGNED:
                    return index
            return -1
        # Scan the unassigned variables and keep the one with the smallest key (MRV first).
        selected = -1
        selected_key: tuple[int, int, str, str, int] | None = None
        for index, value in enumerate(self.assignment):
            if value != UNASSIGNED:
                continue
            participant = self.participants[index]
            key = (
                self.domains[index].bit_count(),  # smallest remaining domain first
                -self.remaining[participant],     # negate so more remaining prompts comes first
                participant,
                self.keys[index].activity_id,
                self.keys[index].occurrence,
            )
            if selected_key is None or key < selected_key:
                selected = index
                selected_key = key
        return selected

    def _lcv(self, index: int, slot_index: int) -> int:
        """Least Constraining Value count: total slots ruled out in other unassigned domains.

        Simulates the four propagation effects (daily cap, same-participant min-gap, study slot
        cap, and shared weighted slot capacity) without mutating state. Uses a bitmask per peer
        so a slot blocked by two constraints at once is only counted once.
        """
        participant = self.participants[index]
        removed_count = 0
        # Would this assignment fill each global counter? Same tests as forward checking in _assign.
        reaches_daily_cap = self.daily_counts.get(participant, 0) + 1 >= self.max_daily
        reaches_slot_cap = self.slot_counts.get(slot_index, 0) + 1 >= self.max_slot
        weighted_after = None
        if self.slot_capacity is not None:
            weighted_after = self.weighted_counts.get(slot_index, 0) + self.weights[index]
        bit = 1 << slot_index
        # Count what forward checking would remove from every other unassigned prompt.
        for other, value in enumerate(self.assignment):
            if value != UNASSIGNED:
                continue
            domain = self.domains[other]
            if not domain:
                continue
            # Hitting the participant's daily cap wipes all remaining slots of their other prompts.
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
        """Return candidate values for ``index``: real slots ordered by LCV then score, ⊥ last.

        Keeping ⊥ last (prefix 1 vs 0) explores plans with more scheduled prompts first, which
        raises ``best_planned`` early and makes branch and bound prune much harder.
        """
        # Sort key: (is ⊥, LCV count, -score gain, slot).
        # Tuples sort lexicographically, so a single sort applies the value ordering.
        entries: list[tuple[int, int, float, int]] = []
        domain = self.domains[index]
        while domain:
            bit = domain & -domain
            slot_index = bit.bit_length() - 1
            if self.options.lcv:
                entries.append(
                    (
                        0,                                # real slots before ⊥
                        self._lcv(index, slot_index),     # fewest eliminated values first
                        -self._soft_gain(index, slot_index),  # higher immediate score on ties
                        slot_index,                       # earliest slot for determinism
                    )
                )
            else:
                # LCV off (ablation): plain earliest-slot-first order.
                entries.append((0, slot_index, 0.0, slot_index))
            domain ^= bit
        entries.append((1, 0, 0.0, BOTTOM))  # ⊥ is always tried last and never pruned
        entries.sort()
        return [entry[-1] for entry in entries]

    # -- bound and search ------------------------------------------------------------

    def _bound_can_beat(self) -> bool:
        """Sound upper bound on ``(planned, score)`` for branch and bound (Land & Doig, 1960).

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
        """Milestone 2 bound: assumes every still-feasible unassigned prompt can be planned.

        Sound because ignoring conflicts between remaining prompts can only overestimate both
        ``planned`` and ``score``. Kept for the ablation table against the M3 conflict bound.
        """
        # Start from what is already planned and add an optimistic count for the unassigned prompts.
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
            # Track every (participant, day_part) still reachable that hasn't been covered recently.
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
        # Lexicographic check on (planned, score): strict > so ties don't reopen useless branches.
        if planned_bound < self.best_planned:
            return False
        if planned_bound > self.best_planned:
            return True
        return score_bound > self.best_score

    def _conflict_bound_can_beat(self) -> bool:
        """Milestone 3 bound: tightens per-participant and global planned counts using conflicts.

        None of the five sub-bounds assumes any prompt must be planned, so every step stays
        sound with ⊥ in the domains. Only computes the score bound when ``planned_bound`` ties
        ``best_planned``.
        """
        # planned_extra bounds how many more prompts can still be planned below this node.
        planned_extra = 0
        union_all = 0
        min_weight_all = 0
        # hoisting self.* to locals looks ugly, shaved a nice chunk off the 100-participant runs though
        max_slot = self.max_slot
        slot_counts = self.slot_counts
        slot_capacity = self.slot_capacity
        weighted_counts = self.weighted_counts
        assignment = self.assignment
        domains = self.domains
        gaps = self.gaps
        weights = self.weights

        # Per participant: (id, active prompts, cap on how many can be planned, union of domains).
        # The score bound below reuses this list.
        participant_active: list[tuple[str, list[int], int, int]] = []
        for participant_id, var_indexes in self.participant_groups:
            # Part 1 (daily allowance): participant can plan at most max_daily - already_planned.
            daily_rem = self.max_daily - self.daily_counts.get(participant_id, 0)
            if daily_rem <= 0:
                continue
            active: list[int] = []
            active_domains: list[int] = []
            active_gaps: list[int] = []
            union_p = 0
            min_w_p = 0  # lightest remaining activity weight for this participant (optimistic divisor)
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

            # Start from the loosest cap and take the minimum with each sound bound below.
            cap = count if count < daily_rem else daily_rem
            # Part 2 (gap packing): greedy left-to-right packing gives the exact max of g-separated
            # slots in the union (interval-scheduling exchange argument).
            if cap > 1:
                cap = gap_packing_bound(active_domains, active_gaps, cap)
            # Part 3 (AC-3 clique cover): planned prompts form an independent set of the pairwise
            # conflict graph, so at most one prompt per clique can be planned.
            if cap > 1:
                clique_cap = conflict_clique_cover_bound(active_domains, active_gaps)
                if clique_cap < cap:
                    cap = clique_cap
            # Part 4 (AC-3 group refutation): if AC-3 wipes a domain on a copy of the whole group,
            # no assignment can plan all ``count`` prompts simultaneously, so at most count - 1 fit.
            if cap == count and count >= 3 and ac3_has_conflict(active_domains, active_gaps):
                cap -= 1
            # Part 5a (per-participant slot room): only worth summing when few slots are in union_p;
            # total prompts planned here can't exceed total free room across those slots.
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
                        weight_room = weight_rem // min_w_p  # optimistic: assume lightest prompt
                        if weight_room < room:
                            room = weight_room
                    p_room += room
                if p_room < cap:
                    cap = p_room
            if cap == 0:
                continue
            planned_extra += cap
            participant_active.append((participant_id, active, cap, union_p))

        # Part 5b (study-wide slot room): across all participants, can't plan more prompts than
        # the combined free capacity of every slot in union_all.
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

        # Lexicographic short-circuit: only spend time on the score bound if planned count ties.
        planned_bound = self.planned + planned_extra
        if planned_bound < self.best_planned:
            return False
        if planned_bound > self.best_planned:
            return True

        # Capped score bound: each participant can take at most ``cap`` prompt gains and uncover
        # at most min(cap, reachable_uncovered_parts) new parts of the day.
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
        """Update the incumbent if ``(planned, score)`` strictly improves on the current best."""
        # Tuple comparison is the lexicographic order: planned count first, then score.
        candidate = self.planned, self.score
        best = self.best_planned, self.best_score
        if not force and candidate <= best:
            return
        self.best_planned, self.best_score = candidate
        # Map any still-UNASSIGNED variables to BOTTOM in case _abort records a partial branch.
        self.best_assignment = [
            BOTTOM if value == UNASSIGNED else value for value in self.assignment
        ]
        self.best_blocked = list(self.blocked)

    def _can_assign(self, index: int, slot_index: int) -> bool:
        """Check all hard constraints for ``(index, slot_index)`` against current assignments.

        With forward checking on, every slot left in ``domains[index]`` is already consistent,
        so this is mostly a safety net; it does the real work when ``forward_checking=False``
        (ablation) and during the greedy initial pass.
        """
        participant = self.participants[index]
        # Global constraint: participant daily cap.
        if self.daily_counts.get(participant, 0) >= self.max_daily:
            return False
        # Global constraint: study-wide slot cap.
        if self.slot_counts.get(slot_index, 0) >= self.max_slot:
            return False
        # Global constraint: cross-study weighted slot capacity.
        if self.slot_capacity is not None and (
            self.weighted_counts.get(slot_index, 0) + self.weights[index] > self.slot_capacity
        ):
            return False
        # Binary constraint: min gap against every already-planned prompt of the same participant.
        for other, value in enumerate(self.assignment):
            if value < 0 or self.participants[other] != participant:
                continue
            gap = max(self.gaps[index], self.gaps[other])
            if abs(value - slot_index) * SLOT_MINUTES < gap:
                return False
        return True

    def _assign(self, index: int, value: int) -> None:
        """Assign ``value`` (a slot or ⊥) to variable ``index``, log to trail, and forward-check."""
        participant = self.participants[index]
        self.assignment[index] = value
        self.trail.append((_T_ASSIGN, index))
        self.remaining[participant] -= 1
        if value == BOTTOM:
            return  # ⊥ uses no slot, adds no score, and triggers no constraint propagation

        # Update objective (score, planned count) and day-part coverage, recording undo entries.
        self.trail.append((_T_SCORE, self.score, self.planned))
        self.score += self._soft_gain(index, value)
        self.planned += 1
        part = part_of_slot(value)
        if part is not None and part not in self.covered_parts.get(participant, set()):
            self.covered_parts.setdefault(participant, set()).add(part)
            self.trail.append((_T_PART, participant, part))

        # Update the three global counters (slot count, weighted load, participant daily count).
        previous_slot = self.slot_counts.get(value, 0)
        self.trail.append((_T_SLOT, value, previous_slot))
        self.slot_counts[value] = previous_slot + 1
        if self.slot_capacity is not None:
            previous_weight = self.weighted_counts.get(value, 0)
            self.trail.append((_T_WEIGHT, value, previous_weight))
            self.weighted_counts[value] = previous_weight + self.weights[index]
        self.trail.append((_T_DAILY, participant))
        self.daily_counts[participant] = self.daily_counts.get(participant, 0) + 1

        # Forward checking: prune the unassigned variables that this assignment constrains.
        if not self.options.forward_checking:
            return
        # Forward checking 1 (binary min-gap): drop too-close slots from this participant's peers.
        for other, other_value in enumerate(self.assignment):
            if other_value != UNASSIGNED or self.participants[other] != participant:
                continue
            gap = max(self.gaps[index], self.gaps[other])
            self._remove_mask(
                other,
                forbidden_mask_for_slot(value, gap),
                UnplannedReason.MIN_GAP_INFEASIBLE,
            )
        # Forward checking 2 (study slot cap): slot is full, strip it from every unassigned prompt.
        if self.slot_counts[value] >= self.max_slot:
            bit = 1 << value
            for other, other_value in enumerate(self.assignment):
                if other_value == UNASSIGNED:
                    self._remove_mask(other, bit, UnplannedReason.SLOT_CAP)
        # Forward checking 3 (weighted capacity): strip slot from any prompt whose weight no longer fits.
        if self.slot_capacity is not None:
            load = self.weighted_counts[value]
            bit = 1 << value
            for other, other_value in enumerate(self.assignment):
                if other_value != UNASSIGNED:
                    continue
                if load + self.weights[other] > self.slot_capacity:
                    self._remove_mask(other, bit, UnplannedReason.SLOT_CAP)
        # Forward checking 4 (daily cap): wipe domains of this participant's remaining prompts (only ⊥ left).
        if self.daily_counts[participant] >= self.max_daily:
            for other, other_value in enumerate(self.assignment):
                if other_value == UNASSIGNED and self.participants[other] == participant:
                    self._remove_mask(other, self.domains[other], UnplannedReason.DAILY_CAP)

    def _abort(self, reason: CutReason) -> None:
        """Stop the search on node or time budget expiry, keeping the best plan seen so far."""
        self.cut_reason = reason
        self._record()

    def _search(self) -> None:
        """Recursive backtracking search with branch and bound, MRV, LCV, and trail undo."""
        if self.cut_reason is not None:
            return
        # Check budget guards before expanding the node (time guard is the service's 10 s safety net).
        if self.deadline is not None and time.monotonic() >= self.deadline:
            self._abort(CutReason.TIME_LIMIT)
            return
        if self.node_limit is not None and self.nodes >= self.node_limit:
            self._abort(CutReason.NODE_LIMIT)
            return
        self.nodes += 1
        # Prune if no completion of this subtree can beat (best_planned, best_score).
        if self.options.branch_and_bound and not self._bound_can_beat():
            return
        # Russell & Norvig 6.3, except ⊥ is always legal so a branch never truly dead-ends
        index = self._select_variable()
        if index < 0:  # all variables assigned -> leaf, check if it beats the incumbent
            self._record()
            return

        # Trail position of this node: after each value everything is undone back to here.
        mark = len(self.trail)
        # Values come in LCV order with ⊥ last; each value tried is a child node of the tree.
        for value in self._ordered_values(index):
            if value != BOTTOM and not self._can_assign(index, value):
                # A value that breaks a hard constraint is a failed branch, skipped.
                self.backtracks += 1
                continue
            self._assign(index, value)
            self._search()
            self._undo(mark)  # restore domains, counters, and score before trying next value
            if self.cut_reason is not None:
                return
            # The subtree of this value is exhausted, which counts as one backtrack.
            self.backtracks += 1

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        """Short summary of the search state, only for debugging."""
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
