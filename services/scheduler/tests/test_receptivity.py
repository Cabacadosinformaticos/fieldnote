"""Tests for the receptivity soft score term R and its 7-day evaluation."""

from __future__ import annotations

import random
from dataclasses import replace
from datetime import UTC, datetime, time

import pytest

from scheduler.domains import minute_of_day, part_of_minute
from scheduler.evaluation_suite import (
    exhaustive_best,
    generate_small_study,
    run_receptivity_chain,
    validate_plan,
)
from scheduler.generator import generate_response_probabilities, generate_study
from scheduler.model import (
    STYLE_RECEPTIVITY_WEIGHTS,
    HistoricalPrompt,
    History,
    Participant,
    PartResponses,
    PlannedPrompt,
    RecentDayParts,
    ScheduleStyle,
)
from scheduler.plan import plan_day
from scheduler.solver import SearchOptions, receptivity_rate, score_plan

from ._helpers import make_activity, make_study


def test_receptivity_rate_uses_laplace_smoothing() -> None:
    assert receptivity_rate(0, 0) == pytest.approx(0.5)
    assert receptivity_rate(1, 1) == pytest.approx(2 / 3)
    assert receptivity_rate(1, 0) == pytest.approx(1 / 3)
    assert receptivity_rate(10, 9) == pytest.approx(10 / 12)
    assert receptivity_rate(10, 0) == pytest.approx(1 / 12)


@pytest.mark.parametrize("style", list(ScheduleStyle))
def test_no_response_history_is_neutral_for_all_styles(style: ScheduleStyle) -> None:
    history = History(
        yesterday=(HistoricalPrompt("p", "a", 0, datetime(2026, 11, 1, 9, 0, tzinfo=UTC)),),
        recent_parts=(RecentDayParts("p", frozenset({0})),),
    )
    study_on = make_study(
        activities=(make_activity(start=time(8), end=time(22)),),
        participants=(Participant("p", any_time=True),),
        style=style,
        history=history,
    )
    study_off = replace(study_on, study=replace(study_on.study, receptivity_weight=0.0))

    plan_on = plan_day(study_on, node_limit=None)
    plan_off = plan_day(study_off, node_limit=None)

    assert plan_on.planned == plan_off.planned
    assert plan_on.score == pytest.approx(plan_off.score)


def test_participant_without_history_scores_half_in_every_part_and_outside() -> None:
    history = History(
        responses=(PartResponses("p1", part=0, sent=8, answered=8),),
    )
    study = make_study(
        activities=(make_activity(start=time(7), end=time(22)),),
        participants=(Participant("p1", any_time=True), Participant("p2", any_time=True)),
        style=ScheduleStyle.FIXED,
        history=history,
    )
    r_weight = STYLE_RECEPTIVITY_WEIGHTS[ScheduleStyle.FIXED]

    for hour in (7, 9, 12, 15, 19):
        prompt = PlannedPrompt("p2", "a", 0, datetime(2026, 11, 2, hour, 0, tzinfo=UTC))
        assert score_plan((prompt,), study.study, history) == pytest.approx(r_weight * 0.5)


def test_receptivity_steers_prompt_to_higher_answer_rate_part() -> None:
    history = History(
        recent_parts=(RecentDayParts("p", frozenset({0, 1, 2, 3})),),
        responses=(
            PartResponses("p", part=0, sent=10, answered=1),  # 2/12 = 0.167
            PartResponses("p", part=1, sent=10, answered=2),  # 3/12 = 0.250
            PartResponses("p", part=2, sent=10, answered=9),  # 10/12 = 0.833
            PartResponses("p", part=3, sent=10, answered=3),  # 4/12 = 0.333
        ),
    )
    study_on = make_study(
        activities=(make_activity(start=time(8), end=time(22)),),
        participants=(Participant("p", any_time=True),),
        style=ScheduleStyle.VARIED,
        history=history,
    )
    study_off = replace(study_on, study=replace(study_on.study, receptivity_weight=0.0))

    plan_on = plan_day(study_on, node_limit=None)
    plan_off = plan_day(study_off, node_limit=None)

    assert plan_on.finished and plan_off.finished
    part_on = part_of_minute(minute_of_day(plan_on.planned[0].scheduled_at, UTC))
    part_off = part_of_minute(minute_of_day(plan_off.planned[0].scheduled_at, UTC))
    assert part_on == 2
    assert part_off == 0


