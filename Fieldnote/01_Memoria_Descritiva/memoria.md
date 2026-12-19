# Descriptive report: Fieldnote

Version 3, 17 December 2026 (final delivery). The platform is built and runs; this version describes
it as built. The phone fault test (FS8) was run on the Android emulator. On 14 December 2026 Tiago and César
ran the checks on their own phones (airplane mode scenario, push with the app closed, camera and microphone); every
check passed and no timings were measured.

## Identification

| | |
|---|---|
| Project name | Fieldnote |
| Academic year | 2026/2027 |
| Semester | 5th semester |
| Degree | Licenciatura em Engenharia Informática, IADE, Universidade Europeia |
| Curricular year | 3rd year |

### Course units and lecturers

| Course unit | Lecturers |
|---|---|
| Projeto de Desenvolvimento de Software | Rui Pascoal, Miguel Boavida |
| Engenharia de Software | Rui Ramos |
| Sistemas Distribuídos | Pedro Rosa |
| Inteligência Artificial | Samuel Gomes |
| Segurança Informática | Sérgio Nunes, Pedro Brandão |

### Students

| Full name | Student number | Degree | Curricular year | Institutional contact |
|---|---|---|---|---|
| Tiago Manuel Antunes Cabaça | 20241185 | Licenciatura em Engenharia Informática | 3rd | 20241185@iade.pt |
| César de Oliveira Rodrigues | 20240449 | Licenciatura em Engenharia Informática | 3rd | 20240449@iade.pt |

## Summary

Fieldnote is a distributed platform for mobile ethnography and diary studies. Participants use their phones to record experiences where and when they happen, over days or weeks, following activities set by a researcher. An entry recorded in the moment cannot be collected again, so losing one means losing the data point. This is why the system is distributed and fault tolerant.

The platform is built and runs. Researchers use a researcher portal to create studies and activities, invite participants (personal codes, poster codes or a volunteer pool), follow adherence and entries live, tag entries, send activities at once, save templates, keep a field notebook and export data. In team studies, researchers pair their phones by QR code to a shared team diary that syncs offline. Participants use an Android app in Portuguese to join by QR or typed code, accept consent, set availability and record text, photo, video, audio, scale, choice or drawing entries (with location, route and weather when requested, or an image from the gallery), backed by an offline queue without duplicates. Administrators manage accounts, auditing and data erasure.

The backend runs as three nodes, each on its own virtual machine of the team's Proxmox host, behind two Tailscale HTTPS gateways, with PostgreSQL and Patroni, RabbitMQ quorum queues and Garage with three copies. All twelve failure scenarios pass: scenarios 1 to 7, 10 and 11 passed 36 of 36 runs on a single VM and 36 of 36 on the three VMs on 9 December 2026; powering off a whole VM (FS12) triggered election of a new leader in 36.0 s and 42.8 s; backup restore (FS9) passes in the development stack. Airplane mode passed on the emulator and on the authors' phones on 14 December 2026.

The artificial intelligence scheduler is a constraint satisfaction solver built from scratch (MRV, LCV, AC-3, branch and bound, receptivity and weighted load), breaking no constraint up to 100 participants and matching exhaustive search on 300 small studies. Security includes Argon2id, signed URLs, metadata removal, database-enforced append-only auditing, one role per service and public-key encrypted backups pulled to a separate container on a second Proxmox server. The main limitations are the single physical host, Android-only support and the lack of tests with real participants.

**Keywords:** mobile ethnography, diary studies, distributed systems, fault tolerance, constraint satisfaction scheduling, privacy

## Context

### Problem

Researchers in user experience, service design, marketing and the social sciences run diary
studies to understand how people live with a product, a service or a place. Instead of answering a
questionnaire from memory, participants record their experience in the moment, on their phone, over
days or weeks.

In our own institution, UNIDCOM/IADE, the design and communication research unit of IADE, works
with ethnographic, user-research and service-design methods. The team learned through informal
contact that the unit would use an application for mobile ethnography and diary studies. The
project uses that need to ground its requirements. The course briefing does not mention UNIDCOM, so
this framing is the team's own and we do not claim that the unit validated the requirements.

General-purpose tools such as forms, messaging apps or email do not schedule activities, do not
capture context such as time and location in a structured way, and spread personal data across
several services. Commercial platforms such as Indeemo, dscout and EthOS offer this functionality
as a hosted service run by the vendor, which keeps the data in the vendor's infrastructure. A
research unit that must answer to an ethics committee for where participants' photos and voices are
stored has a reason to run the platform itself. In that case, the platform itself must guarantee
that no entry is lost.

