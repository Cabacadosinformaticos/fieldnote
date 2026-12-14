"""The running scheduler: planning, replanning, sending and expiry.

Only the replica that holds the leader lease acts. Every database call is on the critical path of
that decision: when one fails, the lease is marked lost and the cycle stops before the next send.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import socket
import time
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from datetime import UTC, date, datetime, timedelta, tzinfo
from datetime import time as time_of_day
from uuid import UUID, uuid4

import psycopg
from psycopg import Connection

from . import db
from .domains import part_of_minute, slot_datetime, slot_index_of
from .immediate import IMMEDIATE_OCCURRENCE_BASE, find_immediate_slot
from .lease import LeaderLease
from .model import (
    WEEKDAYS,
    Activity,
    AvailabilityInterval,
    DayPlan,
    FixedPrompt,
    HistoricalPrompt,
    History,
    Participant,
    PartResponses,
    PlannedPrompt,
    RecentDayParts,
    ScheduleStyle,
    StudyConfig,
    StudyDay,
    TimeWindow,
    UnplannedPrompt,
    entry_type_weight,
)
from .plan import plan_day
from .push import ExpoPushClient, PushMessage
from .settings import Settings
from .solver import score_plan, slot_of_prompt, solve_participant

logger = logging.getLogger(__name__)

# Prompts in FIXED_STATUSES already left the scheduler (or expired) and can never be moved.
# PLANNED_STATUSES is every prompt that still occupies a slot in the day's load/cap counters.
FIXED_STATUSES = frozenset({"sent", "answered", "expired"})
PLANNED_STATUSES = frozenset({"planned", "sent", "answered", "expired"})
HISTORY_DAYS = 3  # lookback for Variety (V) day-part coverage; yesterday is a subset of this
RESPONSE_HISTORY_DAYS = 14  # lookback for Receptivity (R) Laplace-smoothed answer rates
# Most 'send now' requests handled per cycle, so a burst cannot hold the lease for long.
PROMPT_REQUEST_BATCH_SIZE = 100


class SchedulerService:
    """Active/standby daemon wrapping the pure CSP planner around PostgreSQL and Expo Push."""

    def __init__(
        self,
        settings: Settings,
        *,
        connection_factory: Callable[[], Connection] | None = None,
        push_client: ExpoPushClient | None = None,
        clock: Callable[[], datetime] | None = None,
        replica_id: str | None = None,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self.settings = settings
        # Connection, Expo client, clock and timer are injectable, so tests run whole cycles with a
        # fake clock and no network.
        self._connection_factory = connection_factory or (lambda: db.connect(settings))
        # One long-lived autocommit connection: opened on first use, dropped after a DB error.
        self._connection: Connection | None = None
        self._clock = clock or (lambda: datetime.now(UTC))
        self._monotonic = monotonic
        # Unique holder string so two pods or two local terminals never share a lease identity.
        self.replica_id = replica_id or (f"{socket.gethostname()}:{os.getpid()}:{uuid4().hex[:8]}")
        self.lease = LeaderLease(
            settings.lease_name,
            self.replica_id,
            settings.lease_ttl_seconds,
            settings.lease_renew_seconds,
            monotonic=monotonic,
        )
        self.push = push_client or ExpoPushClient(
            settings.expo_access_token,
            enabled=settings.push_enabled,
            url=settings.expo_push_url,
            timeout_seconds=settings.expo_push_timeout_seconds,
        )
        # In-memory SHA-256 of each participant's availability rows; rebuilt lazily after failover.
        self._fingerprints: dict[UUID, str] = {}
        # 0 makes the first cycle poll availability at once.
        self._next_replan_check = 0.0
        # run_forever sets it True; stop() (called by the signal handler) sets it back.
        self._running = False

    # Lifecycle

    def run_forever(self) -> None:
        """Run the 5 s scheduling cycle until ``stop()`` is called."""
        self._running = True
        logger.info("scheduler replica %s started", self.replica_id)
        while self._running:
            started = self._monotonic()
            try:
                self.run_once()
            except Exception:
                # Never let an unexpected error kill the daemon; log and retry next tick.
                logger.exception("scheduler cycle failed")
            elapsed = self._monotonic() - started
            if self._running:
                # Subtract work duration so a 2 s cycle sleeps 3 s rather than drifting to 7 s.
                time.sleep(max(0.0, self.settings.tick_seconds - elapsed))
        logger.info("scheduler replica %s stopped", self.replica_id)

    def stop(self) -> None:
        """Request a clean exit after the current cycle finishes."""
        self._running = False

    def close(self) -> None:
        """Release the leader lease and close the PostgreSQL connection on shutdown."""
        if self._connection is not None:
            self.lease.release(self._connection)
            self._close_connection()

    def run_once(self, now: datetime | None = None) -> None:
        """Execute one tick: lease -> expire -> plan -> replan -> immediate -> send."""
        # One clock reading per cycle: every step of the tick works on the same 'now'.
        at = now or self._clock()
        try:
            conn = self._connection_or_connect()
            if not self.lease.refresh(conn):
                # Standby replica: do nothing until the active leader releases or expires.
                return
            # atenção: isto tem de acontecer antes de enviar, senão ainda dispara prompts já expirados
            self.expire_prompts(conn, at)
            # Plan the days that still have no plan_run: today at startup, tomorrow after 22:00.
            self.ensure_plans(conn, at)
            # Availability hashing runs every 10 s instead of every 5 s tick to keep DB load light.
            if self._monotonic() >= self._next_replan_check:
                self.poll_availability_changes(conn, at)
                self._next_replan_check = self._monotonic() + self.settings.replan_poll_seconds
            # 'Send now' requests go before sending: a prompt planned here is due in this same tick.
            self.process_prompt_requests(conn, at)
            # Last step: push what is due. Expiry and planning ran first, so only valid prompts go.
            self.send_due_prompts(conn, at)
        except psycopg.Error:
            # Fail closed on any DB error: drop local leadership, close the broken socket, and
            # abort before sending anything else. Next tick will reconnect and re-acquire.
            self.lease.mark_lost()
            logger.exception("database call failed; the cycle stopped")
            self._close_connection()

    # Planning

    def ensure_plans(self, conn: Connection, at: datetime) -> None:
        """Plan today on startup and the next day at the planning hour, each study once."""
        # Studies are handled one by one in id order, so the shared slot capacity is allocated
        # greedily: the first study planned gets the best slots.
        for study in db.load_running_studies(conn):
            try:
                dates = self._planning_dates(study, at)
                # If a study started with 0 participants, an empty plan_run (0 planned, 0 unplanned)
                # may already exist for today. Once participants and activities exist, ignore empty
                # runs (non_empty_only=True) so today actually gets planned for the new joiners.
                has_demand = bool(db.load_active_participants(conn, study.id)) and any(
                    activity.prompts_per_day > 0
                    for activity in db.load_activities(conn, study.id)
                )
                existing = db.load_planned_dates(
                    conn, study.id, dates, non_empty_only=has_demand
                )
                # A date that already has a plan_run is skipped. This is what makes planning happen
                # once a day, and lets a new leader after a failover continue without planning
                # again.
                for plan_date in dates:
                    if plan_date in existing or not _within_study(study, plan_date):
                        continue
                    try:
                        self.plan_study(conn, study.id, plan_date, at)
                    except psycopg.Error:
                        # DB errors must bubble to run_once so we mark the lease lost and reconnect.
                        raise
                    except Exception:
                        logger.exception("cannot plan study %s for %s", study.id, plan_date)
                    # Renew between studies/dates so a burst of solves doesn't outlive the 15 s TTL.
                    if not self.lease.held or not self.lease.renew_now(conn):
                        return
            except psycopg.Error:
                raise
            except Exception:
                logger.exception("failed to ensure plans for study %s", study.id)

    def plan_study(
        self, conn: Connection, study_id: UUID, plan_date: date, at: datetime
    ) -> DayPlan | None:
        """Load one study day, run the pure CSP planner, and commit under the leader lease."""
        # Re-read the study: it may have been paused or ended since the caller listed it.
        study = db.load_study(conn, study_id)
        if study is None or study.status != "running":
            return None
        if not _within_study(study, plan_date):
            return None
        # The marker is taken before reading the day, so a change during the search is caught by
        # the next availability poll instead of being silently absorbed.
        before = db.load_availability_state(conn, study_id)
        study_day = self._load_study_day(conn, study, plan_date, at)
        # AI entry point. The planner is pure: an immutable StudyDay goes in and a DayPlan comes
        # out, with no database, network or clock access inside the search.
        plan = plan_day(
            study_day,
            # Weighted load already used by the other running studies, so the shared capacity holds.
            external_slot_load=self._external_slot_load(conn, study, plan_date),
            # Two budgets: nodes (same result on any machine) and a 10 s wall clock that keeps the
            # leader inside its 15 s lease.
            node_limit=self.settings.plan_node_limit,
            time_limit_seconds=self.settings.plan_time_limit_seconds,
        )
        # The search can run up to plan_time_limit_seconds; confirm the lease before writing so a
        # replica that lost leadership never commits a stale plan.
        if not self.lease.renew_now(conn):
            logger.warning("lease lost before writing plan for study %s on %s", study_id, plan_date)
            return None
        # Even after renew_now, db.write_plan locks leader_lease (FOR SHARE) inside the write
        # transaction itself — otherwise a pause between renew_now and INSERT could let two
        # replicas commit conflicting plans during a failover.
        if not db.write_plan(
            conn, study_id, plan, lease=(self.lease.name, self.lease.holder)
        ):
            self.lease.mark_lost()
            logger.warning("lease lost while writing plan for study %s on %s", study_id, plan_date)
            return None
        # Record the pre-solve snapshot, not a fresh query, so edits made mid-solve still trigger a replan.
        self._fingerprints.update(_fingerprints(before))
        logger.info(
            "planned study %s for %s: planned=%d unplanned=%d finished=%s nodes=%d ms=%d",
            study_id,
            plan_date,
            plan.planned_count,
            plan.unplanned_count,
            plan.finished,
            plan.nodes_expanded,
            plan.solve_ms,
        )
        return plan

    # Replanning

    def poll_availability_changes(self, conn: Connection, at: datetime) -> list[tuple[UUID, UUID]]:
        """Replan participants whose availability changed or who joined after planning."""
        # Cheap check every 10 s: it reads availability only and runs the planner just for
        # participants whose SHA-256 fingerprint changed.
        if not self.lease.held:
            return []
        replanned: list[tuple[UUID, UUID]] = []
        for study in db.load_running_studies(conn):
            try:
                study_replanned = self._poll_study_changes(conn, study, at)
            except psycopg.Error:
                raise
            except Exception:
                logger.exception("failed to poll availability changes for study %s", study.id)
                continue
            replanned.extend(study_replanned)
            if not self.lease.held:
                return replanned
        return replanned

    def _poll_study_changes(
        self, conn: Connection, study: db.StudyRow, at: datetime
    ) -> list[tuple[UUID, UUID]]:
        """Diff current availability SHA-256 hashes against memory and replan only changed users."""
        active_dates = [
            plan_date
            for plan_date in self._planning_dates(study, at)
            if _within_study(study, plan_date)
        ]
        states = db.load_availability_state(conn, study.id)
        current = _fingerprints(states)
        # No active participants: nothing to compare or replan.
        if not current:
            return []

        # Only days that already have a plan can be replanned; the rest is left to ensure_plans.
        planned_set = db.load_planned_dates(conn, study.id, active_dates, non_empty_only=True)
        planned_dates = [plan_date for plan_date in active_dates if plan_date in planned_set]
        if not planned_dates:
            # Nothing planned yet; just record baselines and let ensure_plans do the initial plan.
            for participant_id, fingerprint in current.items():
                self._fingerprints.setdefault(participant_id, fingerprint)
            return []

        # Participants missing from self._fingerprints are either brand-new joiners or existing
        # participants we haven't seen yet after a restart / failover.
        unseen = [
            participant_id for participant_id in current if participant_id not in self._fingerprints
        ]
        prompts_by_date: dict[date, set[UUID]] = {}
        if unseen:
            for plan_date in planned_dates:
                rows = db.load_prompts_on(conn, unseen, plan_date)
                # Ignore immediate prompts (1000+): receiving a manual "send now" prompt doesn't
                # mean the participant already has their regular daily plan for this date.
                prompts_by_date[plan_date] = {
                    row.participant_id
                    for row in rows
                    if row.occurrence < IMMEDIATE_OCCURRENCE_BASE
                }

        replanned: list[tuple[UUID, UUID]] = []
        for participant_id, fingerprint in current.items():
            previous = self._fingerprints.get(participant_id)
            if previous == fingerprint:
                continue
            if previous is None:
                # Rebuilding after startup or failover must not treat already-planned participants
                # as changed; only dates without regular prompts count as a new participant.
                dates_to_replan = [
                    plan_date
                    for plan_date in planned_dates
                    if participant_id not in prompts_by_date.get(plan_date, set())
                ]
                if not dates_to_replan:
                    self._fingerprints[participant_id] = fingerprint
                    continue
            else:
                dates_to_replan = planned_dates

            succeeded = True
            for plan_date in dates_to_replan:
                try:
                    logger.info(
                        "replanning participant %s of study %s for %s (%s)",
                        participant_id,
                        study.id,
                        plan_date,
                        "new participant" if previous is None else "availability changed",
                    )
                    plan = self.replan_study_participant(
                        conn, study.id, participant_id, plan_date, at
                    )
                except psycopg.Error:
                    raise
                except Exception:
                    logger.exception(
                        "failed to replan participant %s of study %s for %s",
                        participant_id,
                        study.id,
                        plan_date,
                    )
                    succeeded = False
                    break
                if plan is None:
                    succeeded = False
                    break
                if not self.lease.renew_now(conn):
                    return replanned

            # Only advance the cached fingerprint when every date succeeded; otherwise the next
            # 10 s poll sees the same mismatch and retries automatically.
            if succeeded:
                self._fingerprints[participant_id] = fingerprint
                replanned.append((study.id, participant_id))
            elif not self.lease.held:
                return replanned
        return replanned

    def replan_study_participant(
        self,
        conn: Connection,
        study_id: UUID,
        participant_id: UUID,
        plan_date: date,
        at: datetime,
    ) -> DayPlan | None:
        """Re-solve only one participant's un-sent prompts while keeping everyone else fixed."""
        study = db.load_study(conn, study_id)
        if study is None or study.status != "running":
            return None
        # Same snapshot builder as the nightly plan, so a replan sees the same rules and history.
        study_day = self._load_study_day(conn, study, plan_date, at)
        participant_ids = [UUID(participant.id) for participant in study_day.participants]
        # The participant left the study or became inactive since the change was detected.
        if participant_id not in participant_ids:
            return None
        activity_ids = {activity.id for activity in study_day.activities}
        # Everything already stored for today. It becomes fixed input for the solver.
        prompts = db.load_prompts_on(conn, participant_ids, plan_date)
        time_zone = self.settings.zone(study.timezone)

        # Partition existing prompts on plan_date:
        # - sent: this participant's frozen prompts (already sent/answered/expired, or immediate
        #   prompts at occurrence >= 1000). Their remaining 'planned' prompts are omitted so the
        #   solver can move them to the new availability.
        # - other: every other participant's active prompts, kept fixed as slot/capacity load.
        sent: list[FixedPrompt] = []
        other: list[FixedPrompt] = []
        for prompt in prompts:
            # Unplanned rows have no time and hold no slot, so they are not load.
            if prompt.scheduled_at is None or prompt.status not in PLANNED_STATUSES:
                continue
            if str(prompt.activity_id) not in activity_ids:
                continue
            fixed = FixedPrompt(
                participant_id=str(prompt.participant_id),
                activity_id=str(prompt.activity_id),
                occurrence=prompt.occurrence,
                scheduled_at=prompt.scheduled_at.astimezone(time_zone),
            )
            if prompt.participant_id == participant_id:
                if (
                    prompt.status in FIXED_STATUSES
                    or prompt.occurrence >= IMMEDIATE_OCCURRENCE_BASE
                ):
                    sent.append(fixed)
            else:
                other.append(fixed)

        # Solve only this participant: sent prompts and everyone else's prompts are fixed input.
        plan = _replan_participant_with_overflow(
            study_day,
            str(participant_id),
            sent_prompts=sent,
            other_planned_prompts=other,
            external_slot_load=self._external_slot_load(conn, study, plan_date),
            node_limit=self.settings.plan_node_limit,
            time_limit_seconds=self.settings.plan_time_limit_seconds,
        )
        # Skip frozen prompts on write (write_plan's SQL WHERE clause also guards them).
        skipped = {
            (prompt.participant_id, prompt.activity_id, prompt.occurrence) for prompt in sent
        }
        # Same two-step lease check as plan_study: cheap renew first, then FOR SHARE inside SQL.
        if not self.lease.renew_now(conn):
            logger.warning(
                "lease lost before writing replan for participant %s on %s",
                participant_id,
                plan_date,
            )
            return None
        if not db.write_plan(
            conn,
            study_id,
            plan,
            skip_keys=skipped,
            lease=(self.lease.name, self.lease.holder),
        ):
            self.lease.mark_lost()
            logger.warning(
                "lease lost while writing replan for participant %s on %s",
                participant_id,
                plan_date,
            )
            return None
        logger.info(
            "replanned participant %s of study %s for %s: planned=%d unplanned=%d",
            participant_id,
            study_id,
            plan_date,
            plan.planned_count - len(sent),  # DayPlan.planned includes fixed sent prompts for scoring
            plan.unplanned_count,
        )
        return plan

    # Immediate prompt requests

    def process_prompt_requests(self, conn: Connection, at: datetime) -> int:
        """Process pending researcher immediate-prompt requests, oldest first."""
        if not self.lease.held:
            return 0
        # Listing only. Each request is locked and resolved in its own transaction, so one failing
        # request cannot block or roll back the others.
        pending = db.load_pending_prompt_requests(conn, PROMPT_REQUEST_BATCH_SIZE)
        processed = 0
        for request in pending:
            if not self.lease.held:
                break
            try:
                if self._process_prompt_request(conn, request, at):
                    processed += 1
            except psycopg.Error:
                raise
            except Exception:
                logger.exception("failed to process prompt request %s", request.id)
                continue
            # Renew after each request: a long queue must not outlast the 15 s lease.
            if not self.lease.held or not self.lease.renew_now(conn):
                break
        if processed:
            logger.info("processed %d immediate prompt requests", processed)
        return processed

    def _process_prompt_request(
        self, conn: Connection, request: db.PromptRequestRow, at: datetime
    ) -> bool:
        """Resolve one researcher 'send now' request atomically inside a single DB transaction."""
        # One transaction per request: prompt row, request state and audit row commit together or
        # not at all, so the portal (which reads prompt_request) never sees a half-done request.
        with conn.transaction():
            # Lock the lease row (FOR SHARE) first so leadership cannot flip mid-transaction,
            # then row-lock the pending request (FOR UPDATE) to prevent double processing.
            if not db.lock_lease_if_held(conn, self.lease.name, self.lease.holder):
                self.lease.mark_lost()
                logger.warning("lease lost before processing prompt request %s", request.id)
                return False
            # FOR UPDATE on the request: if the other replica already closed it, there is no pending
            # row left and this one skips it, so a request never creates two prompts.
            if not db.lock_pending_prompt_request(conn, request.id):
                return False

            # Study or participant might have been paused/deactivated since the API accepted 202.
            study = db.load_study(conn, request.study_id)
            participant_row = db.load_participant(conn, request.participant_id)
            if (
                study is None
                or study.status != "running"
                or participant_row is None
                or participant_row.status != "active"
                or participant_row.study_id != request.study_id
            ):
                db.complete_prompt_request_unplanned(
                    conn, request_id=request.id, study_id=request.study_id, reason="not_active"
                )
                return True

            time_zone = self.settings.zone(study.timezone)
            # 'Today' is the date in the study's time zone, the same plan_date the nightly plan
            # uses.
            plan_date = at.astimezone(time_zone).date()
            # Outside the study's start and end dates nothing may be sent.
            if not _within_study(study, plan_date):
                db.complete_prompt_request_unplanned(
                    conn, request_id=request.id, study_id=request.study_id, reason="not_active"
                )
                return True

            # Rebuild the planner's Activity objects (same mapping as _load_study_day), because
            # find_immediate_slot uses the same rule objects as plan_day, not raw rows.
            activities = tuple(
                Activity(
                    id=str(row.id),
                    prompts_per_day=row.prompts_per_day,
                    min_gap_minutes=row.min_gap_minutes,
                    window=TimeWindow(start=row.window_start, end=row.window_end),
                    entry_types=row.entry_types,
                )
                for row in db.load_activities(conn, study.id)
            )
            activities_by_id = {activity.id: activity for activity in activities}
            # The API validated the activity (422), but it may have been deleted since.
            activity = activities_by_id.get(str(request.activity_id))
            if activity is None:
                db.complete_prompt_request_unplanned(
                    conn, request_id=request.id, study_id=request.study_id, reason="not_active"
                )
                return True

            # A single variable needs only the target participant's availability.
            availability_rows = db.load_availability(conn, [participant_row.id])
            participant = Participant(
                id=str(participant_row.id),
                availability=tuple(
                    AvailabilityInterval(
                        start=row.start_time,
                        end=row.end_time,
                        weekdays=frozenset(row.weekdays),
                    )
                    for row in availability_rows
                ),
                any_time=participant_row.availability_any_time,
            )
            study_config = StudyConfig(
                id=str(study.id),
                schedule_style=ScheduleStyle(study.schedule_style),
                max_prompts_per_day=study.max_prompts_per_day,
                max_prompts_per_slot=study.max_prompts_per_slot,
                time_zone=time_zone,
                slot_capacity=self.settings.slot_capacity,
            )

            # Build today's fixed state for the immediate solver: participant's own prompts (for
            # daily cap + min_gap), per-slot count (study cap), and weighted load (seeded with
            # other running studies for the platform-wide slot_capacity).
            study_prompts = db.load_study_prompts_on(conn, study.id, plan_date)
            own_prompts: list[FixedPrompt] = []
            slot_counts: dict[int, int] = defaultdict(int)
            weighted_load: dict[int, int] = defaultdict(
                int, self._external_slot_load(conn, study, plan_date)
            )
            # Occurrences already used by earlier 'send now' prompts of this participant and
            # activity, so the next one gets a free value in the prompt unique key.
            used_immediate_occurrences: set[int] = set()

            for row in study_prompts:
                # Track all 1000+ occurrences (even unplanned ones) so the unique key never collides.
                if (
                    row.participant_id == request.participant_id
                    and row.activity_id == request.activity_id
                    and row.occurrence >= IMMEDIATE_OCCURRENCE_BASE
                ):
                    used_immediate_occurrences.add(row.occurrence)
                if row.scheduled_at is None or row.status not in PLANNED_STATUSES:
                    continue
                row_activity = activities_by_id.get(str(row.activity_id))
                if row_activity is None:
                    continue
                # Slots are counted on the study's local day, the same 15 minute grid as the
                # planner.
                local_scheduled = row.scheduled_at.astimezone(time_zone)
                slot = slot_index_of(local_scheduled)
                slot_counts[slot] += 1
                weighted_load[slot] += row_activity.weight
                # Only the target participant's own prompts count for the daily cap and minimum gap.
                if row.participant_id == request.participant_id:
                    own_prompts.append(
                        FixedPrompt(
                            participant_id=str(row.participant_id),
                            activity_id=str(row.activity_id),
                            occurrence=row.occurrence,
                            scheduled_at=local_scheduled,
                        )
                    )

            # Single variable with everything else fixed: greedy first consistent slot from 'now'.
            placement = find_immediate_slot(
                study=study_config,
                activity=activity,
                participant=participant,
                plan_date=plan_date,
                now=at,
                activities_by_id=activities_by_id,
                own_prompts=own_prompts,
                slot_counts=slot_counts,
                weighted_slot_load=weighted_load,
            )
            if placement.planned and placement.scheduled_at is not None:
                # Immediate prompts live at occurrence 1000+ so they never collide with regular
                # daily occurrences (0..prompts_per_day-1) in the prompt unique constraint.
                occurrence = IMMEDIATE_OCCURRENCE_BASE
                while occurrence in used_immediate_occurrences:
                    occurrence += 1
                # Creates the prompt (status planned) and closes the request. send_due_prompts sends
                # it, in this same tick when its slot has already started.
                db.complete_prompt_request_planned(
                    conn,
                    request_id=request.id,
                    study_id=study.id,
                    activity_id=request.activity_id,
                    participant_id=request.participant_id,
                    plan_date=plan_date,
                    occurrence=occurrence,
                    scheduled_at=placement.scheduled_at,
                )
            else:
                # No slot found: close the request with the planner's reason; the portal shows it.
                assert placement.reason is not None
                db.complete_prompt_request_unplanned(
                    conn,
                    request_id=request.id,
                    study_id=study.id,
                    reason=placement.reason.value,
                )
        return True

    # Sending and expiry

    def expire_prompts(self, conn: Connection, at: datetime) -> int:
        """Expire planned/sent prompts whose activity window (or calendar day) has passed."""
        # Runs before sending: a prompt whose window closed must never be pushed late.
        expired = db.expire_prompts(conn, at)
        if expired:
            logger.info("expired %d prompts", expired)
        return expired

    def send_due_prompts(self, conn: Connection, at: datetime) -> int:
        """Claim due prompts under the lease and push them to Expo in batches of 100."""
        # Notifications Expo accepted; used only for the log line.
        delivered = 0
        # Loop in batches until nothing is due. The lease is re-checked on every pass.
        while self.lease.held:
            due = db.load_due_prompts(conn, at, self.settings.send_batch_size)
            if not due:
                break
            # messages goes to Expo; sent_tokens remembers each prompt's token so a token that Expo
            # reports as dead can be cleared afterwards.
            messages: list[PushMessage] = []
            sent_tokens: dict[UUID, tuple[UUID, str]] = {}
            for prompt in due:
                # Claim BEFORE calling Expo: the SQL UPDATE checks leader_lease atomically in the
                # same statement so a standby that took over cannot send a duplicate push.
                if not db.mark_sent_if_leader(conn, prompt.id, self.lease.name, self.lease.holder):
                    # Update matched 0 rows: either the prompt/participant changed, or we lost the lease.
                    if not db.lease_is_held(conn, self.lease.name, self.lease.holder):
                        self.lease.mark_lost()
                        logger.warning("lease lost while claiming a prompt, stopping sends")
                        return delivered
                    continue
                # Participants without a push token still get marked 'sent' above; the mobile app
                # picks up pending 'sent' prompts whenever the participant opens it.
                if prompt.push_token:
                    messages.append(
                        PushMessage(
                            prompt_id=prompt.id,
                            push_token=prompt.push_token,
                            locale=prompt.locale,
                        )
                    )
                    sent_tokens[prompt.id] = (prompt.participant_id, prompt.push_token)
            if messages:
                # push.send never raises: network or Expo errors come back as undelivered results.
                # The prompt stays 'sent' either way and the app fetches it when it opens.
                results = self.push.send(messages)
                for result in results:
                    if result.delivered:
                        delivered += 1
                    elif result.device_not_registered:
                        # Expo says the device uninstalled or rotated tokens; clear_push_token
                        # only nulls it if the DB still holds this exact stale token.
                        target = sent_tokens.get(result.prompt_id)
                        if target is not None:
                            participant_id, token = target
                            if db.clear_push_token(conn, participant_id, token):
                                logger.info(
                                    "cleared unregistered push token for participant %s",
                                    participant_id,
                                )
            # Push HTTP can take several seconds; renew before starting the next batch.
            if not self.lease.renew_now(conn):
                return delivered
            if len(due) < self.settings.send_batch_size:
                break  # last partial batch, no need for another empty SELECT
        if delivered:
            logger.info("sent %d prompt notifications", delivered)
        return delivered

    def _planning_dates(self, study: db.StudyRow, at: datetime) -> list[date]:
        """Return today (local to the study), plus tomorrow once local hour hits plan_hour."""
        # Local date of the study, not UTC: at 23:30 UTC a Lisbon study in summer is already on the
        # next day.
        local = at.astimezone(self.settings.zone(study.timezone))
        today = local.date()
        dates = [today]
        # From 22:00 local the next day is planned too, so tomorrow's prompts exist ahead.
        if local.hour >= self.settings.plan_hour:
            dates.append(today + timedelta(days=1))
        return dates

    # Building the planner input

    def _load_study_day(
        self, conn: Connection, study: db.StudyRow, plan_date: date, at: datetime
    ) -> StudyDay:
        """Assemble an immutable StudyDay snapshot from PostgreSQL for the pure CSP solver."""
        # Reads the study, activities, active participants, availability and history and turns the
        # rows into the planner's immutable model. This is where database rows become CSP input.
        time_zone = self.settings.zone(study.timezone)
        activities = tuple(
            Activity(
                id=str(row.id),
                prompts_per_day=row.prompts_per_day,
                min_gap_minutes=row.min_gap_minutes,
                window=TimeWindow(start=row.window_start, end=row.window_end),
                entry_types=row.entry_types,
            )
            for row in db.load_activities(conn, study.id)
        )
        # Paused or withdrawn participants get no variables.
        participant_rows = db.load_active_participants(conn, study.id)
        # One batched query for all participants, then grouped by participant.
        intervals: dict[UUID, list[AvailabilityInterval]] = defaultdict(list)
        for row in db.load_availability(conn, [participant.id for participant in participant_rows]):
            intervals[row.participant_id].append(
                AvailabilityInterval(
                    start=row.start_time,
                    end=row.end_time,
                    weekdays=frozenset(row.weekdays),
                )
            )
        participants = tuple(
            Participant(
                id=str(row.id),
                availability=tuple(intervals[row.id]),
                any_time=row.availability_any_time,
            )
            for row in participant_rows
        )
        # When planning or replanning today mid-day, clip availability to the next future slot
        # so the solver doesn't waste variables on times that already passed.
        if plan_date == at.astimezone(time_zone).date():
            cutoff = _cutoff_time(at.astimezone(time_zone))
            participants = tuple(
                _clip_to_cutoff(participant, activities, cutoff) for participant in participants
            )
        # History is CSP input: V and F compare with yesterday, R uses the past answer rates.
        history = self._load_history(
            conn,
            [participant.id for participant in participant_rows],
            plan_date,
            time_zone,
        )
        # Immutable snapshot: the search never sees later changes to the database.
        return StudyDay(
            study=StudyConfig(
                id=str(study.id),
                schedule_style=ScheduleStyle(study.schedule_style),
                max_prompts_per_day=study.max_prompts_per_day,
                max_prompts_per_slot=study.max_prompts_per_slot,
                time_zone=time_zone,
                slot_capacity=self.settings.slot_capacity,
            ),
            plan_date=plan_date,
            activities=activities,
            participants=participants,
            history=history,
        )

    def _external_slot_load(
        self, conn: Connection, study: db.StudyRow, plan_date: date
    ) -> dict[int, int]:
        """The weighted load the other running studies already use on ``plan_date``.

        The prompts are read by absolute time and converted to this study's time zone, because
        two studies that plan the same calendar date may be in different time zones.
        """
        # No capacity configured means the constraint is off, so other studies are not read.
        if self.settings.slot_capacity is None:
            return {}
        time_zone = self.settings.zone(study.timezone)
        start = slot_datetime(plan_date, 0, time_zone)
        end = slot_datetime(plan_date + timedelta(days=1), 0, time_zone)
        load: dict[int, int] = defaultdict(int)
        for row in db.load_other_study_prompts(conn, study.id, start, end):
            # other studies may live in another time zone, so go through UTC and never
            # assume their local clock matches ours
            local = row.scheduled_at.astimezone(time_zone)
            if local.date() != plan_date:
                continue
            # Same media-weight rule as Activity.weight (text=1, photo=2, audio=3, video=5).
            weight = max(entry_type_weight(entry_type) for entry_type in row.entry_types)
            load[slot_index_of(local)] += weight
        return dict(load)

    def _load_history(
        self,
        conn: Connection,
        participant_ids: Sequence[UUID],
        plan_date: date,
        time_zone: tzinfo,
    ) -> History:
        """Load 3-day prompt history (for V and F) and 14-day response history (for R)."""
        # Last 3 days: yesterday drives the 60-min Variety shift (V) and exact-slot Routine
        # match (F); all 3 days together drive V's uncovered day-part bonus.
        rows = db.load_history(
            conn,
            participant_ids,
            plan_date - timedelta(days=HISTORY_DAYS),
            plan_date - timedelta(days=1),
        )
        # Yesterday's prompts: V wants today's slot to differ by 60 minutes, F rewards the same.
        yesterday = [
            HistoricalPrompt(
                participant_id=str(row.participant_id),
                activity_id=str(row.activity_id),
                occurrence=row.occurrence,
                scheduled_at=row.scheduled_at.astimezone(time_zone),
            )
            for row in rows
            if row.plan_date == plan_date - timedelta(days=1)
        ]
        # Day parts each participant covered in the last 3 days; V rewards uncovered parts.
        parts: dict[str, set[int]] = defaultdict(set)
        for row in rows:
            local = row.scheduled_at.astimezone(time_zone)
            part = part_of_minute(local.hour * 60 + local.minute)
            if part is not None:  # slots outside 08:00-22:00 don't belong to any of the 4 day parts
                parts[str(row.participant_id)].add(part)

        # Last 14 days of prompts that actually reached participants (sent/answered/expired),
        # aggregated per (participant, day_part) for Laplace-smoothed receptivity R in solver.py.
        response_rows = db.load_response_history(
            conn,
            participant_ids,
            plan_date - timedelta(days=RESPONSE_HISTORY_DAYS),
            plan_date - timedelta(days=1),
        )
        response_counts: dict[tuple[str, int], list[int]] = {}
        for row in response_rows:
            local = row.scheduled_at.astimezone(time_zone)
            part = part_of_minute(local.hour * 60 + local.minute)
            if part is None:
                continue
            key = (str(row.participant_id), part)
            counts = response_counts.setdefault(key, [0, 0])  # [sent_count, answered_count]
            counts[0] += 1
            if row.status == "answered":
                counts[1] += 1

        # Plain tuples sorted by id: the same database content always gives the same History, so the
        # plan stays reproducible.
        return History(
            yesterday=tuple(yesterday),
            recent_parts=tuple(
                RecentDayParts(participant_id, frozenset(day_parts))
                for participant_id, day_parts in sorted(parts.items())
            ),
            responses=tuple(
                PartResponses(
                    participant_id=participant_id,
                    part=part,
                    sent=sent_count,
                    answered=answered_count,
                )
                for (participant_id, part), (sent_count, answered_count) in sorted(
                    response_counts.items()
                )
            ),
        )

    # Connection handling

    def _connection_or_connect(self) -> Connection:
        """Return the persistent psycopg connection, opening it lazily on first use or reconnect."""
        if self._connection is None:
            self._connection = self._connection_factory()
        return self._connection

    def _close_connection(self) -> None:
        """Close and forget the DB connection after a psycopg.Error or shutdown."""
        if self._connection is not None:
            try:
                self._connection.close()
            except psycopg.Error:
                logger.debug("connection close failed", exc_info=True)
            self._connection = None