def test_planned_count_remains_first_criterion_over_receptivity() -> None:
    # Activity a can go in part 0 (low rate) or part 2 (high rate). Activity b is only in part 2
    # with a 60-minute gap and narrow window, so planning both requires placing a in part 0 and b
    # in part 2. Planning only a in part 2 would get a higher R per prompt, but count 2 must win.
    history = History(
        recent_parts=(RecentDayParts("p", frozenset({0, 1, 2, 3})),),
        responses=(
            PartResponses("p", part=0, sent=20, answered=0),  # 1/22
            PartResponses("p", part=2, sent=20, answered=20),  # 21/22
        ),
    )
    study = make_study(
        activities=(
            make_activity("a", min_gap_minutes=60, start=time(9), end=time(15)),
            make_activity("b", min_gap_minutes=60, start=time(14), end=time(14, 30)),
        ),
        participants=(Participant("p", any_time=True),),
        style=ScheduleStyle.FIXED,
        history=history,
    )

    plan = plan_day(study, node_limit=None)

    assert plan.finished
    assert plan.planned_count == 2
    assert validate_plan(study, plan).total == 0


def test_style_weights_keep_variety_and_routine_meaningful() -> None:
    # FIXED: yesterday's slot at 09:00 (part 0) still beats part 2 even when part 2 has higher R.
    history_fixed = History(
        yesterday=(HistoricalPrompt("p", "a", 0, datetime(2026, 11, 1, 9, 0, tzinfo=UTC)),),
        recent_parts=(RecentDayParts("p", frozenset({0, 1, 2, 3})),),
        responses=(
            PartResponses("p", part=0, sent=8, answered=1),  # 2/10 = 0.2
            PartResponses("p", part=2, sent=8, answered=8),  # 9/10 = 0.9
        ),
    )
    fixed_study = make_study(
        activities=(make_activity(start=time(8), end=time(18)),),
        participants=(Participant("p", any_time=True),),
        style=ScheduleStyle.FIXED,
        history=history_fixed,
    )
    fixed_plan = plan_day(fixed_study, node_limit=None)
    assert fixed_plan.planned[0].scheduled_at.strftime("%H:%M") == "09:00"

    # VARIED: uncovering a new day part (V=+1.0) still outweighs a covered higher-rate part
    # because 0.5 * (0.9 - 0.2) = 0.35 < 1.0.
    history_varied = History(
        recent_parts=(RecentDayParts("p", frozenset({1, 2, 3})),),  # part 0 is uncovered
        responses=(
            PartResponses("p", part=0, sent=8, answered=1),  # 0.2
            PartResponses("p", part=2, sent=8, answered=8),  # 0.9
        ),
    )
    varied_study = make_study(
        activities=(make_activity(start=time(8), end=time(18)),),
        participants=(Participant("p", any_time=True),),
        style=ScheduleStyle.VARIED,
        history=history_varied,
    )
    varied_plan = plan_day(varied_study, node_limit=None)
    assert part_of_minute(minute_of_day(varied_plan.planned[0].scheduled_at, UTC)) == 0

    # BALANCED: 09:00 (F=0.5) and 15:00 (V=0.5) tie on V+F; R breaks the tie toward part 2.
    balanced_study = make_study(
        activities=(make_activity(start=time(8), end=time(18)),),
        participants=(Participant("p", any_time=True),),
        style=ScheduleStyle.BALANCED,
        history=history_fixed,
    )
    balanced_plan = plan_day(balanced_study, node_limit=None)
    assert part_of_minute(minute_of_day(balanced_plan.planned[0].scheduled_at, UTC)) == 2


