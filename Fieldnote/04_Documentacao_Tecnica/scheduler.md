# Scheduler: activity planning as a constraint satisfaction problem

Status: implemented, 9 December 2026; first proposed on 29 September 2026 and approved as the artificial intelligence component of the project by
the Artificial Intelligence lecturer, Samuel Gomes, on 1 October 2026. It comes from the constraint
satisfaction topic of that course.

## The problem

A diary study asks each participant for a few activities per day. Asking at the wrong time, too
often, or always at the same hour can change whether and how well participants answer, although the
evidence on frequency is mixed (see `06_Dados_Investigacao/01` and `04`). Asking everyone at the
same minute also sends a burst of uploads to the server. Deciding when to send each prompt is a
constraint satisfaction problem.

## Formulation

The scheduler plans one day at a time, every night, for each running study. All times are in the
study's time zone; a study has a single time zone in this version.

| Element | Definition |
|---|---|
| Variables | One per prompt to plan: (participant, activity, occurrence), with as many occurrences as the activity's `prompts_per_day`. A study with 50 participants and 3 prompts per day has 150 variables |
| Domains | 15-minute slots inside the participant's declared availability and the activity's window. From 08:00 to 22:00 that is at most 56 values, usually fewer. After node consistency, every domain gets one more value, "not planned" (⊥) |
| Binary constraints | Two prompts to the same participant are at least `min_gap_minutes` apart. When two activities have different gaps, the larger one applies |
| Global constraints | Per participant, no more than the study's `max_prompts_per_day`. Per slot, no more than the study's `max_prompts_per_slot` across all participants, to spread the upload load. Per slot, a weighted load of at most `slot_capacity` units, summed across every running study (see Weighted slot capacity) |
| Soft preferences | Set per study by the researcher: varied (cover different parts of the day and avoid repeating yesterday's slot), fixed (keep each participant's slots the same every day) or balanced. The literature does not settle which gives better data: varied times sample the whole day, fixed times were associated with higher compliance (see `06_Dados_Investigacao/04-prompt-timing-and-scheduling.md`) |

The hard constraints (binary and global) decide which plans are valid. The soft preferences give
each valid plan a score, and the solver keeps the best plan it finds within a time limit.

`max_prompts_per_slot` limits one study and counts every prompt as one. The weighted slot
capacity below adds a limit across studies.

### Weighted slot capacity

A video prompt loads the server more than a text prompt, and two studies running at the same time
can add up in the same slot. The platform sets one capacity per 15-minute slot, in weighted units,
with the environment variable `FIELDNOTE_SLOT_CAPACITY` (default 40). Each activity has a weight,
taken from its entry types:

| Entry type | Weight |
|---|---|
| `video` | 5 |
| `photo`, `audio` | 2 |
| `text`, `scale`, `choice` | 1 |
| `drawing` | 2 |

An activity with several entry types weighs as its heaviest one, because the participant may choose
any of them. The constraint is that, in every slot, the sum of the weights of the planned prompts
does not exceed `slot_capacity`. It is a global constraint of the same CSP, handled like the others:
a weighted counter per slot kept on the trail, root propagation, forward checking and LCV. Because
weights differ, forward checking tests each unassigned prompt against its own weight, not a single
limit per slot. An activity whose weight is above the capacity has no slot left and goes to ⊥.

When the scheduler plans a study, it loads the prompts that the other running studies already have
for the same date, planned or sent, converts their times to the study's time zone and starts the
slot counters from that load (`external_slot_load`). Replanning a participant does the same. Studies
are planned one after the other by the leader, so the first study gets what it asks for and the next
ones fit around it. This is a greedy split across studies, not a joint optimum.

`max_prompts_per_slot`, the API, the dashboard and the app are unchanged.

Not done: the `media.process` RabbitMQ queue is not an input, because plans are made the day before
and the queue length at sending time is not known; and a single CSP over all running studies, which
would plan them together instead of in sequence. Both are future work.

### Soft preference score

The day is split into four parts: 08:00-11:00, 11:00-14:00, 14:00-18:00 and 18:00-22:00. Three terms
are computed for a plan, using yesterday's plan and the last 3 days of each participant:

- Variety term V: +1 for each prompt at least 60 minutes away from the equivalent prompt of
  yesterday, plus +1 for each participant and each part of the day that the participant did not
  have in the last 3 days and that today's plan covers.
