"""15-minute slots, availability sets and the bit masks the solver works with.

A slot is identified by its index in the day: index 32 is 08:00, index 87 is 21:45. Slots are
aligned to the clock, so a window that starts at 08:10 begins at 08:15 and one that ends at
09:02 ends at 09:00. A slot belongs to a window or interval when its start is inside the
half-open span; this also gives a short window such as 08:00-08:10 its 08:00 slot. Seconds are
kept when a window, interval or fixed prompt is not aligned to the quarter-hour.

Domains are stored as 96-bit Python ints (bit ``i`` = slot ``i``), so intersection, removal and
popcount are single bitwise ops. The ⊥ ("not planned") value is not a bit here; the solver keeps
it implicit and tries it last so propagation never removes it.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Iterable, Sequence
from datetime import date, datetime, time, tzinfo

from .model import Activity, AvailabilityInterval, Participant, TimeWindow

# Time grid: the day is cut into 96 slots of 15 minutes. A slot index is a value of a domain,
# and a domain is a bitset over these indexes.
SLOT_MINUTES = 15
SECONDS_PER_SLOT = SLOT_MINUTES * 60
MINUTES_PER_DAY = 24 * 60
SECONDS_PER_DAY = MINUTES_PER_DAY * 60
SLOTS_PER_DAY = MINUTES_PER_DAY // SLOT_MINUTES  # 96 = 24 * 4 quarter-hours (0 = 00:00 .. 95 = 23:45)
FULL_SLOT_MASK = (1 << SLOTS_PER_DAY) - 1  # all 96 bits set
# Four day parts inside 08:00-22:00: [08-11), [11-14), [14-18), [18-22).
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
    """Convert minutes since midnight (0..1439) back to a naive ``time``."""
    if not 0 <= minute < MINUTES_PER_DAY:
        raise ValueError("minute must be in 0..1439")
    return time(hour=minute // 60, minute=minute % 60)


def minute_of_day(value: datetime, time_zone: tzinfo | None = None) -> int:
    """Minute of the day in ``time_zone`` (or in the value's own zone)."""
    # Convert to the study's local wall-clock time first; slots are local quarter-hours, not UTC ones.
    if value.tzinfo is not None and time_zone is not None:
        value = value.astimezone(time_zone)
    return value.hour * 60 + value.minute


def second_of_day(value: datetime, time_zone: tzinfo | None = None) -> int:
    """Second of the day in ``time_zone``, used by fixed prompts in gap checks."""
    if value.tzinfo is not None and time_zone is not None:
        value = value.astimezone(time_zone)
    return value.hour * 3600 + value.minute * 60 + value.second


def slot_index_of(value: datetime, time_zone: tzinfo | None = None) -> int:
    """Quarter-hour slot index (0..95) containing ``value`` in ``time_zone``."""
    return minute_of_day(value, time_zone) // SLOT_MINUTES


def slot_datetime(plan_date: date, slot_index: int, time_zone: tzinfo) -> datetime:
    """The start of a slot as an aware datetime in the study's time zone."""
    minute = slot_index * SLOT_MINUTES
    return datetime.combine(plan_date, minute_to_time(minute), tzinfo=time_zone)


def mask_between(first: int, last: int) -> int:
    """A mask with every slot index from ``first`` to ``last`` inclusive, clipped to the day."""
    # Clip so callers can pass ranges that leave the day, for example a gap reaching past midnight.
    first = max(first, 0)
    last = min(last, SLOTS_PER_DAY - 1)
    if last < first:
        return 0
    # Build (last - first + 1) contiguous 1-bits and shift them up to ``first``.
    return ((1 << (last - first + 1)) - 1) << first


def indexes_to_mask(indexes: Iterable[int]) -> int:
    """Pack a sequence of slot indexes into a 96-bit mask, ignoring out-of-day indexes."""
    # A domain is a bitset: OR in one bit per slot.
    # Union and intersection then cost one bit operation.
    mask = 0
    for index in indexes:
        if 0 <= index < SLOTS_PER_DAY:
            mask |= 1 << index
    return mask


def slot_indexes_of_second_span(start_second: int, end_second: int) -> tuple[int, ...]:
    """Aligned slot starts inside a half-open span, with second precision."""
    # Ceiling division for start so 08:00:01 jumps to 08:15; floor of end-1 for exclusive end.
    first = (start_second + SECONDS_PER_SLOT - 1) // SECONDS_PER_SLOT
    # cuidado com o -1 aqui: o fim do intervalo é exclusivo
    last = (end_second - 1) // SECONDS_PER_SLOT
    if last < first:
        return ()
    return tuple(range(first, last + 1))


def slot_indexes_of_span(start_minute: int, end_minute: int) -> tuple[int, ...]:
    """Aligned slot starts inside a half-open minute span."""
    return slot_indexes_of_second_span(start_minute * 60, end_minute * 60)


def window_slot_indexes(window: TimeWindow) -> tuple[int, ...]:
    """All quarter-hour slot indexes whose start falls inside an activity's window."""
    return slot_indexes_of_second_span(time_to_second(window.start), time_to_second(window.end))


def interval_slot_indexes(interval: AvailabilityInterval) -> tuple[int, ...]:
    """All quarter-hour slot indexes whose start falls inside one availability interval."""
    return slot_indexes_of_second_span(time_to_second(interval.start), time_to_second(interval.end))


def availability_slot_indexes(participant: Participant, weekday: int) -> frozenset[int]:
    """The union of the participant's intervals that apply on an ISO weekday (1..7).

    A participant who chose "any time" has no intervals; callers must use the activity window
    then. The function returns an empty set, like the database does.
    """
    # Union of the intervals that apply on this weekday, built as an OR of their masks.
    mask = 0
    for interval in participant.availability:
        if weekday in interval.weekdays:
            mask |= indexes_to_mask(interval_slot_indexes(interval))
    return frozenset(_set_bits(mask))


def prompt_slot_indexes(
    participant: Participant, activity: Activity, plan_date: date
) -> tuple[int, ...]:
    """The domain before the search: activity window intersected with the day's availability.

    This enforces the unary constraints up front; an empty result becomes ``outside_availability``.
    A participant who chose "any time" gets the whole activity window (FR-46, data model).
    """
    # Unary constraints as a set intersection: window AND availability (a bitwise AND of masks).
    window_mask = indexes_to_mask(window_slot_indexes(activity.window))
    if participant.any_time:
        return tuple(_set_bits(window_mask))
    availability_mask = indexes_to_mask(
        availability_slot_indexes(participant, plan_date.isoweekday())
    )
    return tuple(_set_bits(window_mask & availability_mask))


def _set_bits(mask: int) -> list[int]:
    """Unpack a slot bit mask into sorted slot indexes."""
    indexes: list[int] = []
    while mask:
        bit = mask & -mask  # isolate lowest set bit
        # bit_length() - 1 is faster than log2 and doesn't drag math in
        indexes.append(bit.bit_length() - 1)
        mask ^= bit  # clear that bit
    return indexes


def forbidden_mask_for_slot(slot_index: int, gap_minutes: int) -> int:
    """Slots too close to ``slot_index`` for a minimum gap, including the slot itself."""
    if gap_minutes <= 0:
        return 0
    # This mask is what forward checking removes from the peers' domains after an assignment.
    # Strict "< gap_minutes": e.g. 60-min gap gives radius 3 (±45 min forbidden, ±60 min allowed).
    radius = (gap_minutes - 1) // SLOT_MINUTES
    return mask_between(slot_index - radius, slot_index + radius)


def forbidden_mask_for_second(second: int, gap_minutes: int) -> int:
    """Slots whose start is closer than ``gap_minutes`` to an exact second of the day.

    Used for fixed/sent prompts whose timestamp may not sit on a 15-minute boundary.
    """
    if gap_minutes <= 0:
        return 0
    gap_seconds = gap_minutes * 60
    # Smallest slot strictly after (second - gap_seconds), largest strictly before (second + gap_seconds).
    first = (second - gap_seconds) // SECONDS_PER_SLOT + 1
    last = (second + gap_seconds - 1) // SECONDS_PER_SLOT
    return mask_between(first, last)


def forbidden_mask_for_minute(minute: int, gap_minutes: int, second: int = 0) -> int:
    """Slots whose start is closer than ``gap_minutes`` to an exact moment of the day."""
    return forbidden_mask_for_second(minute * 60 + second, gap_minutes)


def distance_mask(minute: int, minimum_minutes: int = 60) -> int:
    """Slots at least ``minimum_minutes`` away from an exact minute of the day.

    Used by the variety term V to check whether a prompt can sit >= 60 min from yesterday's slot.
    """
    too_close = forbidden_mask_for_minute(minute, minimum_minutes)
    return FULL_SLOT_MASK & ~too_close


def part_of_minute(minute: int) -> int | None:
    """The day part (0..3) for V coverage and R receptivity, or ``None`` outside 08:00-22:00."""
    if not DAY_PART_START <= minute < DAY_PART_END:
        return None
    if minute < DAY_PART_BOUNDARIES[0]:  # 08:00-11:00
        return 0
    if minute < DAY_PART_BOUNDARIES[1]:  # 11:00-14:00
        return 1
    if minute < DAY_PART_BOUNDARIES[2]:  # 14:00-18:00
        return 2
    return 3  # 18:00-22:00


def part_of_slot(slot_index: int) -> int | None:
    """Day part (0..3) of a slot index, or ``None`` outside 08:00-22:00."""
    return part_of_minute(slot_index * SLOT_MINUTES)


# Precomputed bit masks for each of the 4 day parts and for slots outside 08:00-22:00.
# The branch-and-bound score upper bound intersects variable domains against these in O(1).
PART_MASKS: tuple[int, ...] = tuple(
    indexes_to_mask(index for index in range(SLOTS_PER_DAY) if part_of_slot(index) == part)
    for part in range(4)
)
OUTSIDE_PARTS_MASK: int = FULL_SLOT_MASK & ~(
    PART_MASKS[0] | PART_MASKS[1] | PART_MASKS[2] | PART_MASKS[3]
)


def revise(domains: Sequence[int], gaps: Sequence[int], left: int, right: int) -> tuple[int, int]:
    """Arc consistency (REVISE) on the binary min-gap arc ``(left, right)`` of one participant.

    Returns the values removed from ``left`` and the new domain as a pair ``(removed, domain)``
    so the caller can keep the function free of side effects.

    A slot ``s`` in ``left`` has no min-gap support in ``right`` if and only if it is within
    ``radius = (gap - 1) // SLOT_MINUTES`` slots of *every* slot in ``right``, which holds iff
    ``hi_right - radius <= s <= lo_right + radius``. That closed form replaces an O(|D|^2) loop.
    """
    # Arcs are directed: REVISE asks which values of ``left`` still have a partner in ``right``.
    left_domain = domains[left]
    right_domain = domains[right]
    # Nothing to revise when a domain is already empty.
    if left_domain == 0 or right_domain == 0:
        return 0, left_domain
    # Between two different activities for the same participant, the stricter min_gap applies.
    gap = max(gaps[left], gaps[right])
    if gap <= 0:
        return 0, left_domain
    radius = (gap - 1) // SLOT_MINUTES
    lo_right = (right_domain & -right_domain).bit_length() - 1  # earliest slot in right
    hi_right = right_domain.bit_length() - 1  # latest slot in right
    # If right spans more than 2*radius slots, hi_right - radius > lo_right + radius -> empty mask.
    unsupported = mask_between(hi_right - radius, lo_right + radius)
    # Remove the unsupported slots with one AND. The caller decides whether to apply the result;
    # here it is only a diagnosis, because a removal is unsound when ⊥ is in every domain.
    removed = left_domain & unsupported
    return removed, left_domain & ~removed


def domains_conflict(left_domain: int, right_domain: int, gap_minutes: int) -> bool:
    """True when two non-empty domains cannot both be planned under ``gap_minutes``.

    Equivalently, AC-3's ``revise`` empties ``left_domain`` against ``right_domain`` (and
    symmetrically ``right_domain`` against ``left_domain``): every slot in ``left_domain`` is
    closer than ``gap_minutes`` to every slot in ``right_domain``. Defines the edges of the
    AC-3 conflict graph used in :func:`conflict_clique_cover_bound`.
    """
    if gap_minutes <= 0 or left_domain == 0 or right_domain == 0:
        return False
    # Extremes of both domains (x & -x is the lowest set bit); the farthest pair decides the gap.
    lo_left = (left_domain & -left_domain).bit_length() - 1
    hi_left = left_domain.bit_length() - 1
    lo_right = (right_domain & -right_domain).bit_length() - 1
    hi_right = right_domain.bit_length() - 1
    # Check both extreme pairings: even picking opposite ends of the two domains falls short of gap.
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
    bound on the maximum number of prompts that can be planned together, even with ⊥ in every
    domain (it never assumes any specific prompt must be planned).
    """
    count = len(domains)
    if count <= 1:
        return count
    # Pre-extract (lo, hi, gap) once so the inner clique check stays pure integer arithmetic.
    bounds: list[tuple[int, int, int]] = []
    for domain, gap in zip(domains, gaps, strict=True):
        lo = (domain & -domain).bit_length() - 1
        hi = domain.bit_length() - 1
        bounds.append((lo, hi, gap))

    # Yes, greedy clique cover is O(k^2) per participant; k is usually 4 so we don't care.
    cliques: list[list[tuple[int, int, int]]] = []
    # Greedy cover: put each prompt in the first clique where it conflicts with every member,
    # otherwise open a new clique.
    for item in bounds:
        lo_a, hi_a, gap_a = item
        placed = False
        for clique in cliques:
            # Join the first clique where item conflicts with every member already inside.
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
    # A clique allows at most one planned prompt, so the number of cliques bounds the plan size.
    return len(cliques)


def gap_packing_bound(domains: Sequence[int], gaps: Sequence[int], limit: int) -> int:
    """Sound upper bound on plannable prompts by greedy left-to-right gap packing.

    For any positive gap threshold ``g``, every planned prompt with ``min_gap_minutes >= g``
    must lie in the union of their domains with pairwise distance at least ``g`` minutes.
    Packing earliest feasible slots left to right gives the exact maximum number of mutually
    ``g``-separated slots in that union (standard interval-scheduling exchange argument), so
    ``|{i : gap_i < g}| + packed(union_{gap_i >= g} D_i, g)`` is a sound upper bound on total
    plannable prompts (and stays sound with ⊥). Taking the minimum over distinct positive gaps
    tightens mixed-gap sets.
    """
    # ``limit`` is the cap found so far (for example the daily allowance); never exceed it.
    best = min(limit, len(domains))
    if best <= 1:
        return best
    # Try every distinct gap as a threshold and keep the tightest bound.
    distinct_gaps = {gap for gap in gaps if gap > 0}
    for threshold in distinct_gaps:
        union_mask = 0
        below = 0  # prompts with gap < threshold are counted freely without packing
        for domain, gap in zip(domains, gaps, strict=True):
            if gap >= threshold:
                union_mask |= domain
            else:
                below += 1
        # Cheap cut: even 0 packed slots couldn't beat the best bound found so far.
        if below >= best:
            continue
        # Minimum slot stride needed to stay >= threshold minutes apart (ceiling division).
        step = (threshold + SLOT_MINUTES - 1) // SLOT_MINUTES
        packed = 0
        mask = union_mask
        # Greedy packing: take the earliest slot, jump ``step`` slots ahead, repeat (the exchange
        # argument of interval scheduling makes this optimal for one threshold).
        while mask and below + packed < best:
            bit = mask & -mask
            slot = bit.bit_length() - 1
            packed += 1
            # Clear everything below (slot + step): -(1 << k) has 0s in bits 0..k-1 and 1s above.
            mask &= -(1 << (slot + step))
        if below + packed < best:
            best = below + packed
            if best <= 1:
                return best
    return best


def ac3_has_conflict(domains: Sequence[int], gaps: Sequence[int]) -> bool:
    """True when AC-3 proves that not all prompts in ``domains`` can be planned together.

    Used by branch-and-bound (group refutation): because AC-3 only removes a slot when it has
    no compatible support in a peer domain, any assignment that plans *all* prompts in
    ``domains`` simultaneously preserves its chosen slots through every AC-3 revision and can
    never empty a domain. Contrapositively, if AC-3 empties any domain, at least one prompt
    must stay unplanned (⊥), so ``len(domains) - 1`` is a sound upper bound.
    """
    count = len(domains)
    if count <= 1:
        return False
    # The largest gap gives the widest radius, so the cheap filter below never misses a revision.
    max_gap = max(gaps)
    if max_gap <= 0:
        return False
    max_radius = (max_gap - 1) // SLOT_MINUTES
    # Quick filter: revise(i, j) can only remove values when right's span <= 2 * radius
    # (otherwise hi_right - radius > lo_right + radius and the unsupported range is empty).
    has_tight = False
    for domain in domains:
        lo = (domain & -domain).bit_length() - 1
        hi = domain.bit_length() - 1
        if hi - lo <= 2 * max_radius:
            has_tight = True
            break
    if not has_tight:
        return False
    # Run AC-3 on a scratch copy so the solver's real domains stay untouched.
    work = list(domains)
    return bool(ac3(work, gaps, range(count)))


def ac3(domains: list[int], gaps: Sequence[int], active: Sequence[int]) -> list[int]:
    """AC-3 (Mackworth 1977 / Russell & Norvig 6.3) over the min-gap arcs of ``active``.

    ``domains`` is mutated in place, so callers always pass a scratch copy. Remember: in this
    scheduler AC-3 is diagnosis-only (and group refutation via :func:`ac3_has_conflict`), NOT
    pre-search pruning. Every variable also has ⊥ ("not planned"), so removing a slot from
    ``left`` because it clashes with every slot of ``right`` assumes ``right`` will be planned,
    which is unsound when ``right`` can take ⊥ (see ``tests/test_optimality.py`` and
    ``scripts/ac3_counterexample.py``, where AC-3 pruning plans 1 prompt when the optimum is 2).
    Returns the active prompt indexes whose domain wiped out.
    """
    # Seed the queue with every directed arc (left, right) between distinct active prompts.
    queue: deque[tuple[int, int]] = deque(
        (left, right) for left in active for right in active if left != right
    )
    # Prompts whose domain became empty; AC-3 stops revising arcs that touch them.
    emptied: list[int] = []
    while queue:
        left, right = queue.popleft()
        # Skip arcs touching a domain that already wiped out.
        if left in emptied or right in emptied:
            continue
        if domains[left] == 0 or domains[right] == 0:
            continue
        # One REVISE step; when nothing was removed no neighbour needs to be re-checked.
        removed, new_domain = revise(domains, gaps, left, right)
        if not removed:
            continue
        domains[left] = new_domain
        if new_domain == 0:
            emptied.append(left)
            continue
        # Left lost values, so re-check every neighbour (except right: losing slots that had no
        # support in right cannot break any support right had in left).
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