def _replan_participant_with_overflow(
    study_day: StudyDay,
    participant_id: str,
    *,
    sent_prompts: Sequence[FixedPrompt],
    other_planned_prompts: Sequence[FixedPrompt],
    external_slot_load: Mapping[int, int],
    node_limit: int | None,
    time_limit_seconds: float | None,
) -> DayPlan:
    """Replan one participant while treating out-of-range fixed occurrences as load.

    When ``prompts_per_day`` is lowered mid-day or an immediate prompt (occurrence >= 1000) has
    already been placed, ``solver._validate_prompts`` rejects occurrences >= ``prompts_per_day``.
    Each such own prompt is represented as a single-occurrence synthetic activity already fixed at
    occurrence 0, preserving its daily count, gap, slot load and day-part coverage without creating
    new variables.
    """
    started = time.monotonic()
    time_zone = study_day.study.time_zone
    activities_by_id = {activity.id: activity for activity in study_day.activities}
    # The caller already checked membership, so next() cannot fail here.
    participant = next(p for p in study_day.participants if p.id == participant_id)

    solver_activities: list[Activity] = list(study_day.activities)
    solver_fixed: list[FixedPrompt] = []
    for prompt in sent_prompts:
        activity = activities_by_id[prompt.activity_id]
        if prompt.occurrence < activity.prompts_per_day:
            solver_fixed.append(prompt)
        else:
            # Synthetic "ghost" activity — looks weird at first, saves us from special-casing
            # occurrence >= prompts_per_day (like 1000+ immediate prompts) inside the CSP solver.
            ghost_id = f"__fixed__:{prompt.activity_id}:{prompt.occurrence}"
            solver_activities.append(
                Activity(
                    id=ghost_id,
                    prompts_per_day=1,
                    min_gap_minutes=activity.min_gap_minutes,
                    window=activity.window,
                    entry_types=activity.entry_types,
                )
            )
            solver_fixed.append(
                FixedPrompt(
                    participant_id=prompt.participant_id,
                    activity_id=ghost_id,
                    occurrence=0,
                    scheduled_at=prompt.scheduled_at,
                )
            )

    # Study-wide per-slot counts include both this participant's frozen prompts and everyone else's.
    slot_counts: dict[int, int] = defaultdict(int)
    for prompt in (*sent_prompts, *other_planned_prompts):
        slot_counts[slot_of_prompt(prompt, time_zone)] += 1

    # Don't add sent_prompts here; solve_participant already counts solver_fixed, learned that
    # from a double-counting bug. Only external studies + other participants go into external load.
    combined_external_load: dict[int, int] = dict(external_slot_load)
    for prompt in other_planned_prompts:
        slot = slot_of_prompt(prompt, time_zone)
        weight = activities_by_id[prompt.activity_id].weight
        combined_external_load[slot] = combined_external_load.get(slot, 0) + weight

    # solve_participant takes an absolute deadline, plan_day takes a number of seconds.
    deadline = None if time_limit_seconds is None else time.monotonic() + time_limit_seconds
    # Only this participant's remaining prompts are variables; the rest is fixed counters.
    result = solve_participant(
        participant,
        solver_activities,
        study_day.plan_date,
        study=study_day.study,
        fixed_prompts=solver_fixed,
        slot_counts=slot_counts,
        external_slot_load=combined_external_load,
        history=study_day.history,
        node_limit=node_limit,
        deadline=deadline,
    )

    # Re-emit the frozen sent prompts with their real activity_id/occurrence (not the ghost ids).
    planned = [
        PlannedPrompt(
            participant_id=prompt.participant_id,
            activity_id=prompt.activity_id,
            occurrence=prompt.occurrence,
            scheduled_at=prompt.scheduled_at.astimezone(time_zone),
            fixed=True,
        )
        for prompt in sent_prompts
    ]
    unplanned: list[UnplannedPrompt] = []
    for assignment in result.assignments:
        if assignment.slot_index is not None:
            planned.append(
                PlannedPrompt(
                    participant_id=assignment.participant_id,
                    activity_id=assignment.key.activity_id,
                    occurrence=assignment.key.occurrence,
                    scheduled_at=slot_datetime(
                        study_day.plan_date, assignment.slot_index, time_zone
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
    planned.sort(key=lambda item: (item.participant_id, item.activity_id, item.occurrence))
    unplanned.sort(key=lambda item: (item.participant_id, item.activity_id, item.occurrence))
    # Include other participants' prompts when scoring so plan_run.score reflects the whole study day.
    score_input = [
        *planned,
        *(
            PlannedPrompt(
                participant_id=prompt.participant_id,
                activity_id=prompt.activity_id,
                occurrence=prompt.occurrence,
                scheduled_at=prompt.scheduled_at.astimezone(time_zone),
                fixed=True,
            )
            for prompt in other_planned_prompts
        ),
    ]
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


def _within_study(study: db.StudyRow, plan_date: date) -> bool:
    """True if ``plan_date`` falls inside the study's inclusive [starts_on, ends_on] bounds."""
    if study.starts_on is not None and plan_date < study.starts_on:
        return False
    return not (study.ends_on is not None and plan_date > study.ends_on)


def _cutoff_time(local_now: datetime) -> time_of_day:
    """The first 15-minute slot that has not started yet, in the study's local time."""
    seconds = local_now.hour * 3600 + local_now.minute * 60 + local_now.second
    # Ceiling to the next quarter-hour (900 s); yes, 08:00:01 jumps to 08:15, better late than in the past.
    slot = ((seconds + 899) // 900) * 900
    if slot >= 24 * 3600:
        return time_of_day(23, 59, 59)  # clamp before midnight so datetime.time doesn't overflow
    return time_of_day(slot // 3600, (slot % 3600) // 60)


def _clip_to_cutoff(
    participant: Participant, activities: Sequence[Activity], cutoff: time_of_day
) -> Participant:
    """Drop the slots already past from a plan made or remade during the day.

    The pure planner plans a whole day. Narrowing the availability is the adapter that keeps a
    startup or replan from placing prompts in the past, without changing the solver.
    """
    if cutoff == time_of_day(0, 0):
        return participant  # midnight exact: nothing to clip
    if participant.any_time:
        # Turn any_time=True into explicit clipped activity windows (any_time=False) so the
        # domain builder won't allow slots earlier than cutoff.
        windows = [
            AvailabilityInterval(
                start=max(activity.window.start, cutoff),
                end=activity.window.end,
                weekdays=WEEKDAYS,
            )
            for activity in activities
            if max(activity.window.start, cutoff) < activity.window.end
        ]
        return Participant(id=participant.id, availability=tuple(windows), any_time=False)
    clipped = [
        AvailabilityInterval(
            start=max(interval.start, cutoff),
            end=interval.end,
            weekdays=interval.weekdays,
        )
        for interval in participant.availability
        if max(interval.start, cutoff) < interval.end
    ]
    return Participant(id=participant.id, availability=tuple(clipped), any_time=False)


def _fingerprints(states: Sequence[db.AvailabilityStateRow]) -> dict[UUID, str]:
    """A content marker for the availability of each participant.

    The schema has no ``updated_at`` and ``availability.id`` is a random UUID, so max(id) cannot
    detect an edit. Hashing the rows detects inserts, removals and changes, including a change of
    the "any time" flag.
    """
    intervals: dict[UUID, list[tuple[str, str, tuple[int, ...]]]] = defaultdict(list)
    any_time: dict[UUID, bool] = {}
    for state in states:
        any_time[state.participant_id] = state.any_time
        # LEFT JOIN emits one row with start_time=None for participants who have no intervals yet.
        if state.start_time is not None:
            intervals[state.participant_id].append(
                (
                    state.start_time.isoformat(),
                    (state.end_time or state.start_time).isoformat(),
                    tuple(sorted(state.weekdays or ())),
                )
            )
    result: dict[UUID, str] = {}
    for participant_id, flag in any_time.items():
        # Sort both intervals and JSON keys so DB row order never causes a false replan.
        payload = json.dumps(
            {"any_time": flag, "intervals": sorted(intervals[participant_id])},
            sort_keys=True,
        )
        result[participant_id] = hashlib.sha256(payload.encode("utf-8")).hexdigest()
    return result


# main.py builds a SchedulerService; every other name in this module is internal.
__all__ = ["SchedulerService"]
