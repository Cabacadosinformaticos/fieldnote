"""Extra measurements quoted in the AI milestone 3 report, outside the evaluation suite.

Run from ``services/scheduler``:

    uv run python scripts/m3_extra_measurements.py receptivity
    uv run python scripts/m3_extra_measurements.py time-cap

``receptivity`` runs R off and on for 50 participants, 21 days and seeds 1 to 5. It is
deterministic. ``time-cap`` runs the conflict bound off and on for 100 participants with the
10 s cap of the service. It depends on the machine, because the clock cuts the search.
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict
from pathlib import Path

# Allow running as a plain script from services/scheduler without installing the package.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scheduler.evaluation_suite import (
    ACTIVITY_COUNT,
    SINGLE_DAY_NODE_LIMIT,
    run_receptivity_chain,
)
from scheduler.generator import generate_response_probabilities, generate_study
from scheduler.plan import plan_day
from scheduler.solver import SearchOptions

SEEDS = (1, 2, 3, 4, 5)


def receptivity(days: int) -> None:
    """Print one JSON line per seed with the receptivity chain off and on."""
    for seed in SEEDS:
        study = generate_study(seed, participant_count=50, activity_count=ACTIVITY_COUNT)
        probabilities = generate_response_probabilities(seed, study.participants)
        row: dict[str, object] = {"seed": seed}
        for enabled in (False, True):
            metrics = run_receptivity_chain(
                study,
                probabilities,
                seed=seed,
                days=days,
                node_limit=SINGLE_DAY_NODE_LIMIT,
                receptivity_on=enabled,
            )
            row["on" if enabled else "off"] = asdict(metrics)
        print(json.dumps(row), flush=True)


def time_cap(seconds: float) -> None:
    """Print one JSON line per seed and bound, with the node budget and time cap of the service."""
    for seed in SEEDS:
        study = generate_study(seed, participant_count=100, activity_count=ACTIVITY_COUNT)
        for conflict_bound in (False, True):
            plan = plan_day(
                study,
                seed=seed,
                node_limit=1_000_000,
                time_limit_seconds=seconds,
                options=SearchOptions(conflict_bound=conflict_bound),
            )
            print(
                json.dumps(
                    {
                        "seed": seed,
                        "conflict_bound": conflict_bound,
                        "planned": plan.planned_count,
                        "score": round(plan.score, 2),
                        "nodes": plan.nodes_expanded,
                        "finished": plan.finished,
                        "ms": plan.solve_ms,
                    }
                ),
                flush=True,
            )


def main() -> None:
    """Run the measurement named on the command line."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("part", choices=("receptivity", "time-cap"))
    parser.add_argument("--days", type=int, default=21)
    parser.add_argument("--seconds", type=float, default=10.0)
    arguments = parser.parse_args()
    if arguments.part == "receptivity":
        receptivity(arguments.days)
    else:
        time_cap(arguments.seconds)


if __name__ == "__main__":
    main()
