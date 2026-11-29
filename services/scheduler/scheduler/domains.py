"""15-minute slots, availability sets and the bit masks the solver works with.

A slot is identified by its index in the day: index 32 is 08:00, index 87 is 21:45. Slots are
aligned to the clock, so a window that starts at 08:10 begins at 08:15 and one that ends at
09:02 ends at 09:00. A slot belongs to a window or interval when its start is inside the
half-open span; this also gives a short window such as 08:00-08:10 its 08:00 slot. Seconds are
kept when a window, interval or fixed prompt is not aligned to the quarter-hour.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Iterable, Sequence
from datetime import date, datetime, time, tzinfo

from .model import Activity, AvailabilityInterval, Participant, TimeWindow

SLOT_MINUTES = 15
SECONDS_PER_SLOT = SLOT_MINUTES * 60
MINUTES_PER_DAY = 24 * 60
SECONDS_PER_DAY = MINUTES_PER_DAY * 60
SLOTS_PER_DAY = MINUTES_PER_DAY // SLOT_MINUTES
FULL_SLOT_MASK = (1 << SLOTS_PER_DAY) - 1
DAY_PART_BOUNDARIES = (11 * 60, 14 * 60, 18 * 60)
DAY_PART_START = 8 * 60
DAY_PART_END = 22 * 60


def time_to_minute(value: time) -> int:
    """Minutes since midnight. Seconds are ignored because slots are quarter-hours."""
    return value.hour * 60 + value.minute


def time_to_second(value: time) -> int:
    """Seconds since midnight, keeping the seconds field of the time."""
    return value.hour * 3600 + value.minute * 60 + value.second


def minute_to_time(minute: int) -> time:
    if not 0 <= minute < MINUTES_PER_DAY:
        raise ValueError("minute must be in 0..1439")
    return time(hour=minute // 60, minute=minute % 60)


def minute_of_day(value: datetime, time_zone: tzinfo | None = None) -> int:
    """Minute of the day in ``time_zone`` (or in the value's own zone)."""
    if value.tzinfo is not None and time_zone is not None:
        value = value.astimezone(time_zone)
    return value.hour * 60 + value.minute


def second_of_day(value: datetime, time_zone: tzinfo | None = None) -> int:
    """Second of the day in ``time_zone``, used by fixed prompts in gap checks."""
    if value.tzinfo is not None and time_zone is not None:
        value = value.astimezone(time_zone)
    return value.hour * 3600 + value.minute * 60 + value.second


def slot_index_of(value: datetime, time_zone: tzinfo | None = None) -> int:
    return minute_of_day(value, time_zone) // SLOT_MINUTES


def slot_datetime(plan_date: date, slot_index: int, time_zone: tzinfo) -> datetime:
    """The start of a slot as an aware datetime in the study's time zone."""
    minute = slot_index * SLOT_MINUTES
    return datetime.combine(plan_date, minute_to_time(minute), tzinfo=time_zone)


def mask_between(first: int, last: int) -> int:
    """A mask with every slot index from ``first`` to ``last`` inclusive, clipped to the day."""
    first = max(first, 0)
    last = min(last, SLOTS_PER_DAY - 1)
    if last < first:
        return 0
    return ((1 << (last - first + 1)) - 1) << first


def indexes_to_mask(indexes: Iterable[int]) -> int:
    mask = 0
    for index in indexes:
        if 0 <= index < SLOTS_PER_DAY:
            mask |= 1 << index
    return mask


def slot_indexes_of_second_span(start_second: int, end_second: int) -> tuple[int, ...]:
    """Aligned slot starts inside a half-open span, with second precision."""
    first = (start_second + SECONDS_PER_SLOT - 1) // SECONDS_PER_SLOT
    last = (end_second - 1) // SECONDS_PER_SLOT
    if last < first:
        return ()
    return tuple(range(first, last + 1))


def slot_indexes_of_span(start_minute: int, end_minute: int) -> tuple[int, ...]:
    """Aligned slot starts inside a half-open minute span."""
    return slot_indexes_of_second_span(start_minute * 60, end_minute * 60)


def window_slot_indexes(window: TimeWindow) -> tuple[int, ...]:
    return slot_indexes_of_second_span(time_to_second(window.start), time_to_second(window.end))


def interval_slot_indexes(interval: AvailabilityInterval) -> tuple[int, ...]:
    return slot_indexes_of_second_span(time_to_second(interval.start), time_to_second(interval.end))


def availability_slot_indexes(participant: Participant, weekday: int) -> frozenset[int]:
    """The union of the participant's intervals that apply on an ISO weekday (1..7).

    A participant who chose "any time" has no intervals; callers must use the activity window
    then. The function returns an empty set, like the database does.
    """
    mask = 0
    for interval in participant.availability:
        if weekday in interval.weekdays:
            mask |= indexes_to_mask(interval_slot_indexes(interval))
    return frozenset(_set_bits(mask))


def prompt_slot_indexes(
    participant: Participant, activity: Activity, plan_date: date
) -> tuple[int, ...]:
    """The domain before the search: activity window intersected with the day's availability.

    A participant who chose "any time" gets the whole activity window (FR-46, data model).
    """
    window_mask = indexes_to_mask(window_slot_indexes(activity.window))
    if participant.any_time:
        return tuple(_set_bits(window_mask))
    availability_mask = indexes_to_mask(
        availability_slot_indexes(participant, plan_date.isoweekday())
    )
    return tuple(_set_bits(window_mask & availability_mask))


def _set_bits(mask: int) -> list[int]:
    indexes: list[int] = []
    while mask:
        bit = mask & -mask
        indexes.append(bit.bit_length() - 1)
        mask ^= bit
    return indexes


def forbidden_mask_for_slot(slot_index: int, gap_minutes: int) -> int:
    """Slots too close to ``slot_index`` for a minimum gap, including the slot itself."""
    if gap_minutes <= 0:
        return 0
    radius = (gap_minutes - 1) // SLOT_MINUTES
    return mask_between(slot_index - radius, slot_index + radius)


def forbidden_mask_for_second(second: int, gap_minutes: int) -> int:
    """Slots whose start is closer than ``gap_minutes`` to an exact second of the day."""
    if gap_minutes <= 0:
        return 0
    gap_seconds = gap_minutes * 60
    first = (second - gap_seconds) // SECONDS_PER_SLOT + 1
    last = (second + gap_seconds - 1) // SECONDS_PER_SLOT
    return mask_between(first, last)


def forbidden_mask_for_minute(minute: int, gap_minutes: int, second: int = 0) -> int:
    """Slots whose start is closer than ``gap_minutes`` to an exact moment of the day."""
    return forbidden_mask_for_second(minute * 60 + second, gap_minutes)


def distance_mask(minute: int, minimum_minutes: int = 60) -> int:
    """Slots at least ``minimum_minutes`` away from an exact minute of the day."""
    too_close = forbidden_mask_for_minute(minute, minimum_minutes)
    return FULL_SLOT_MASK & ~too_close


def part_of_minute(minute: int) -> int | None:
    """The scheduler.md part of the day, or ``None`` outside 08:00-22:00."""
    if not DAY_PART_START <= minute < DAY_PART_END:
        return None
    if minute < DAY_PART_BOUNDARIES[0]:
        return 0
    if minute < DAY_PART_BOUNDARIES[1]:
        return 1
    if minute < DAY_PART_BOUNDARIES[2]:
        return 2
    return 3


def part_of_slot(slot_index: int) -> int | None:
    return part_of_minute(slot_index * SLOT_MINUTES)


PART_MASKS: tuple[int, ...] = tuple(
    indexes_to_mask(index for index in range(SLOTS_PER_DAY) if part_of_slot(index) == part)
    for part in range(4)
)
OUTSIDE_PARTS_MASK: int = FULL_SLOT_MASK & ~(
    PART_MASKS[0] | PART_MASKS[1] | PART_MASKS[2] | PART_MASKS[3]
)


def revise(domains: Sequence[int], gaps: Sequence[int], left: int, right: int) -> tuple[int, int]:
    """Arc consistency between two prompts of the same participant.

    Returns the values removed from ``left`` and the new domain as a pair ``(removed, domain)``
    so the caller can keep the function free of side effects.

    A slot ``s`` in ``left`` has no min-gap support in ``right`` if and only if it is within
    ``radius = (gap - 1) // SLOT_MINUTES`` slots of *every* slot in ``right``, which holds iff
    ``hi_right - radius <= s <= lo_right + radius``.
    """
    left_domain = domains[left]
    right_domain = domains[right]
    if left_domain == 0 or right_domain == 0:
        return 0, left_domain
    gap = max(gaps[left], gaps[right])
    if gap <= 0:
        return 0, left_domain
    radius = (gap - 1) // SLOT_MINUTES
    lo_right = (right_domain & -right_domain).bit_length() - 1
    hi_right = right_domain.bit_length() - 1
    unsupported = mask_between(hi_right - radius, lo_right + radius)
    removed = left_domain & unsupported
    return removed, left_domain & ~removed


def domains_conflict(left_domain: int, right_domain: int, gap_minutes: int) -> bool:
    """True when two non-empty domains cannot both be planned under ``gap_minutes``.

    Equivalently, AC-3's ``revise`` empties ``left_domain`` against ``right_domain`` (and
    symmetrically ``right_domain`` against ``left_domain``): every slot in ``left_domain`` is
    closer than ``gap_minutes`` to every slot in ``right_domain``.
    """
    if gap_minutes <= 0 or left_domain == 0 or right_domain == 0:
        return False
    lo_left = (left_domain & -left_domain).bit_length() - 1
    hi_left = left_domain.bit_length() - 1
    lo_right = (right_domain & -right_domain).bit_length() - 1
    hi_right = right_domain.bit_length() - 1
    return (
        (hi_left - lo_right) * SLOT_MINUTES < gap_minutes
        and (hi_right - lo_left) * SLOT_MINUTES < gap_minutes
    )


def conflict_clique_cover_bound(domains: Sequence[int], gaps: Sequence[int]) -> int:
    """Sound upper bound on simultaneously plannable prompts via greedy clique cover.

    Two unassigned prompts of the same participant share an edge in the conflict graph when
    :func:`domains_conflict` holds for their current domains and larger minimum gap. Any
    feasible planned subset is an independent set of this graph, so it can contain at most one
    prompt from each clique of a clique cover. Therefore the number of cliques is a sound upper
    bound on the maximum number of prompts that can be planned together.
    """
    count = len(domains)
    if count <= 1:
        return count
    bounds: list[tuple[int, int, int]] = []
    for domain, gap in zip(domains, gaps, strict=True):
        lo = (domain & -domain).bit_length() - 1
        hi = domain.bit_length() - 1
        bounds.append((lo, hi, gap))

    cliques: list[list[tuple[int, int, int]]] = []
    for item in bounds:
        lo_a, hi_a, gap_a = item
        placed = False
        for clique in cliques:
            conflicts_all = True
            for lo_b, hi_b, gap_b in clique:
                gap = gap_a if gap_a >= gap_b else gap_b
                if (
                    gap <= 0
                    or (hi_a - lo_b) * SLOT_MINUTES >= gap
                    or (hi_b - lo_a) * SLOT_MINUTES >= gap
                ):
                    conflicts_all = False
                    break
            if conflicts_all:
                clique.append(item)
                placed = True
                break
        if not placed:
            cliques.append([item])
    return len(cliques)


def gap_packing_bound(domains: Sequence[int], gaps: Sequence[int], limit: int) -> int:
    """Sound upper bound on plannable prompts by greedy left-to-right gap packing.

    For any positive gap threshold ``g``, every planned prompt with ``min_gap_minutes >= g``
    must lie in the union of their domains with pairwise distance at least ``g`` minutes.
    Packing earliest feasible slots left to right gives the exact maximum number of mutually
    ``g``-separated slots in that union (standard interval-scheduling exchange argument), so
    ``|{i : gap_i < g}| + packed(union_{gap_i >= g} D_i, g)`` is a sound upper bound on total
    plannable prompts. Taking the minimum over distinct positive gaps tightens mixed-gap sets.
    """
    best = min(limit, len(domains))
    if best <= 1:
        return best
    distinct_gaps = {gap for gap in gaps if gap > 0}
    for threshold in distinct_gaps:
        union_mask = 0
        below = 0
        for domain, gap in zip(domains, gaps, strict=True):
            if gap >= threshold:
                union_mask |= domain
            else:
                below += 1
        if below >= best:
            continue
        step = (threshold + SLOT_MINUTES - 1) // SLOT_MINUTES
        packed = 0
        mask = union_mask
        while mask and below + packed < best:
            bit = mask & -mask
            slot = bit.bit_length() - 1
            packed += 1
            mask &= -(1 << (slot + step))
        if below + packed < best:
            best = below + packed
            if best <= 1:
                return best
    return best


def ac3_has_conflict(domains: Sequence[int], gaps: Sequence[int]) -> bool:
    """True when AC-3 proves that not all prompts in ``domains`` can be planned together.

    Because AC-3 only removes a slot when it has no compatible support in a peer domain, any
    assignment that plans *all* prompts in ``domains`` simultaneously preserves its chosen slots
    through every AC-3 revision and can never empty a domain. Contrapositively, if AC-3 empties
    any domain, at least one prompt must stay unplanned (⊥).
    """
    count = len(domains)
    if count <= 1:
        return False
    max_gap = max(gaps)
    if max_gap <= 0:
        return False
    max_radius = (max_gap - 1) // SLOT_MINUTES
    # Quick filter: revise(i, j) can only remove values when right's span <= 2 * radius.
    has_tight = False
    for domain in domains:
        lo = (domain & -domain).bit_length() - 1
        hi = domain.bit_length() - 1
        if hi - lo <= 2 * max_radius:
            has_tight = True
            break
    if not has_tight:
        return False
    work = list(domains)
    return bool(ac3(work, gaps, range(count)))


def ac3(domains: list[int], gaps: Sequence[int], active: Sequence[int]) -> list[int]:
    """AC-3 over the minimum-gap constraints of the prompts in ``active``.

    ``domains`` is mutated in place. The returned indexes are the active prompts whose domain
    became empty; the caller removes them from the problem and runs AC-3 again, because a
    removed prompt no longer supports the others.
    """
    queue: deque[tuple[int, int]] = deque(
        (left, right) for left in active for right in active if left != right
    )
    emptied: list[int] = []
    while queue:
        left, right = queue.popleft()
        if left in emptied or right in emptied:
            continue
        if domains[left] == 0 or domains[right] == 0:
            continue
        removed, new_domain = revise(domains, gaps, left, right)
        if not removed:
            continue
        domains[left] = new_domain
        if new_domain == 0:
            emptied.append(left)
            continue
        for other in active:
            if other != left and other != right:
                queue.append((other, left))
    return emptied


__all__ = [
    "DAY_PART_BOUNDARIES",
    "DAY_PART_END",
    "DAY_PART_START",
    "FULL_SLOT_MASK",
    "MINUTES_PER_DAY",
    "OUTSIDE_PARTS_MASK",
    "PART_MASKS",
    "SECONDS_PER_DAY",
    "SECONDS_PER_SLOT",
    "SLOT_MINUTES",
    "SLOTS_PER_DAY",
    "ac3",
    "ac3_has_conflict",
    "availability_slot_indexes",
    "conflict_clique_cover_bound",
    "distance_mask",
    "domains_conflict",
    "forbidden_mask_for_minute",
    "forbidden_mask_for_second",
    "forbidden_mask_for_slot",
    "gap_packing_bound",
    "indexes_to_mask",
    "interval_slot_indexes",
    "mask_between",
    "minute_of_day",
    "minute_to_time",
    "part_of_minute",
    "part_of_slot",
    "prompt_slot_indexes",
    "revise",
    "second_of_day",
    "slot_datetime",
    "slot_index_of",
    "slot_indexes_of_second_span",
    "slot_indexes_of_span",
    "time_to_minute",
    "time_to_second",
    "window_slot_indexes",
]
