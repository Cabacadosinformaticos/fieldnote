"""Why AC-3 is diagnosis-only here, plus an optimality check on small studies.

Run from ``services/scheduler``::

    uv run python scripts/ac3_counterexample.py
"""

from __future__ import annotations

import sys
from datetime import date, time
from pathlib import Path

# Make `scheduler` importable even when invoked directly as `python scripts/ac3_counterexample.py`.
PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from scheduler.domains import ac3, indexes_to_mask, prompt_slot_indexes  # noqa: E402
from scheduler.evaluation_suite import exhaustive_best, generate_small_study  # noqa: E402
from scheduler.model import (  # noqa: E402
    Activity,
    History,
    Participant,
    ScheduleStyle,
    StudyConfig,
    StudyDay,
    TimeWindow,
)
from scheduler.plan import plan_day  # noqa: E402

STUDY_COUNT = 50
FIRST_SEED = 4242


def _slot_list(mask: int) -> list[int]:
    slots: list[int] = []
    while mask:
        bit = mask & -mask
        slots.append(bit.bit_length() - 1)
        mask ^= bit
    return slots


def _build_counterexample() -> StudyDay:
    # Same setup as tests/test_optimality.py: a and b fit together (gap 0) at 09:15 and 09:30,
    # while c (gap 30) at 09:15 clashes with both.
    activities = (
        Activity(
            id="a",
            prompts_per_day=1,
            min_gap_minutes=0,
            window=TimeWindow(time(9, 15), time(9, 30)),
        ),
        Activity(
            id="b",
            prompts_per_day=1,
            min_gap_minutes=0,
            window=TimeWindow(time(9, 30), time(9, 45)),
        ),
        Activity(
            id="c",
            prompts_per_day=1,
            min_gap_minutes=30,
            window=TimeWindow(time(9, 15), time(9, 30)),
        ),
    )
    participant = Participant(id="p1", any_time=True)
    return StudyDay(
        study=StudyConfig(
            id="ac3-counterexample",
            schedule_style=ScheduleStyle.VARIED,
            max_prompts_per_day=2,
            max_prompts_per_slot=1,
        ),
        plan_date=date(2026, 11, 2),
        activities=activities,
        participants=(participant,),
        history=History(),
    )


def check_counterexample() -> bool:
    study_day = _build_counterexample()
    participant = study_day.participants[0]
    activities = study_day.activities

    initial_domains = [
        indexes_to_mask(prompt_slot_indexes(participant, activity, study_day.plan_date))
        for activity in activities
    ]
    gaps = [activity.min_gap_minutes for activity in activities]

    # Run AC-3 on a scratch copy because ac3 mutates domains in place.
    scratch_domains = list(initial_domains)
    emptied_indexes = ac3(scratch_domains, gaps, list(range(len(activities))))
    emptied_ids = [activities[index].id for index in emptied_indexes]
    surviving_ids = [
        activities[index].id for index, mask in enumerate(scratch_domains) if mask != 0
    ]

    print("1. AC-3 counterexample (09:15-09:45, gap(a)=0, gap(b)=0, gap(c)=30)")
    for index, activity in enumerate(activities):
        print(
            f"   {activity.id}: initial slots={_slot_list(initial_domains[index])} "
            f"gap={activity.min_gap_minutes}m -> after AC-3={_slot_list(scratch_domains[index])}"
        )
    print(f"   AC-3 emptied domains: {emptied_ids}; surviving: {surviving_ids}")
    print(
        "   Why pruning with AC-3 fails here: revise() drops a slot when it clashes with every "
        "slot of a peer, which assumes the peer will be planned. Because every prompt can also "
        "take bottom (not planned), dropping c leaves both a (09:15) and b (09:30) feasible "
        "(2 prompts), whereas pruning with AC-3 wipes out a and b first and plans only c "
        "(1 prompt)."
    )

    plan = plan_day(study_day, node_limit=None)
    opt_count, opt_score = exhaustive_best(study_day)
    planned_ids = [prompt.activity_id for prompt in plan.planned]
    unplanned_info = [(prompt.activity_id, str(prompt.reason)) for prompt in plan.unplanned]
    print(
        f"   plan_day(node_limit=None): finished={plan.finished}, "
        f"planned={planned_ids} (count={plan.planned_count}, score={plan.score}), "
        f"unplanned={unplanned_info}"
    )
    print(f"   exhaustive_best: (planned={opt_count}, score={opt_score})")

    return (
        plan.finished
        and emptied_ids == ["a", "b"]
        and surviving_ids == ["c"]
        and plan.planned_count == 2
        and opt_count == 2
        and abs(plan.score - opt_score) < 1e-9
    )


def check_small_studies(count: int = STUDY_COUNT, first_seed: int = FIRST_SEED) -> bool:
    matches = 0
    mismatches: list[str] = []
    for offset in range(count):
        seed = first_seed + offset
        study_day = generate_small_study(seed)
        plan = plan_day(study_day, seed=seed, node_limit=None)
        opt_count, opt_score = exhaustive_best(study_day)
        if (
            plan.finished
            and plan.planned_count == opt_count
            and abs(plan.score - opt_score) < 1e-9
        ):
            matches += 1
        else:
            mismatches.append(
                f"seed={seed}: plan_day=({plan.planned_count}, {plan.score}, "
                f"finished={plan.finished}) vs exhaustive_best=({opt_count}, {opt_score})"
            )

    print(
        f"2. Exhaustive comparison over {count} small studies "
        f"(seeds {first_seed}..{first_seed + count - 1}): "
        f"{matches}/{count} matched in (planned, score)"
    )
    for line in mismatches:
        print(f"   MISMATCH: {line}")
    return matches == count


def main() -> int:
    counterexample_ok = check_counterexample()
    studies_ok = check_small_studies()
    if counterexample_ok and studies_ok:
        print("OK")
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
