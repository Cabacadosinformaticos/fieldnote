"""Soundness and pruning tests for the AC-3 conflict bound."""

from __future__ import annotations

import random
from datetime import time

import pytest

from scheduler.domains import (
    SLOTS_PER_DAY,
    ac3_has_conflict,
    conflict_clique_cover_bound,
    domains_conflict,
    forbidden_mask_for_slot,
    gap_packing_bound,
    indexes_to_mask,
    revise,
)
from scheduler.evaluation_suite import (
    _ablation_variants,
    exhaustive_best,
    generate_small_study,
)
from scheduler.model import Participant
from scheduler.plan import plan_day
from scheduler.solver import SearchOptions

from ._helpers import assert_valid_plan, make_activity, make_study


def _reference_revise(left_domain: int, right_domain: int, gap: int) -> tuple[int, int]:
    if left_domain == 0 or right_domain == 0:
        return 0, left_domain
    removed = 0
    remaining = left_domain
    while remaining:
        bit = remaining & -remaining
        slot = bit.bit_length() - 1
        if right_domain & ~forbidden_mask_for_slot(slot, gap) == 0:
            removed |= bit
        remaining ^= bit
    return removed, left_domain & ~removed


def test_revise_matches_slot_by_slot_definition() -> None:
    rng = random.Random(12345)
    for _ in range(200):
        left = indexes_to_mask(rng.sample(range(SLOTS_PER_DAY), rng.randint(0, 12)))
        right = indexes_to_mask(rng.sample(range(SLOTS_PER_DAY), rng.randint(0, 12)))
        gap = rng.choice((0, 1, 15, 16, 30, 31, 45, 60, 90, 120))
        expected = _reference_revise(left, right, gap)
        actual = revise([left, right], [gap, gap], 0, 1)
        assert actual == expected


def test_domains_conflict_matches_full_revise_emptying() -> None:
    rng = random.Random(54321)
    for _ in range(200):
        left = indexes_to_mask(rng.sample(range(32, 64), rng.randint(1, 6)))
        right = indexes_to_mask(rng.sample(range(32, 64), rng.randint(1, 6)))
        gap = rng.choice((0, 1, 15, 30, 45, 60, 90, 120))
        _, remaining = revise([left, right], [gap, gap], 0, 1)
        assert domains_conflict(left, right, gap) is (remaining == 0)


def test_clique_cover_and_gap_packing_bounds_on_structured_conflicts() -> None:
    # Three prompts trapped in a 30-minute span with 60-minute gap: only 1 can fit.
    narrow = indexes_to_mask((32, 33))
    assert conflict_clique_cover_bound([narrow, narrow, narrow], [60, 60, 60]) == 1
    assert gap_packing_bound([narrow, narrow, narrow], [60, 60, 60], 3) == 1

    # Mixed gaps: a (08:00, gap 0) clashes with b (08:15, gap 60); c (14:00, gap 60) is separate.
    d_a = 1 << 32
    d_b = 1 << 33
    d_c = 1 << 56
    assert conflict_clique_cover_bound([d_a, d_b, d_c], [0, 60, 60]) == 2

    # Three prompts sharing {08:00, 09:00} with gap 60: pairwise compatible, at most 2 fit.
    two_slots = indexes_to_mask((32, 36))
    assert conflict_clique_cover_bound([two_slots, two_slots, two_slots], [60, 60, 60]) == 3
    assert gap_packing_bound([two_slots, two_slots, two_slots], [60, 60, 60], 3) == 2

    # AC-3 refutation catches 3-way conflict where {A, B, C} cannot all be planned together.
    assert ac3_has_conflict([indexes_to_mask((32, 56)), 1 << 33, 1 << 57], [60, 60, 60])
    assert not ac3_has_conflict([indexes_to_mask((32, 56)), 1 << 33, 1 << 64], [60, 60, 60])


@pytest.mark.parametrize("seed", range(80))
def test_conflict_bound_matches_exhaustive_oracle_on_random_studies(seed: int) -> None:
    slot_capacity = 5 if seed % 3 == 0 else None
    study = generate_small_study(
        10_000 + seed,
        min_total_prompts=6,
        max_total_prompts=10,
        slot_capacity=slot_capacity,
    )

    plan = plan_day(
        study,
        seed=seed,
        node_limit=None,
        options=SearchOptions(conflict_bound=True),
    )

    assert plan.finished
    assert_valid_plan(study, plan)
    optimum_count, optimum_score = exhaustive_best(study)
    assert plan.planned_count == optimum_count
    assert plan.score == pytest.approx(optimum_score)


def test_conflict_bound_expands_fewer_nodes_on_conflicting_instance() -> None:
    # Each participant has 4 prompts in a 60-minute window with a 60-minute gap, so at most 1
    # prompt per participant can fit (or 2 at endpoints 08:00 and 09:00 if 09:00 were included).
    # With window 08:00-09:00 (slots 08:00, 08:15, 08:30, 08:45), max distance is 45 < 60, so
    # every pair of a participant's prompts conflicts and at most 1 per participant fits.
    study = make_study(
        activities=(
            make_activity("a", prompts_per_day=2, min_gap_minutes=60, start=time(8), end=time(9)),
            make_activity("b", prompts_per_day=2, min_gap_minutes=60, start=time(8), end=time(9)),
        ),
        participants=(
            Participant("p1", any_time=True),
            Participant("p2", any_time=True),
            Participant("p3", any_time=True),
        ),
        max_prompts_per_day=4,
        max_prompts_per_slot=2,
    )

    without_bound = plan_day(
        study,
        node_limit=None,
        options=SearchOptions(conflict_bound=False),
    )
    with_bound = plan_day(
        study,
        node_limit=None,
        options=SearchOptions(conflict_bound=True),
    )

    assert without_bound.finished and with_bound.finished
    assert_valid_plan(study, without_bound)
    assert_valid_plan(study, with_bound)
    assert (with_bound.planned_count, with_bound.score) == (
        without_bound.planned_count,
        without_bound.score,
    )
    assert (with_bound.planned_count, with_bound.score) == exhaustive_best(study)
    assert with_bound.nodes_expanded < without_bound.nodes_expanded


def test_conflict_bound_is_deterministic_and_listed_in_ablation() -> None:
    study = generate_small_study(999, min_total_prompts=6, max_total_prompts=10)
    first = plan_day(study, seed=999, options=SearchOptions(conflict_bound=True))
    second = plan_day(study, seed=999, options=SearchOptions(conflict_bound=True))
    assert first == second

    variants = _ablation_variants()
    names = [name for name, _ in variants]
    assert names[-2:] == ["+ branch and bound", "+ AC-3 conflict bound"]
    assert variants[-2][1].branch_and_bound is True
    assert variants[-2][1].conflict_bound is False
    assert variants[-1][1].branch_and_bound is True
    assert variants[-1][1].conflict_bound is True
