# Domain model

Status: implemented, 17 December 2026. First written on 2 October 2026 and amended on 18 October 2026 after the interviews of October 2026 (study questions, availability intervals and the response scale), brought up to date with the code on 9 December 2026 (route, weather, drawings, field notes, activity templates, consent versions, immediate requests) and extended on 15 December 2026 with the team diary (`study.kind`, paired phones, tabs and notes). The classes are a
conceptual view of the domain; the tables are in the [data model](data-model.md).

![UML class diagram of the Fieldnote domain](diagrams/domain-classes.svg)

*Figure 1. UML class diagram of the Fieldnote domain, grouped in six packages. Filled diamonds are compositions, the open diamond is an aggregation, and the enumerations are listed in their own package. The diagram predates the team diary additions described below.*

## Main classes

The classes are grouped by the concern they serve.

**Study design.** A `Study` has a kind (`participants` or `team`), a title, a description, start and end dates, a time zone, prompt limits (`maxPromptsPerDay`, `maxPromptsPerSlot`),
a schedule style (`fixed`, `balanced` or `varied`) and a status (`draft`, `running` or `closed`).
It is composed of one or more `Activity` objects, because an activity has no meaning outside its
study. An activity says what participants are asked to record: the entry types it accepts (one or
more), the window, the number of prompts per day, the minimum gap, the expected effort in minutes,
whether location is requested, whether the route is recorded (`trackRoute`) and whether free entries are allowed. An activity that accepts the scale type also holds a `ResponseScale`: the type (numbers, faces, text labels or slider), the number of points, the labels of the two ends and an optional middle label. A study has a `consentVersion`, which increases when the consent text is edited, and each `Consent` keeps a snapshot of the text it accepted. A researcher owns reusable `ActivityTemplate` objects (a name and an activity payload) that can be saved from an activity and used to create one. A study can also have optional `StudyQuestion` objects (single choice, multiple choice, yes or no, short text) that every participant is shown after the consent. The study operations a
researcher triggers are `addActivity()`, `invite()`, `start()`, `close()` and `export()`. `planDay()` is
run every night by the scheduler, not by the researcher, and asks the `Scheduler` for a `Plan`; it plans
prompts only for running studies.

**Administration.** `UserAccount` is an administrator or a researcher (`Role`). A researcher reaches
a study through `StudyMember`, which carries the member role (`principal_investigator`, `co_investigator` or `member`); the API always keeps at least one principal investigator. A `FieldNote` is owned by a researcher, not by a study, and has up to 10 `MediaObject`s.
Participants are not user accounts; an optional participant `Account` is described under participation. `AuditLogEntry` records who did what; its actor is a user, a
participant or the system (`ActorType`).

**Participation.** A `Participant` belongs to exactly one study and is known by an alias and a
locale. It records `leftAt` when the participant leaves. Approving or declining a join request sends the participant a neutral push notice (`participant.decided`). Three classes depend on the participant and are composed in it: `Consent` (the version
accepted and when), `Availability` (the intervals, each with its weekdays, in which requests may arrive, or "any time") and the optional
`ParticipantIdentity` (name and email, zero or one). `Participant.erase()` removes the identity, the entries and the answers of that participant. A `StudyAnswer` is the answer of a participant to a `StudyQuestion`. It is linked to the participant and to nothing else, and can be missing, because the participant may leave a question unanswered. A participant has a `ParticipantStatus` (`active`, `pending_approval`, `declined`, `withdrawn`, `removed` or
`erasureScheduled`). `approve()` and `decline()` decide a participant who entered by a study code with
approval, `withdraw()`, `remove()` (by a researcher, FR-29), `requestErasure()` and `cancelErasure()` change the state otherwise, and the system
runs `erase()` when the erasure is due, 7 days after the request. While a participant is
`erasureScheduled`, the daily backups leave out that participant's data. `returnToStudy()` brings a participant who withdrew back to the same pseudonym and data. A person in several studies on one
phone is several `Participant` objects, one for each study. An optional `Account` has one to three sign-in methods (`SignInMethod`: recovery code, email or Google), no name and no entries. It links the participations of one person, and optionally the pool membership, for the platform only: `createWithRecoveryCode()`, `signIn()`, `addMethod()`, `restoreParticipations()` and `delete()`, which can also erase the data of every linked participation. The platform can tell that the same phone or account already has a participation in a study. A `Prompt` is one request of one activity to one participant on a
given day. It carries a `PromptStatus` and, when it was not planned, one `UnplannedReason`. A prompt not
answered by the end of its activity window becomes `expired`; a late entry from the offline queue is
still accepted and keeps its link to the prompt. The
`Scheduler` is a service, not stored data: it produces a `Plan`, the set of planned and unplanned
prompts of one study for one day, together with whether the search finished or was cut by the time
limit, the score of the plan and the reason it was cut. A `PromptRequest` ("send now") is a second way a `Prompt` is created: a researcher asks for an activity to go to a participant now, and the scheduler plans it outside the nightly `Plan`.

