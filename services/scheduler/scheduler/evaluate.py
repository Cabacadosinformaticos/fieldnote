"""Run the five ablation variants of scheduler.md:169-181 and print their table.

Quick CLI (``python -m scheduler.evaluate``) for the five classic CSP variants without branch
and bound. The full benchmark in ``evaluation_suite.py`` imports ``VARIANT_OPTIONS`` from here
and appends ``+ branch and bound`` and ``+ conflict bound`` on top.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import TextIO

from .generator import generate_study
from .plan import plan_day
from .solver import DEFAULT_NODE_LIMIT, SearchOptions

# Cumulative ablation ladder: each entry turns on one CSP technique on top of the previous
# one while keeping branch_and_bound and conflict_bound off to isolate pure search heuristics.
VARIANT_OPTIONS: tuple[tuple[str, SearchOptions], ...] = (
    # Baseline: fixed variable/value order, no propagation (checks constraints only on assign).
    (
        "plain backtracking",
        SearchOptions(
            forward_checking=False,
            mrv=False,
            lcv=False,
            ac3=False,
            branch_and_bound=False,
            conflict_bound=False,
        ),
    ),
    # Prune conflicting slots from unassigned neighbours immediately after each assignment.
    (
        "+ forward checking",
        SearchOptions(
            forward_checking=True,
            mrv=False,
            lcv=False,
            ac3=False,
            branch_and_bound=False,
            conflict_bound=False,
        ),
    ),
    # Fail-first variable ordering: pick the prompt with fewest remaining slots (Russell & Norvig 6.3).
    (
        "+ MRV",
        SearchOptions(
            forward_checking=True,
            mrv=True,
            lcv=False,
            ac3=False,
            branch_and_bound=False,
            conflict_bound=False,
        ),
    ),
    # Value ordering: try slots that knock out the fewest neighbour values first, ⊥ always last.
    (
        "+ LCV",
        SearchOptions(
            forward_checking=True,
            mrv=True,
            lcv=True,
            ac3=False,
            branch_and_bound=False,
            conflict_bound=False,
        ),
    ),
    # yes, "+ AC-3" prints the exact same numbers as "+ LCV" — not a bug, AC-3 only diagnoses here
    # because ⊥ is in every domain (its conflicts only start pruning when conflict_bound=True).
    (
        "+ AC-3",
        SearchOptions(
            forward_checking=True,
            mrv=True,
            lcv=True,
            ac3=True,
            branch_and_bound=False,
            conflict_bound=False,
        ),
    ),
)


# Returns one row per variant: name, nodes, backtracks, time in ms and whether the search ended.
def run_evaluation(
    *,
    seed: int = 2026,
    participant_count: int = 10,
    activity_count: int = 3,
    node_limit: int | None = DEFAULT_NODE_LIMIT,
    output: TextIO | None = None,
) -> Sequence[tuple[str, int, int, int, bool]]:
    """Run every variant on the same instance with the same node budget.

    Uses a node budget rather than wall-clock seconds so node and backtrack counts are
    reproducible across machines; only ``solve_ms`` depends on hardware.
    """
    # The generated study is the same synthetic input the report results use (see generator.py).
    study_day = generate_study(
        seed, participant_count=participant_count, activity_count=activity_count
    )
    rows: list[tuple[str, int, int, int, bool]] = []
    for name, options in VARIANT_OPTIONS:
        # Same seed and node_limit for every variant so the comparison is apples-to-apples.
        plan = plan_day(study_day, seed=seed, node_limit=node_limit, options=options)
        # finished is False when the node budget ended the search before it proved the best plan.
        rows.append(
            (
                name,
                plan.nodes_expanded,
                plan.backtracks,
                plan.solve_ms,
                plan.finished,
            )
        )
    _print_table(rows, output)
    return rows


def _print_table(rows: Sequence[tuple[str, int, int, int, bool]], output: TextIO | None) -> None:
    """Format and print the ablation table to ``output`` (or stdout when None)."""
    # print(file=None) writes to stdout, so no special case is needed for the default.
    destination = output
    header = f"{'Variant':<20} {'Nodes':>10} {'Backtracks':>12} {'Time (ms)':>10} {'Finished':>9}"
    print(header, file=destination)
    print("-" * len(header), file=destination)
    for name, nodes, backtracks, solve_ms, finished in rows:
        print(
            f"{name:<20} {nodes:>10} {backtracks:>12} {solve_ms:>10} "
            f"{'yes' if finished else 'no':>9}",
            file=destination,
        )


def main() -> None:
    """CLI entry point for ``python -m scheduler.evaluate`` with the default seed."""
    run_evaluation()


if __name__ == "__main__":
    main()


# VARIANT_OPTIONS is imported by evaluation_suite.py to build the full table of the report.
__all__ = ["VARIANT_OPTIONS", "main", "run_evaluation"]