The foundations of the method, the existing platforms and the design decisions are in
`06_Dados_Investigacao` (thirteen research files with an index). File
`08-from-research-to-design.md` summarises how the research changed the design.

### Motivation

The project brings together the topics of the five course units of the semester in one system.
Entries that cannot be recorded twice give the distributed systems work a concrete reason to exist.
Deciding when to request each activity is a problem the product needs solved and serves the
artificial intelligence work. The platform also handles personal data, images, voices and
locations, which justify the security and privacy work.

### Objectives

The overall objective is to build a platform where researchers conduct diary studies and
participants record their experiences in a mobile app, even offline. The specific objectives are:

- Build the researcher portal and the participant mobile app, with offline recording.
- Keep the service available, without losing confirmed entries, when a node, the database primary,
  a storage node or a broker node fails, demonstrated with failure tests.
- Plan activity prompts with a constraint satisfaction algorithm implemented by the team.
- Protect participant data with authentication, access control, pseudonymisation and auditing.
- Document the work in the archive structure required by the course.

## Process

### Methodology

The team worked in an agile, iterative way, with the plan kept in a GitHub Project
([Fieldnote - Master Plan](https://github.com/users/Cabacadosinformaticos/projects/7)) linked to
the [repository](https://github.com/Cabacadosinformaticos/fieldnote):

- Each task is an issue with an owner, a start date, a target date, a priority and an effort
  estimate, grouped by area: infrastructure, backend, mobile app, researcher portal, scheduler,
  security and documentation.
- The four deliveries of the semester (pitch, first, second and final) are milestones. Tasks were
  planned backwards from the date of each one.
- The board shows what is to do, in progress and done. The team updated it as work progressed and
  reviewed it before each delivery to adjust the plan.
- Both members contributed to the repository, so each member's work is visible in the history.

The final delivery (presentation on 18 December and submission on 20 December 2026) closes the
complete system: the three nodes spread across three virtual machines, all twelve failure scenarios
verified (with timings measured on the cluster), verification on the authors' phones, the new app
and researcher portal features, the team diary, security hardening and the final version of the
scheduler.

### Tools

| Tool | Use |
|---|---|
| Git and GitHub | Version control, issues and public repository |
| GitHub Projects | Planning with owners, dates, priorities, effort and milestones |
| Docker and Docker Compose | Running the platform on the server or on a laptop |
| Proxmox | The three virtual machines of the cluster |
| Visual Studio Code | Development |
| Figma | Mockups of the app and the researcher portal (68 screens) |
| Mermaid, PlantUML and Graphviz | Diagrams: concept map, use cases, architecture, deployment, data model and sequences |
| uv, pytest and Alembic | Python environments, automated tests and database migrations |
| Expo, EAS and the Android emulator | Building and testing the mobile app (with Expo Application Services, EAS); Android Debug Bridge (`adb`) automates the phone fault test |
| Prometheus and Grafana | Monitoring during the failure tests |
| Failure scripts and load generator | Scripts in `infra/chaos` inject faults and the generator in `tools/loadgen` sends simulated entries and counts losses and duplicates |

### Technologies

| Layer | Technologies |
|---|---|
| Mobile app | React Native, Expo, TypeScript, SQLite |
| Researcher portal | React, Vite, TypeScript |
| Backend | Python 3.12, FastAPI, SQLAlchemy, Alembic; server-sent events for the live researcher portal |
| Scheduler | Python, with a constraint satisfaction solver written by the team |
| Database | PostgreSQL 17, Patroni, etcd |
| Messaging | RabbitMQ with quorum queues |
| File storage | Garage (S3 compatible) |
| Media processing | ffmpeg, an open-source tool that converts audio and video; creates thumbnails and converts phone videos to one common format |
| Access and routing | Tailscale (two gateway containers with HTTPS) and Traefik |
| Push notifications | Expo Push |
| Weather | Open-Meteo, queried from the phone for entries with location |
| Drawing, gallery and route | react-native-svg, react-native-view-shot, expo-image-picker, expo-location |
| Backup | Archives of the database and the media bucket, encrypted with a public key (RSA-OAEP for the key, AES-256-GCM for the data) and copied to a separate container on a second Proxmox server |

All five course units validated the design: the Artificial Intelligence lecturer approved the
scheduler on 1 October 2026, the Distributed Systems lecturer approved the architecture and the
stack on 5 October 2026, the Software Engineering lecturer approved the project on 7 October 2026,
the Projeto de Desenvolvimento de Software lecturer approved the complete repository from the UML
models to the stack, and the Information Security lecturers validated the security design.

### Team structure

| Member | Main responsibilities |
|---|---|
| Tiago Manuel Antunes Cabaça (20241185) | Infrastructure and failure tests, API and data model, offline synchronisation in the app, scheduler and security |
| César de Oliveira Rodrigues (20240449) | Researcher and administrator portal, app screens, requirements and UML with Tiago, archive and images |

The plan is kept in the GitHub Project, with one issue per task, owner, dates, priority, effort
estimate and one milestone per delivery. Both members contribute to the repository and the history
shows the work of both. Tiago focuses on infrastructure, backend, security, the scheduler and
failure testing, which form the critical chain on which the rest depends. César focuses on the
researcher portal, app screens and requirements and UML documentation.

## Results

Fieldnote is built and runs on the team's Proxmox host across three virtual machines, one per node.
The same project starts on a single host or on a laptop with Docker Compose.

### Description of the solution

| Part | What it does |
|---|---|
| `services/api` | FastAPI REST API: studies, activities, participants, entries, signed upload URLs, server-sent events for the researcher portal, export, auditing and erasure; an outbox relay publishes events to RabbitMQ without losing any between the database and the broker |
| `services/scheduler` | Constraint satisfaction scheduler and push notifications; two replicas, one holding the lease and the other ready to take over |
| `services/media-worker` | ffmpeg thumbnails, video conversion to one common format and removal of location metadata from media files |
| `services/backup` | Daily backup of the database and the media bucket, encrypted with a public key so the cluster cannot decrypt it, including restore |
| `apps/dashboard` | React researcher portal for researchers and administrators, served by the API replicas |
| `apps/mobile` | Expo app with a local SQLite queue; knows both gateways and retries on the second when the first fails |
| `infra/deploy` | Docker Compose setups for development, the single-host cluster and the three virtual machines (orchestrated by `cluster.sh`): Patroni and etcd, RabbitMQ quorum queues, Garage with three zones, three API replicas, two Tailscale gateways, Prometheus and Grafana |
| `infra/backup-offsite` | Scripts for the separate container on a second Proxmox server that pulls and verifies the encrypted backups and holds the private key |
| `infra/chaos`, `tools/loadgen`, `tools/demo-data` | Failure scripts, a load generator that reports lost or duplicated entries, and a demonstration study with generated data |

The design is documented in `04_Documentacao_Tecnica` and the 68 mockups of the app and the
researcher portal are in `05_Artefactos/mockups`.

Clients reach the platform through two Tailscale gateways, each with an HTTPS certificate and a
Traefik instance. Each gateway routes requests to the three stateless API replicas. The API writes
to PostgreSQL and publishes events to RabbitMQ through a transactional outbox. The media worker
creates thumbnails, converts videos and removes metadata. The scheduler plans and sends prompts,
with two replicas of which one is active. Access is limited to devices on the project's Tailscale
network.

The platform runs on three virtual machines of the team's Proxmox host, one per node. Each virtual
machine holds its own containers and volumes, one API replica and one member of each data cluster,
so powering off a virtual machine tests the loss of an entire node. PostgreSQL uses Patroni and
etcd to elect a new primary, RabbitMQ replicates quorum queues and Garage stores three copies of
every file. Cluster members find each other by service name. The physical Proxmox host is a
declared single point of failure.

The mobile app is built in React Native with Expo and TypeScript, in Portuguese, and was built and
tested on Android. It has four tabs: Hoje, Registos, Horas and Estudos. It stores entries in a
local SQLite queue. Each entry receives a UUID and a content hash on the phone so resending never
creates duplicates: the API answers 200 to an identical resend and 409 to a resend with different
content. Files go straight to object storage through signed URLs. Local notifications back up push
notifications. The researcher portal is built in React with Vite and TypeScript and is served by
the API replicas. It receives new entries live via server-sent events and, when the connection
drops, requests entries since the last one shown.

Data is stored in PostgreSQL 17 and files in Garage; the database keeps only references. The model
follows diary-study vocabulary: a study defines activities, the scheduler turns activities into
prompts for each participant, and participants respond with entries.

The scheduler formulates daily planning as a constraint satisfaction problem (Russell and Norvig,
2021). Variables are prompts (participant, activity, occurrence) and domains are 15-minute slots.
Constraints are availability, activity window, minimum gap between prompts to the same participant,
maximum prompts per day and maximum prompts in the same slot across the study. Arc consistency
(AC-3) runs before search and identifies minimum-gap conflicts without pruning domains, leaving the
choice of which prompt to omit to the search. Branch and bound uses an upper bound computed from
those conflicts. Backtracking search picks the prompt with fewest valid slots first (MRV), tries
the slot that constrains others least first (LCV), applies forward checking and stops at a
per-study node budget, returning the best plan found. The score includes a receptivity term
favouring the part of the day in which the participant has answered most often. The scheduler also
weights load by entry type and shares capacity across studies. Any prompt that does not fit is
marked unplanned with its reason.

Participants need no account: they join with a code and receive a revocable 256-bit per-study
device credential. Name and email live in a separate table, with every read audited. Researcher
passwords are stored with Argon2id and accounts lock after repeated failed attempts. Administrators
use TOTP two-factor authentication and can reset another account's TOTP enrolment. Files are
accessed via signed URLs valid for 10 minutes, and location metadata is stripped from photos,
videos and audio; location is stored as an entry field only when requested by the activity. The
audit log is append-only, enforced by the database. Each service connects with its own database
role. Backups are encrypted with a public key and copied to a separate container on a second
Proxmox server that holds the private key. Erasure requested in the app hides data at once,
excludes it from new backups and permanently deletes database rows and storage files on day 7;
backups are kept 6 days on the cluster and 7 days off-host.

Fault tolerance was measured with the failure scripts on the server. All twelve scenarios pass.
The nine server scenarios (FS1 to FS7, FS10 and FS11) ran four times each on a single virtual
machine (36 of 36 passed, first run on 9 November 2026) and four times each on the three-VM
topology on 9 December 2026 (36 of 36 passed). First attempts at scenarios 5, 7 and 10 on the
three virtual machines failed only because of bugs in the test scripts, since fixed. Scenario 12
(powering off a whole virtual machine) ran once for node 1 and once for node 2 on 9 December 2026.
In the table below, the first nine rows summarise the four runs on a single virtual machine, and
the final two rows report the three-VM topology:

| Scenario | Measured result |
|---|---|
| FS1 (kill an API container) | Gateway 1 answers again in 1.7 s and gateway 2 in 1.3 s (1.1 to 2.8 s); all three APIs healthy 9.7 s after restart |
| FS2 (stop data and API containers of a node) | The other two keep leader and synchronous replica; the node rejoins in 9.2 s (9.1 to 9.3 s) |
| FS3 (kill the database leader) | New leader in 27.2 s (23.8 to 31.4 s); old leader returns as replica and cluster is complete in 31.0 s |
| FS4 (kill the synchronous replica) | New synchronous replica in 9.5 s (8.4 to 9.9 s), 0 failed requests |
| FS5 (kill a Garage node during uploads) | Over four runs, 119 photo entries sent, 119 confirmed, 0 lost and 0 duplicated; Garage back to 3 of 3 nodes in 3.1 s (2.5 to 4.7 s) |
| FS6 (kill a RabbitMQ broker node) | Leaves active set in 0.6 s; rejoins in 5.1 s (4.0 to 5.6 s) |
| FS7 (isolate a node from the network) | Remaining pair keeps working; node rejoins 4.3 s (1.6 to 6.9 s) after reconnection |
| FS10 (stop gateway 1 under ten simulated phones) | Clients retry on gateway 2 in under 1 ms; over four runs, 480 sent, 480 confirmed, 0 lost and 0 duplicated; gateway 1 back in 2.0 s |
| FS11 (kill the active scheduler) | Standby replica takes over in 13.5 s (12.3 to 15.2 s), no duplicate plan |
| FS9 (restore encrypted backup) | Passes on the development stack; a cluster archive was also decrypted and restored on the separate container on a second Proxmox server |
| FS8 (phone in airplane mode) | Passes on the Android emulator: 3 entries recorded offline reach the server about 2 s after connectivity returns, each once; also passed on both authors' phones on 14 December 2026 (without timings) |
| FS1 to FS7, FS10 and FS11 on the three VMs | Four runs of each scenario on 9 December 2026, all passed (36 of 36): new database leader in 27.9 s (23.7 to 31.6 s), new synchronous replica in 8.8 s, 322 of 322 photo entries confirmed with a storage node stopped, broker back in 12.3 s, node 3 partition healed in 16.8 s, 480 of 480 entries confirmed with gateway 1 stopped, and standby scheduler active in 16.9 s |
| FS12 (power off a whole virtual machine) | Single runs on 9 December 2026 on the virtual machines of node 1 and node 2: surviving nodes keep serving and a new database leader is elected in 36.0 s and 42.8 s |

On the three-VM topology, timings for scenarios 1 to 7, 10 and 11 are means of four runs; scenario
12 ran once per virtual machine, so its values are single runs. On 14 December 2026, both authors
verified airplane mode (FS8), push notifications with the app closed, the camera and the microphone
on their own Android phones; all checks passed, without timings.

### Main features

- Researchers create studies and activities, invite participants with personal codes, poster codes
  (with optional approval) or the volunteer pool, follow adherence and entries live, tag and filter
  entries, and export CSV tables with media files, all or by type.
- Researchers can also send an activity immediately to chosen participants, save activities as
  templates, keep a field notebook outside any study, consult the study overview and rely on
  automatic closing after the end date.
- Participants join by QR code or typed code, accept informed consent, declare availability,
  receive prompts and record text, photo, video, audio, scale, choice or drawing entries with time
  and, when requested, location, route and weather, or pick an image from the gallery. Local
  notifications back up push. They can join several studies, create an optional account, leave a
  study and erase their data.
- Administrators manage researcher accounts, consult the audit log, see the volunteer pool in
  aggregate, handle erasure requests confirmed with a one-time code and can reset another account's
  TOTP enrolment.
- A team diary, for studies of kind `team`, lets each researcher pair their phone via a QR code in
  the researcher portal, keep their own tabs in a shared notebook and write notes with title, text,
  date and time, location, weather, photos, video, audio and drawings, or record conversations with
  timestamped marks. It works offline and syncs with versions and conflict copies. Every member
  reads all notes and only the owner of a tab can rename or delete it. The researcher portal reads,
  edits and exports the notes. The team diary has been deployed on the cluster since 15 December
  2026 and was verified through its API (pairing, sync through both gateways and editing in the
  researcher portal); on mobile it was tested on the emulator and is not part of the measured fault
  scenarios.
- Each entry carries a UUID created on the phone, so resending after a failure never creates
  duplicates.

### Relevant contributions

- One system joining all five course units, with a traceability matrix linking each requirement to
  use cases, design and verification.
- The constraint satisfaction scheduler, written from scratch with backtracking, forward checking,
  MRV, LCV, AC-3 and branch and bound, with a reproducible evaluation suite
  (`services/scheduler/evaluation/results.md`). On generated studies of 10, 50 and 100 participants
  it breaks no constraint. At 100 participants it plans 332 prompts with no slot over its cap and
  no minimum gap broken, whereas fixed hours plan 258, put 173 prompts above the slot cap and break
  246 minimum-gap pairs. On 300 small studies it matched the exhaustive search optimum every time.
- AC-3 identifies minimum-gap conflicts before search while leaving the choice of which prompt to
  omit to the search, which maximises planned prompts. An upper bound derived from those conflicts
  feeds branch and bound.
- Load weighted by entry type (video: 5; photo, audio and drawing: 2; others: 1), per-slot capacity
  shared across running studies and a receptivity term based on response frequency by part of the
  day. At 100 participants shared capacity halves the weighted peak from 82 to 41 without losing a
  prompt.
- Privacy by design and implementation: identity separated from entries, pseudonymous participants,
  volunteer pool shown only in aggregates, erasure covering backups (new backups omit pending
  erasures and retention never exceeds 7 days), Argon2id passwords, account lockout, short-lived
  signed URLs, removal of location metadata, database-enforced append-only auditing, one database
  role per service and public-key encrypted backups pulled to a separate container on a second
  Proxmox server.
- Supporting research with direct design impact, available in the
  [public repository](https://github.com/Cabacadosinformaticos/fieldnote): because declared and
  actual adherence to paper diaries differed (Stone et al., 2002), Fieldnote records both the
  recording time on the phone and the arrival time at the server.

## Reflection

### Lessons learned

- The architecture assumed the API replicas served the researcher portal, but only on the first
  deployment did we notice nothing served it, and a relative path prevented assets from loading. We
  fixed and tested both.
- Deploying to the server exposed issues hidden on a laptop. A Tailscale container abandons
  interactive login after 60 s and restarts with a new link, so the first links expired. Logging in
  once with `tailscaled` on the same volume and then starting the gateways solved it.
- Two failure scenarios failed with a healthy cluster because the load generator expected HTTP 200
  while the API returned 204. We learned to inspect test-tool errors first.
- One machine had an older TypeScript version than the lock file, hiding errors that only appeared
  on a clean install. Installing from the lock file before building became mandatory.
- Comparing the scheduler against exhaustive search on hundreds of small studies is inexpensive and
  gave a quality measure no single example could provide.
- Measured timings from the failure scripts replaced design estimates; several came in well below
  their targets.
- With two people, infrastructure, backend, security and the scheduler rested on one member. Closing
  scope early while the other member owned the researcher portal and app screens kept it manageable.

### Limitations

- The three nodes run as three virtual machines on one physical Proxmox host. Losing that host, its
  power or its network link is outside the fault model, and starting the stack elsewhere is manual.
  The overlay network between the virtual machines is not encrypted.
- Network failures are simulated by isolating one node from the other two. Packet loss, latency and
  other partitions are not tested.
- The phone fault test (FS8), camera, microphone and push notifications with the app closed were
  verified on the emulator and, on 14 December 2026, on both authors' Android phones (without
  timings). The team diary was verified on the cluster through the API and on the emulator, but not
  yet on a physical phone.
- Weather depends on the external Open-Meteo service, queried by the phone with position rounded to
  about 1 km (limiting precision and requiring an external request).
- No tests were run with real participants, for ethics reasons: all tests use generated data.
- The mobile app was built and tested for Android only.
- Access is limited to devices on the project's Tailscale network.
- Rate limiting counts per gateway with no shared state between the two, and Prometheus alerts
  appear only in Grafana. The media worker, backup and third-party services keep default Linux
  capabilities; the API, outbox relay, scheduler and erasure job run without them and with a
  read-only root filesystem.
- Backup retention is limited to 6 days on the cluster and 7 days off-host, bounding restore to
  that window and making an app-started erasure take up to 7 days to complete everywhere.
- Entries still in the app's local queue are lost if the app is uninstalled before they are sent.
- Most scheduler searches stop at the node budget, so the plan is the best found rather than a
  proven optimum. The effect on participant response rates was not measured, as that requires a
  real study.

### Future work

- Measure FS8 and push delivery timings on physical phones (the 14 December 2026 checks passed
  without timings) and test the team diary on a physical phone.
- Send Prometheus alerts by email or messaging and extend privilege reduction to the remaining
  containers.
- Predict the likelihood of a participant answering at a moment suited to their situation using
  live phone context (the scheduler already uses response rate by part of the day).
- Include the media processing queue in the load model and adjust planned prompts to phone context
  within their slot.
- Transcribe audio entries, display a map of all entries in a study and trigger activities on
  arrival at a place.
- Automatically anonymise faces in exported photos.
- Open the platform to participants outside the project's private network.
- Allow researchers to ask follow-up questions on an entry and participants to complete an entry
  later.

## Images

The high-resolution project images (PNG, lossless, without watermarks, longest side 3,000 px or
more) are stored in `02_Imagens/` and listed with full captions in
[`02_Imagens/captions.md`](../02_Imagens/captions.md). Vector versions (SVG) of all diagrams are
kept in `04_Documentacao_Tecnica/diagrams/`.

| File | Description |
|---|---|
| `02_Imagens/img_01_system-architecture.png` | Component architecture and data flows between clients, gateways, services and data clusters |
| `02_Imagens/img_02_components.png` | Components of the built system and the logical node each one runs on |
| `02_Imagens/img_03_deployment.png` | Deployment on three virtual machines, one per node, with replication between nodes |
| `02_Imagens/img_04_data-model.png` | Data model in PostgreSQL, with every table of the final schema. Dashed lines are logical references without a foreign key |
| `02_Imagens/img_05_domain-classes.png` | UML class diagram of the Fieldnote domain, team diary included |
| `02_Imagens/img_06_use-cases.png` | UML use case diagram: what participants, researchers and administrators do with the platform |
| `02_Imagens/img_07_study-lifecycle.png` | UML activity diagram of the lifecycle of a study |
| `02_Imagens/img_08_entry-submission.png` | Sequence for recording and sending an entry with media, including the offline queue and the outbox |
| `02_Imagens/img_09_database-failover.png` | Sequence for the automatic failover of the PostgreSQL primary |
| `02_Imagens/img_10_processo-trabalho.png` | Work process: commits per week on the main branch by author, and GitHub issues per milestone |
| `02_Imagens/img_11_mockups-app.png` | High-fidelity mockups of the participant app: welcome, invitation, consent, Today and a photo entry |
| `02_Imagens/img_12_app-uso-diario.png` | Final participant app on Android: Today with an open prompt, a photo entry and a scale entry |
| `02_Imagens/img_13_app-diario-equipa.png` | Final app, team diary: a conversation with time marks, own notes and the notes of the team |
| `02_Imagens/img_14_portal-02-visao-geral.png` | Researcher portal: overview of the demonstration study |
| `02_Imagens/img_15_portal-plano-registos.png` | Researcher portal: the plan of the day computed by the scheduler, and the entries with a photo entry open |
| `02_Imagens/img_16_fault-times-vm.png` | Recovery times of the fault scenarios with one virtual machine per node: mean of four runs, with the minimum and the maximum (9 December 2026) |

The 68 Figma mockups are in `05_Artefactos/mockups/`, and the full set of final app and
researcher portal captures (with Creative Commons image attributions) is in
`05_Artefactos/captures/final/`.

## Technical files

- **System architecture:** `04_Documentacao_Tecnica/architecture.md`,
  `04_Documentacao_Tecnica/fault-model.md`, `04_Documentacao_Tecnica/security.md`,
  `04_Documentacao_Tecnica/scheduler.md` and diagrams `system-architecture.svg`, `components.svg`,
  `deployment.svg`, `entry-submission.svg` and `database-failover.svg` in
  `04_Documentacao_Tecnica/diagrams/`.
- **UML diagrams:** `04_Documentacao_Tecnica/domain-model.md`,
  `04_Documentacao_Tecnica/requirements/use-cases.md` and diagrams `use-cases.svg`,
  `domain-classes.svg` and `study-lifecycle.svg` in `04_Documentacao_Tecnica/diagrams/`.
- **Database structure:** `04_Documentacao_Tecnica/data-model.md`,
  `04_Documentacao_Tecnica/diagrams/data-model.svg` and `05_Artefactos/schema.sql`.
- **Application captures:** `05_Artefactos/captures/final/` and `02_Imagens/`.
- **GitHub repository:** [https://github.com/Cabacadosinformaticos/fieldnote](https://github.com/Cabacadosinformaticos/fieldnote)
  (project plan at [Fieldnote - Master Plan](https://github.com/users/Cabacadosinformaticos/projects/7)).

## Annexes

### Annex A. Student identification

| Full name | Student number | Degree | Curricular year | Institutional contact |
|---|---|---|---|---|
| Tiago Manuel Antunes Cabaça | 20241185 | Licenciatura em Engenharia Informática | 3rd | 20241185@iade.pt |
| César de Oliveira Rodrigues | 20240449 | Licenciatura em Engenharia Informática | 3rd | 20240449@iade.pt |

### Annex B. Lecturers and design validation

| Course unit | Lecturers | Design status |
|---|---|---|
| Projeto de Desenvolvimento de Software | Rui Pascoal, Miguel Boavida | Complete repository approved, from UML models to stack |
| Engenharia de Software | Rui Ramos | Project approved on 7 October 2026 |
| Sistemas Distribuídos | Pedro Rosa | Architecture and stack approved on 5 October 2026 |
| Inteligência Artificial | Samuel Gomes | Scheduler approved on 1 October 2026 |
| Segurança Informática | Sérgio Nunes, Pedro Brandão | Security design validated |

### Annex C. Project archive in the repository

The archive follows the folder structure required by the course, from `00_Identificacao` to
`07_Autorizacoes`. Technical documentation is in `04_Documentacao_Tecnica/`, artefacts in
`05_Artefactos/` and supporting research and test results in `06_Dados_Investigacao/`.

## References

- Russell, S. and Norvig, P. (2021). *Artificial Intelligence: A Modern Approach*, 4th edition. Pearson.
- Stone, A. A., Shiffman, S., Schwartz, J. E., Broderick, J. E. and Hufford, M. R. (2002). Patient non-compliance with paper diaries. *BMJ*, 324(7347), 1193–1194.