**Recruitment.** An `InviteCode` is a way into a `Study`, of kind `personal` or `study`. A personal code
opens one pre-created participant and is used once. A study code is reusable: it has a name, a number
of uses against an optional entry limit (none by default, and a declined entry does not count), an optional limit per hour, an end date, an on or off state, a flag that requires
approval of each entry and a flag that requires an account. `regenerate()` replaces the code and keeps the settings, `switchOff()` and
`switchOn()` change the state, and `poster()` gives the printable poster. A study can have several codes
(`Study.createStudyCode()`), and a code admits many participants, each a new `Participant`. A `PoolMember` is a member of the volunteer pool. It belongs to no study and has no
alias. It has a concelho and optional profile fields (freguesia, age band, gender, occupation, usual
means of travel, languages), and it can pause invitations. It has no name, email address or phone
number. A `PoolInvitation` is one invitation of a pool member to a `Study`, with a status (`sent`,
`accepted`, `declined` or `expired`) and an expiry 7 days after it was sent. Accepting it creates a
new `Participant`; the invitation does not refer to that participant and the profile is not copied.
`Study.recruitFromPool()` takes criteria and a number of at least 5, and the researcher sees only the
count.

**Data collection.** `Entry` is what the participant recorded, tied to its participant and
activity, and to a prompt when it answers one. An entry may carry a `route` (a list of timestamped points) and a `weather` snapshot, and a photo or video entry may be `fromGallery` with its `capturedAt`. `MediaObject` is a file in object storage with a
`MediaStatus`. A `Tag` belongs to a study and labels entries; the association between entries and
tags is many to many.

**Team diary.** A `Study` of kind `team` is a shared field notebook for researchers, with no
participants, activities or schedule. A member creates a single-use `TeamPairing` code in the
researcher portal (valid for 10 minutes) and scans it on a phone to register a `TeamDevice`
(carrying a label, last-seen time and optional revocation). Each member owns one or more
`DiaryTab` objects inside the study (starting with a default tab "Notas"), ordered by position;
only the owner can rename, reorder or delete a tab, and every member reads every tab. A
`DiaryNote` belongs to a `DiaryTab` and is of kind `note` or `conversation`, with a title, body,
`takenAt`, optional coordinates with accuracy, optional weather, up to 20 ordered `MediaObject`
attachments and (for conversations) up to 1,000 timestamped marks. Both `DiaryTab` and `DiaryNote`
carry a monotonically increasing `version` for optimistic concurrency and a `deletedAt` tombstone
for offline synchronisation.

## Why Entry is modelled as it is