def _add_random_responses(seed: int, study):
    rng = random.Random(f"responses-{seed}")
    responses: list[PartResponses] = []
    for participant in study.participants:
        for part in range(4):
            if rng.random() < 0.7:
                sent = rng.randint(1, 12)
                answered = rng.randint(0, sent)
                responses.append(PartResponses(participant.id, part, sent, answered))
    return replace(study, history=replace(study.history, responses=tuple(responses)))


@pytest.mark.parametrize("seed", range(50))
def test_receptivity_matches_exhaustive_oracle_with_and_without_conflict_bound(seed: int) -> None:
    study = _add_random_responses(
        seed,
        generate_small_study(
            20_000 + seed,
            min_total_prompts=6,
            max_total_prompts=9,
            slot_capacity=5 if seed % 2 == 0 else None,
        ),
    )
    optimum_count, optimum_score = exhaustive_best(study)

    for conflict_bound in (False, True):
        plan = plan_day(
            study,
            seed=seed,
            node_limit=None,
            options=SearchOptions(conflict_bound=conflict_bound),
        )
        assert plan.finished
        assert validate_plan(study, plan).total == 0
        assert plan.planned_count == optimum_count
        assert plan.score == pytest.approx(optimum_score)


def test_receptivity_is_deterministic_and_invariant_to_input_order() -> None:
    study = _add_random_responses(77, generate_study(77, participant_count=4, activity_count=3))
    first = plan_day(study, seed=77, node_limit=2_000)
    second = plan_day(study, seed=77, node_limit=2_000)
    assert first == second

    reordered = replace(
        study,
        activities=tuple(reversed(study.activities)),
        participants=tuple(reversed(study.participants)),
        history=replace(study.history, responses=tuple(reversed(study.history.responses))),
    )
    assert plan_day(reordered, seed=77, node_limit=2_000) == first


def test_generate_response_probabilities_is_deterministic_and_order_invariant() -> None:
    study = generate_study(2026, participant_count=10, activity_count=3)
    first = generate_response_probabilities(2026, study.participants)
    second = generate_response_probabilities(2026, tuple(reversed(study.participants)))
    assert first == second
    assert len(first) == 10
    for probs in first.values():
        assert len(probs) == 4
        assert all(0.0 < value < 1.0 for value in probs)


def test_seven_day_receptivity_simulation_is_deterministic_and_raises_expected_rate() -> None:
    study = make_study(
        activities=(
            make_activity("a", prompts_per_day=1, min_gap_minutes=60, start=time(8), end=time(22)),
            make_activity("b", prompts_per_day=1, min_gap_minutes=60, start=time(8), end=time(22)),
        ),
        participants=tuple(Participant(f"p{i}", any_time=True) for i in range(4)),
        style=ScheduleStyle.BALANCED,
        max_prompts_per_day=2,
        max_prompts_per_slot=2,
    )
    probs = {
        "p0": (0.10, 0.20, 0.90, 0.30),
        "p1": (0.10, 0.90, 0.25, 0.15),
        "p2": (0.15, 0.20, 0.25, 0.90),
        "p3": (0.10, 0.20, 0.85, 0.80),
    }

    off_metrics = run_receptivity_chain(
        study, probs, seed=42, days=7, node_limit=5_000, receptivity_on=False
    )
    on_first = run_receptivity_chain(
        study, probs, seed=42, days=7, node_limit=5_000, receptivity_on=True
    )
    on_second = run_receptivity_chain(
        study, probs, seed=42, days=7, node_limit=5_000, receptivity_on=True
    )

    assert on_first == on_second
    assert off_metrics.total_planned == on_first.total_planned == 56
    assert 0.0 <= off_metrics.mean_expected_answer_rate <= 1.0
    assert 0.0 <= on_first.mean_expected_answer_rate <= 1.0
    assert on_first.mean_expected_answer_rate > off_metrics.mean_expected_answer_rate