- Routine term F: +1 for each prompt in the same 15-minute slot as the equivalent prompt of
  yesterday. With 15-minute slots, "the same time" means the same slot.

The study style selects the weights: varied uses V, fixed uses F, and balanced uses
0.5 V + 0.5 F. The score of a plan is the sum of its terms. One part is added per prompt and
another per participant.

- Receptivity term R: for each participant and part of the day, the Laplace-smoothed answer rate over the last 14 days,
  `(answered + 1) / (sent + 2)`, which is 0.5 with no history. It is added for each planned prompt with weight 0.5 for the
  varied and balanced styles and 0.25 for fixed (`STYLE_RECEPTIVITY_WEIGHTS` in `scheduler/model.py`). R is active only
  when at least one participant has response history, so without history the score equals the V and F score above.

The score of a plan is therefore wV V + wF F + wR R, with the weights of the study style.

### Partial plans

The slot cap can be too low for the number of participants, so a complete plan may not exist. To
handle this without a separate case, every domain has the extra value ⊥ ("not planned"):

- A plan with ⊥ values is valid. Plans are compared lexicographically: first by the number of
  planned prompts, then by the soft score.
- ⊥ is ordered last in value ordering, so the search tries real slots first and ⊥ only when no
  slot fits.
- MRV counts the size of a domain without ⊥.
- When a participant's daily counter reaches `max_prompts_per_day`, only ⊥ remains in the domains
  of that participant's remaining prompts.
- ⊥ is never removed by propagation, so no domain becomes empty during the search and the search
  always returns a plan.

The formulation is close to Max-CSP, where the goal is to satisfy as many constraints, here as many
prompts, as possible.

## Algorithm

The team implements the algorithms instead of calling a solver library, to show the methods taught
in the course:

1. Node consistency when the domains are built, which applies the availability and the activity
   window. Then AC-3 over the binary minimum-gap constraints, which finds the pairs of prompts of
   one participant that clash. It removes no value and marks no prompt (see AC-3 and ⊥). ⊥ is added
   to every domain.
2. Backtracking search with the MRV heuristic (plan first the prompt with the fewest valid slots
   left, not counting ⊥; ties go to the participant with more prompts still to plan) and LCV
   ordering of values (try first the slot that removes the fewest
   options from other prompts, with ties broken by the soft score, and ⊥ last). The count includes
   the options removed by the weighted capacity.
3. Forward checking after each assignment of a slot. For the binary constraints it removes the
   slots too close to the assigned one. For the global constraints it keeps a counter per
   participant and per slot. When a slot counter reaches its limit, that slot is removed from the
   unassigned prompts. The weighted load of a slot is checked per prompt: the slot is removed
   from each unassigned prompt whose weight no longer fits in the remaining capacity. When a participant counter reaches its limit, only ⊥ is left for that
   participant's remaining prompts.
4. Anytime behaviour: the search keeps the best plan found so far and replaces it only when a
   plan is better in the lexicographic order (planned prompts, then soft score). It stops when it
   has explored every branch or when the time limit of 10 s per study is reached.

When a branch is abandoned, the removed values and the counter changes are undone with a trail (an
undo stack): each change is recorded and reverted in reverse order.

An optional branch and bound cuts a branch when it cannot beat the best plan in the same
lexicographic order. The bound is a pair: the planned prompts so far plus the unassigned prompts
that still have a real slot in their domain, and the score so far plus the maximum that each
remaining prompt and each participant can still add. A branch is cut only when this pair cannot
beat the best plan's pair, that is, when its planned bound is lower, or equal with a score bound
that is not higher. It is included (`SearchOptions.branch_and_bound`, on by default).

### AC-3 and ⊥

A revision of AC-3 removes a slot of prompt A when no slot of prompt B is compatible with it. That
assumes B is planned. With ⊥ in every domain, B may be left unplanned, and then the slot of A is
valid again. Pruning domains this way, and dropping from the search every prompt whose domain
becomes empty, would let the order of the AC-3 queue, not the objective, decide which prompt goes to
⊥. Example, one participant, daily cap 2 and slot cap 1: activity a (gap 0, 09:15-09:30), b (gap 0,
09:30-09:45) and c (gap 30, 09:15-09:30). a and b fit together, but each clashes with c. Pruning a
and b against c would plan only c (1 prompt), while the optimum drops c and plans a and b
(2 prompts). This example is a test in `tests/test_optimality.py`, beside the tests that compare
`plan_day` with an exhaustive search on small studies.