An activity can accept several entry types, so the participant chooses the type when answering.
What changes between types is the content, not the lifecycle: every entry has the same identifier,
the same two clocks (`recordedAt` from the phone, `receivedAt` from the server), the same hash and
the same optional location, and every entry is confirmed the same way. For that reason `Entry` is
abstract and holds what is common, and five specialisations hold the content: `TextEntry` (a
body), `ScaleEntry` (a value and a copy of the scale as shown), `ChoiceEntry` (the option chosen), `DrawingEntry` (a PNG with an optional background photo) and `MediaEntry`. A `MediaEntry`
covers photo, video and audio with a `kind` attribute instead of three subclasses, because they
differ only in the file and its processing, and the files are `MediaObject` instances. The
`EntryType` enumeration is the shared vocabulary: `Activity.entryTypes` lists the allowed values and
`Entry.type()` returns the one that applies. An alternative is a single class with an `EntryType`
attribute and nullable fields; the hierarchy was preferred for the diagram because it shows which
data belongs to which kind of answer, at the cost of a mapping to one table (see below).

`Entry.confirm()` is the point where the API checks the content, checks that the media objects
exist and commits on two database nodes. Only after that does the app consider the entry sent. The
entry identifier is created on the phone, so a resend after a failure refers to the same object.

## Mapping to the data model

| Domain class | Table in the data model | Note |
|---|---|---|
| `Study`, `Activity` | `study`, `activity` | `Study.kind` is the column `kind` (`participants` or `team`). `Activity.entryTypes` is the column `entry_types`. `options` is `jsonb` and holds the options of a choice activity and the scale of a scale activity (type, number of points, labels of the two ends and an optional middle label) |
| `UserAccount`, `StudyMember` | `user_account`, `study_member` | Refresh tokens (`refresh_token`) are authentication detail and are not in the domain |
| `Participant`, `ParticipantIdentity`, `Consent`, `Availability` | `participant`, `participant_identity`, `consent`, `availability` | `availability` has one row for each interval, and `participant.availability_any_time` holds the choice of "any time". Device token hash, device hash (the check against joining twice) and push token are columns of `participant` and are left out of the class. `ParticipantStatus` is the column `status`, `admitted_by_code_id`, `decided_by` and `decided_at` record the study code route, and `erasure_requested_at`, `erasure_due_at` and `status_before_erasure` hold the scheduled erasure |
| `Account` | `participant_account`, `account_participation`, `account_device_token`, `account_email_code` | Sign-in methods are columns of `participant_account`. The link to participants is the table `account_participation`, and to the pool the column `pool_member.account_id`. Tokens and email codes are authentication detail and are not in the domain |
| `InviteCode` | `invite_code` | One table for both kinds. `code_hash` is filled for a personal code and `code_value` for a study code. `uses` and `max_uses` hold the counter and the entry limit |
| `PoolMember`, `PoolInvitation` | `pool_member`, `pool_invitation` | The credential hash and push token are columns of `pool_member`. `pool_invitation.pool_member_id` is set to null when the member leaves |
| `Prompt` | `prompt` | `status` and `unplanned_reason` are text columns, shown as enumerations |
| `Entry` and its subclasses | `entry` | One table. `entry_type` holds the type, `body` the text, `value` the scale value, `scale_shown` a copy of the scale as shown and `choice` the option chosen. `route`, `weather`, `from_gallery` and `captured_at` hold the route, the weather snapshot and the gallery fields |
| `FieldNote` | `field_note`, `field_note_media` | A researcher's note with up to 10 media objects; `field_note_media` is the ordered link table |
| `TeamDevice`, `TeamPairing` | `team_device`, `team_pairing` | Paired researcher phones and single-use pairing codes for a team study; both store hashes only (`token_hash`, `code_hash`) |
| `DiaryTab`, `DiaryNote` | `diary_tab`, `diary_note`, `diary_note_media` | Shared team diary tabs and notes (`note` or `conversation` with `marks`), with `version` and `deleted_at` tombstones; `diary_note_media` is the ordered link table for up to 20 media objects per note |
| `ActivityTemplate` | `activity_template` | The activity payload is a JSON object |
| `PromptRequest` | `prompt_request` | `status` is `pending`, `planned` or `unplanned`; `prompt_id` is set when the scheduler created the prompt |
| `StudyQuestion`, `StudyAnswer` | `study_question`, `study_answer` | `StudyAnswer` keeps the question text and kind as shown, so it stays readable if the question changes while the study runs |
| `MediaObject`, `Tag` | `media_object`, `tag`, `entry_tag` | `entry_tag` is the join table of the many-to-many association |
| `AuditLogEntry` | `audit_log` | Logical references only, no foreign keys |
| `Plan`, `Scheduler` | `plan_run` | `Plan` is a result stored as prompts; `plan_run` records for each run whether it finished or was cut, the nodes expanded, the prompts planned and unplanned, the solve time, the `score` and the `cut_reason`. The `Scheduler` is a service and has no table |

The class model is conceptual and the data model is physical, so they differ on purpose.

- Infrastructure is not domain. `outbox_event` (the transactional outbox), `leader_lease` (which
  scheduler replica is active), `refresh_token` and `invite_attempt` (the per-address limit on failed invite lookups) exist to make the system fault tolerant and
  secure; a researcher would not name them when describing a study. They stay in the data model only.
- Associations become keys and join tables. For example `Participant` and `Entry` are linked by
  `entry.participant_id`, and `Entry` and `Tag` by `entry_tag`.
- Inheritance is flattened. The entry classes (text, media, scale, choice and drawing) map to one `entry` table, because they share
  most columns and queries filter entries across types.

The data model carries what the class model needs: `entry.entry_type` and `entry.choice` hold the type and the
option chosen in a `ChoiceEntry`, and `plan_run` records whether a run was cut.

## Reading the lifecycle diagram

![UML activity diagram of the lifecycle of a study](diagrams/study-lifecycle.svg)

*Figure 2. UML activity diagram of the lifecycle of a study, in three swimlanes: researcher, participant and platform with its scheduler.*

The researcher creates a study, which starts as `draft`, and defines its activities with their
schedule rules. The researcher then invites participants, each with an alias and a personal single-use
invite code, and starts the study. A participant joins by typing the code, accepts the consent
text (the version is stored) and declares the hours when prompts are acceptable.

From then on one loop runs for each day of the study. At night the scheduler plans the next day as
a constraint satisfaction problem, with a limit of 10 s per study, and stores each prompt as planned
or unplanned with its reason. The researcher sees the unplanned prompts and why they were left out.
The scheduler sends a push notification at the planned time. The notification is best effort, so a
decision follows: if the push does not arrive, the app fetches the pending prompts from the API when
it opens, and each prompt is shown once.

The participant opens the prompt and records the entry. The phone creates the UUID and the content
hash. A second decision handles connectivity: without a connection the entry waits in the offline
queue until one is available. The app then sends the entry, with media going straight to object
storage. The API inserts the entry with the same UUID, so a duplicate resend is ignored, and asks
whether the commit reached two database nodes. If it did, the API confirms the entry and three
things happen in parallel: the event is published from the outbox, the media worker processes the
files, and the dashboards are updated in real time. This is a real fork, since none of them depends
on the others. If the commit failed, the API answers with a failure and the app resends the same
UUID, which is safe because the insert is idempotent. The app removes the entry from its queue only
after the confirmation.

The researcher follows adherence and tags entries while the study runs, and closes the study when it
ends. The export as CSV can happen at any time, during the study or after it; identity, location and media are optional and off by default. The last branch is the erasure request. When a participant asks for
erasure, the research team decides whether to grant it, because the GDPR exception for research may
apply (see [security](security.md)). If granted, the platform erases the identity, the entries and
the files, and writes the erasure to the audit log. The request can in practice arrive at any time;
the diagram places it at the end to keep the main flow readable.

Since 2 October 2026 the participant can also start the erasure in the app. The data is hidden at
once and left out of the backups, the participant can cancel for 7 days, and the platform erases it
automatically when the time runs out, with no decision of the research team. By then no backup holds the data. A study can also be joined by QR code, with a reusable study code from a poster or from a
volunteer pool invitation, and every route passes the invitation card before the consent. A person who
enters by a study code with approval waits in `pending_approval` until a researcher decides. Figures 1 and 2 show the pool classes, the participant status, the invitation card and the erasure from the app.

## Related documents

- [Data model](data-model.md)
- [Scheduler](scheduler.md)
- [Architecture](architecture.md)
- [Security](security.md)