AC-3 therefore only reports the clashing prompts. A prompt that does not fit even alone (no slot left
against the prompts already sent, or no slot at all) goes to ⊥ before the search, and those cases
are caught before AC-3 runs. So AC-3 removes no value, and the search decides which of two clashing
prompts is left unplanned. With ⊥ in every domain every arc is trivially consistent, so pruning is a
negative result. The contribution of AC-3 is a conflict bound: the clash pairs it finds give a matching
that tightens the branch and bound on the planned prompts and the score (`SearchOptions.conflict_bound`, on in the service; `_conflict_bound_can_beat` in `solver.py`, tested in `tests/test_conflict_bound.py`). The ablation measures it as the variant "+ AC-3 conflict bound" (section 8 of `results.md`).

### What the end of the search proves

If the search finishes before the 10 s limit, the plan is optimal for (planned prompts, soft
score), because backtracking search is complete. If a prompt is left at ⊥ in that plan, no plan
with more planned prompts exists. If the limit cuts the search, the plan is the best found in that
time, with no optimality claim, and the run records that it was cut.

### Replanning during the day

If a participant changes availability during the day, the scheduler replans only that
participant's remaining prompts with the same search, keeping the rest of the plan fixed:

- The prompts of that participant already sent today are fixed values. They count towards
  `max_prompts_per_day` and towards the counters of their slots, and `min_gap_minutes` applies
  against them.
- The slot counters include the prompts of the other participants, so `max_prompts_per_slot` is
  still respected.

### When a prompt is left unplanned

A prompt that is not planned becomes `unplanned`, with a reason stored in
`prompt.unplanned_reason` and shown to the researcher in the dashboard. There are five reasons:

| Reason (`unplanned_reason`) | Where it is detected |
|---|---|
| The window is outside the participant's availability (`outside_availability`) | The domain is empty at node consistency, before the search |
| The minimum gap leaves no slot, for example two prompts 3 hours apart in a 2-hour window, or a slot taken by a prompt already sent (`min_gap_infeasible`) | Before the search, when the gap against sent prompts empties the domain. Otherwise forward checking, when the gap removes the last slot, and the search leaves the prompt at ⊥ |
| The daily limit of the participant is reached (`daily_cap`) | Forward checking leaves only ⊥ once the participant's counter reaches `max_prompts_per_day` |
| The slot cap or the weighted slot capacity leaves no room (`slot_cap`) | The search chooses ⊥ for the prompt in a plan that finished before the time limit |
| The search was cut by the time limit (`search_cut`) | The prompt is at ⊥ in the best plan found, but the search did not finish, so a slot may exist |

A prompt with the first reason is removed from the problem before the search, and so is one whose
whole domain is emptied by the prompts already sent. When two prompts of a participant clash, the
search decides which one is left out. When a study is created, the dashboard suggests a slot cap from the number of participants and their availability,
so the slot cap case is rare.

## Immediate requests (send now)

A researcher can ask for an activity to be sent now to the active participants of a running study (`POST` and `GET /studies/{id}/prompt-requests`, answered with 202; table `prompt_request`, see the [data model](data-model.md)). The API validates the request (`422 study_not_running`, `activity_not_in_study`, `participant_not_in_study`, `participant_not_active`) and rejects a duplicate pending request.

The scheduler leader picks up pending requests (`scheduler/immediate.py`). With a greedy search (exact for one variable) it finds the first 15-minute slot from now, including the current one, that satisfies the availability, the activity window, the minimum gap against the day's prompts, the participant's daily cap, the study slot cap and the weighted platform capacity. It creates a prompt with occurrence of 1000 or more (`IMMEDIATE_OCCURRENCE_BASE`), so the prompt never collides with the keys of the nightly plan, and sets the request to `planned`, or to `unplanned` with a reason. A participant who joins during the day is planned the same day. A participant without a push token still gets the prompt, which the app fetches when it opens. Expo tokens reported as `DeviceNotRegistered` are cleared with a compare-and-clear (`db.clear_push_token`).

### Service limits

The service gives each study a budget of 1,000,000 nodes and a wall-clock guard of 10 s (`settings.py`; the library default is 20,000 nodes). The lease has a TTL of 15 s renewed every 5 s, and the database connect timeout is 5 s. Each run records its `score` and `cut_reason` in `plan_run`.

## Running the scheduler with two replicas

Only one scheduler replica plans and sends at a time. The leader holds a lease row in the database
and renews it every 5 s; a lease not renewed for 15 s can be taken by the standby. Before sending a
notification, the leader marks the prompt as sent in the same statement that checks it still holds
the lease. If any database call fails, the leader stops sending until it has renewed the lease.
The worst case is one notification sent twice during a takeover, which the fault model accepts. The scheduler connects to the database as the role `fieldnote_scheduler`, with access only to the scheduling tables (see the [architecture](architecture.md)), and the immediate-request path uses the same lease check.

## Evaluation

The evaluation suite runs from `services/scheduler`:

```text
uv run python -m scheduler.evaluation_suite [--quick] [--out DIR]
```

The full run takes about 5 minutes. It writes `services/scheduler/evaluation/results.md` (the
tables, with a caption on the units and the settings of each one) and `results.json` (the raw
numbers). Every number is deterministic for the same command, except wall-clock times, which are in
`timings_ms` and in the columns marked machine-dependent. Generated studies record the seed. Runs
use a fixed node budget instead of the wall-clock limit, and each table says whether the run
finished or was cut. A cut run reports the best plan found, not a proven optimum.

| Measure | Where in `results.md` |
|---|---|
| Hard constraint violations in any returned plan | Baseline: zero for the scheduler, counted for the fixed-hours baseline |
| Prompts left `unplanned`, planned count and soft score | Baseline, scale, robustness |
| Load spread: peak prompts per slot, weighted peak and variance, slots over the caps | Load, two studies sharing the capacity |
| Fairness: planned prompts per participant (minimum, maximum, Gini) | Fairness |
| Coverage of the parts of the day over 7 days | Coverage |
| Distance to the optimum, against an exact exhaustive search with pruning, on 300 small studies | Quality |
| Nodes, backtracks and time for budgets from 1000 to 1 million nodes | Scale |
| Spread of the results over 10 seeds | Robustness |
| Contribution of each technique, at 6, 10 and 100 participants over seeds 1 to 5 | Ablation |

Delivery delay (the difference between planned, shown and opened times, `prompt.shown_at`,
`prompt.opened_at`) is not part of the suite. It needs the team's own phones.

The baseline is the same hours for every participant, as many diary tools do. It ignores the slot
cap and the minimum gap on purpose, and its violations are counted. It differs from the
researcher's "fixed" style, where each participant keeps their own slots from day to day and all
constraints are respected.

### Ablation study

The same instances are solved by seven variants of the algorithm, each adding one technique to the
previous one:

1. Plain backtracking.
2. Plus forward checking.
3. Plus MRV.
4. Plus LCV.
5. Plus AC-3.
6. Plus branch and bound.
7. Plus the AC-3 conflict bound.

For each variant the study records nodes expanded, backtracks, planned prompts, score and whether
each run finished, with the same node budget for all variants. The older single-instance
comparison of the first five variants is `uv run python -m scheduler.evaluate`. AC-3 does not see
the slot cap and prunes no value, so "plus AC-3" gives the same
numbers as "plus LCV"; the difference appears in the variant with the conflict bound. The results report that as measured. Section 9 of `results.md` compares planning with and without the receptivity term R over 7 simulated days.

## Scope limits

- The evaluation measures plan validity, load spread, search effort and solve time with generated
  studies. It does not measure whether participants answer more or more accurately, and the
  project makes no such claim. The daily prompt limit is a safeguard the researcher sets, not a
  proven way to improve compliance, because the evidence on prompt frequency is mixed.
- Prompts are planned from declared availability, not from live phone context, which the
  literature shows can improve response and accuracy. Using context is future work.
- Delivery depends on push notifications, which are best effort. When a push does not arrive, the
  app fetches the pending prompts from the API when it opens, and it also schedules local
  notifications from the 24-hour plan (see the architecture).
- The scheduler uses a smoothed answer rate per participant and part of the day (term R), but it does not model
  live context. Using context stays future work.
- Planning is per study and per day, which keeps each problem small enough for backtracking. The
  weighted capacity couples the studies only through the load already planned, in sequence.
- In most generated runs at 50 and 100 participants the node budget cuts the search, so the plans
  are the best found and not proven optimal. `results.md` states which runs finished.
