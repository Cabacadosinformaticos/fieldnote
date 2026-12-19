<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
    <img src=".github/assets/logo-light.svg" alt="Fieldnote" width="420">
  </picture>
</p>

<p align="center">
  Distributed, fault-tolerant platform for mobile ethnography and diary studies.
</p>

<p align="center">
  <img alt="Status: final delivery" src="https://img.shields.io/badge/status-final%20delivery-green">
  <img alt="License: all rights reserved" src="https://img.shields.io/badge/license-all%20rights%20reserved-lightgrey">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white">
  <img alt="Python" src="https://img.shields.io/badge/Python%203.12-3776AB?logo=python&logoColor=white">
  <img alt="React Native" src="https://img.shields.io/badge/React%20Native-20232A?logo=react&logoColor=61DAFB">
  <img alt="Expo" src="https://img.shields.io/badge/Expo-000020?logo=expo&logoColor=white">
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white">
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL%2017-4169E1?logo=postgresql&logoColor=white">
  <img alt="RabbitMQ" src="https://img.shields.io/badge/RabbitMQ-FF6600?logo=rabbitmq&logoColor=white">
  <img alt="Docker" src="https://img.shields.io/badge/Docker%20Compose-2496ED?logo=docker&logoColor=white">
  <img alt="Tailscale" src="https://img.shields.io/badge/Tailscale-242424?logo=tailscale&logoColor=white">
</p>

Researchers create studies, define activities and follow participants in real time. Participants
use a mobile app to receive activities and record their experiences where and when they happen,
as text, photo, video, audio, drawing, scale or choice entries, with the time and, when the study
asks for it, the location, the route and the weather attached. The interface of the app and the
dashboard is in Portuguese only.

L-EI multidisciplinary project, 2026-2027: 5th semester of the BSc in Computer Engineering at
IADE, Universidade Europeia. Based on proposal 11 of the project briefing ("Plataforma
Distribuída para Mobile Ethnography e Diary Studies").

## The result

<p align="center">
  <img src=".github/assets/readme/app-join.png" alt="Participant app: invitation, consent, hours and the Today screen" width="49%">
  <img src=".github/assets/readme/app-record.png" alt="Participant app: photo, scale and audio entries, and an entry saved offline" width="49%">
</p>
<p align="center">
  <img src=".github/assets/readme/portal.png" alt="Researcher portal: overview, activities, plan of the day and entries" width="49%">
  <img src=".github/assets/readme/team-diary.png" alt="Team diary in the app and in the portal" width="49%">
</p>

Two short videos show it running: a [demonstration](Fieldnote/03_Videos/fieldnote-explainer-en.mp4) (2:27) and a
[presentation for researchers](Fieldnote/03_Videos/fieldnote-promo-en.mp4) (0:44).

## Status

Final delivery, 17 December 2026. The API, the scheduler, the media worker, the researcher
dashboard and the participant app run against the development stack and against the cluster,
which is deployed as three virtual machines, one for each node, on one Proxmox host and reached
through two Tailscale gateways with HTTPS. All twelve failure scenarios of the fault model have
been run; on the final three-VM topology scenarios 1 to 7, 10 and 11 passed four times each and
scenario 12 (power off a whole virtual machine) once for each of two VMs. The backups are encrypted with a public key on the cluster and pulled
to a second server, which holds the private key and has a documented restore drill. The cleanup of
abandoned uploads is implemented. The scheduler is evaluated with a reproducible suite
(`services/scheduler/evaluation/results.md`).

Not done: encryption at rest of the live data, sending the Prometheus alerts outside Grafana, and
tests with real participants (for ethics reasons, the tests use generated data). Push notifications with the app closed, the camera and the microphone
were checked on the authors' own phones on 14 December 2026 and every check passed; no timings were measured. The
app is built for Android only. The work plan, with owners and dates for every task, is in the
[Fieldnote - Master Plan](https://github.com/users/Cabacadosinformaticos/projects/7) project.

| Delivery | Presentation | Submission | Scope |
|---|---|---|---|
| First delivery | 9 October 2026 (pitch) | 11 October 2026 | Idea, requirements, use cases, architecture, fault model, mockups, descriptive report |
| Second delivery | 13 November 2026 | 15 November 2026 | Working prototype of the distributed stack, app and dashboard |
| Final delivery | 18 December 2026 | 20 December 2026 | Complete platform and fault tolerance demonstration |

## Why a distributed system

An entry recorded in the moment cannot be collected again later. If the platform loses it, the
data point is gone. Answers also arrive in bursts, often with photos, audio or video, whenever an
activity goes out to many participants at once, and a study runs for weeks without a maintenance
window. Fieldnote therefore replicates its services, database, message broker and file storage,
and the app keeps entries in a local queue while it has no network.

## Features

| Participant (mobile app) | Researcher (web dashboard) | Administrator |
|---|---|---|
| Join a study by QR code, typed code or volunteer pool invitation | Create and configure studies | Manage researcher accounts |
| Accept the informed consent | Define activities and schedule rules | Oversee all studies |
| Declare daily availability | Invite participants with personal codes | Consult the audit log |
| Receive activities, with local notifications when the push does not arrive | Recruit with reusable poster codes, with optional approval | Handle data erasure requests |
| Record text, photo, video, audio, scale, choice or drawing entries with time and, when asked, location, route and weather, or pick a picture from the gallery | Recruit from the volunteer pool by criteria (counts only) | See the volunteer pool in aggregate |
| Record offline and send later | Follow adherence and entries in real time, with the study overview | Reset the TOTP enrolment of a user |
| Take part in several studies on one phone | Tag and filter entries | |
| Read the accepted consent again, and the privacy policy of the app | Send an activity now to chosen participants | |
| | Reuse activities as templates | |
| | Keep a field notebook outside any study | |
| | Run a team field diary: pair researchers' phones, read, edit and export the team's notes | |
| | Close studies automatically after their end date | |
| Create an optional account to recover studies on a new phone | Export data as CSV with a media archive, routes and weather | |
| Leave a study or erase own data from the app | | |

A study can also be of kind `team`, a shared field diary for the researchers of a project. Each researcher pairs their own phone with a QR code shown in the portal and keeps their own tabs in a team notebook, with notes that have a title, text, date and time, location, weather, photos, video, audio and drawings, or a recorded conversation with timestamped marks. The notebook works offline and syncs with versions and conflict copies. Every member reads all the notes, only the owner of a tab can rename or delete it, and the portal reads, edits and exports the notes. The diary was checked on a staging stack with the Android emulator and, on 15 December 2026, through the API on the cluster (pairing, sync through both gateways, editing in the portal), but not yet on a physical phone; the fault scenarios do not cover it.

## Run it locally

Requirements: Docker Desktop with Compose, Python 3.12, [`uv`](https://docs.astral.sh/uv/)
(install it first), Node.js 24 and, for the app, the Android emulator or a phone with Expo. From a
Windows host use `127.0.0.1`, not `localhost`. The development stack publishes ports 8080 (gateway),
5432 (PostgreSQL), 3000, 9090 and 8025 on `127.0.0.1`; free them before starting it, or
`smoke.sh` talks to whatever else holds port 8080.

```bash
cp infra/deploy/.env.example infra/deploy/.env
mkdir -p infra/deploy/secrets
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -out backup_private.pem   # keep this file off the cluster
openssl pkey -in backup_private.pem -pubout -out infra/deploy/secrets/backup_public.pem
docker compose -f infra/deploy/compose.yaml --profile dev up -d --build --wait
bash infra/deploy/smoke.sh                        # prints SMOKE OK
```

| What | Where |
|---|---|
| API and media gateway | http://127.0.0.1:8080/api/v1 |
| Dashboard | `npm --prefix apps/dashboard run dev`, then http://127.0.0.1:5173 |
| Participant app | `npx expo start` in `apps/mobile` (the emulator reaches the API at `10.0.2.2:8080`) |
| Grafana, Prometheus, Mailpit | http://127.0.0.1:3000, http://127.0.0.1:9090, http://127.0.0.1:8025 |
| Demonstration study | `tools/demo-data/README.md` |

Install the client dependencies with `npm ci` in `apps/dashboard` and `npm ci --legacy-peer-deps`
in `apps/mobile` (the mobile app uses TypeScript 6, which `openapi-typescript` does not list as a
peer yet; `apps/mobile/.npmrc` sets the flag for you).

### Run the tests

```bash
cd services/api && uv run pytest -q            # needs the dev stack (PostgreSQL on 127.0.0.1:5432)
cd services/scheduler && uv run pytest -q      # also needs the dev stack
cd services/media-worker && uv run pytest -q
cd services/backup && uv run pytest -q
cd tools/loadgen && uv run pytest -q
cd services/scheduler && uv run python -m scheduler.evaluation_suite   # scheduler evaluation tables (add --quick for a fast run), no database
npm --prefix apps/dashboard run lint && npm --prefix apps/dashboard run build
cd apps/mobile && npx tsc --noEmit && npx expo lint
```

The single-host cluster (Patroni and etcd, RabbitMQ quorum queues, Garage with three zones, three
API replicas and two gateways on ports 8090 and 8092) starts with
`docker compose -f infra/deploy/compose.cluster.yaml --profile cluster up -d --build --wait`. The
final deployment runs one node on each of three virtual machines: `infra/deploy/cluster.sh` has the
commands `init`, `up`, `status`, `smoke`, `sync` and `stop`, and the failure scripts take
`FIELDNOTE_TARGET=nodes bash infra/chaos/fsN-*.sh` to act on the virtual machines. The two
Tailscale gateway containers need a one-time login on a new host; see `infra/deploy/README.md`.
`infra/backup-offsite/` holds the scripts for the second machine that pulls the encrypted backups.
The failure scenarios of the fault model are scripts in `infra/chaos/`, and `tools/loadgen` sends
entries from simulated phones and reports any lost or duplicated entry. Details:
`infra/deploy/README.md`, `infra/backup-offsite/README.md` and `infra/chaos/README.md`.

## Architecture in brief

The backend runs with Docker Compose as three nodes, one on each of three virtual machines of one
Proxmox host. Each node has an API replica and one member of each data cluster, so powering off a
virtual machine, or stopping all the containers of one node, simulates the loss of a machine. The
same project runs on one host, or on a laptop, if the cluster is unavailable.
Diagrams: [component architecture and deployment](Fieldnote/04_Documentacao_Tecnica/architecture.md),
[all figures with captions](Fieldnote/02_Imagens/captions.md).

| Concern | Design |
|---|---|
| Failures tolerated | Any one node out of three, which includes one virtual machine, or any single container |
| Database | PostgreSQL with Patroni and etcd: automatic failover, strict synchronous replication to one replica, no confirmed entry lost |
| Files | Garage object storage, 3 copies of every file, writes confirmed after 2 |
| Messaging | RabbitMQ quorum queues on 3 nodes; a transactional outbox so no event is lost between the database and the broker |
| Duplicates | Entries carry a UUID created on the phone, so resends after a failure never create duplicates |
| Backups | Encrypted with a public key on the cluster, so the cluster cannot decrypt them, and pulled to a second machine that holds the private key |
| Database roles | One database role for each service; the audit log is append-only in the database |
| Access | Tailscale private network with two gateways; clients switch to the second if the first fails |

The artificial intelligence component plans when to send each activity to each participant as a
constraint satisfaction problem ([scheduler](Fieldnote/04_Documentacao_Tecnica/scheduler.md)),
approved by the Artificial Intelligence lecturer on 1 October 2026.
Security measures are in [security](Fieldnote/04_Documentacao_Tecnica/security.md), and the
failures, with how each is detected and recovered, in the [fault model](Fieldnote/04_Documentacao_Tecnica/fault-model.md).

Measured with the scripts in `infra/chaos/` on the single-VM cluster, 9 November 2026, as the mean of four runs. Scenario 12 (a whole virtual machine powered off) and the four runs of scenarios 1 to 7, 10 and 11 on the three-VM topology are in the fault model. The raw logs of the
first run are in `infra/chaos/results/20261109-2016/`; `python infra/chaos/summarize.py <logs folder> --md`
turns a folder of logs into the mean, min and max table.

| Failure | Result |
|---|---|
| Database leader killed | New leader in 27.2 s (23.8 to 31.4 s) |
| Gateway 1 stopped under traffic from 10 simulated phones | Clients switch to gateway 2; 0 of 480 entries lost |
| Storage node killed during photo uploads | 0 of 119 entries lost |
| Active scheduler killed | Standby takes over in 13.5 s, no duplicate plan |

On generated studies of 10, 50 and 100 participants the scheduler breaks no constraint, while
fixed-hour prompting at 100 participants puts 173 prompts above the slot cap and breaks 246
minimum gaps. On 300 small studies it matched an exhaustive search every time.

## Technology stack

| Layer | Technologies |
|---|---|
| Mobile app | React Native, Expo, TypeScript, SQLite |
| Web dashboard | React, Vite, TypeScript |
| Backend and scheduler | Python 3.12, FastAPI |
| Database | PostgreSQL 17, Patroni, etcd |
| Messaging | RabbitMQ |
| File storage | Garage (S3 compatible) |
| Media processing | ffmpeg |
| Mobile libraries | expo-image-picker (gallery), react-native-svg (drawing), react-native-view-shot (drawing export), expo-location |
| External service | Open-Meteo, called from the phone for the weather |
| Access and routing | Tailscale, Traefik |
| Deployment and monitoring | Docker Compose, Prometheus, Grafana |

The design was reviewed by the lecturers: the Artificial Intelligence lecturer approved the
scheduler on 1 October 2026, the Distributed Systems lecturer approved the architecture and the
stack on 5 October 2026, the Software Engineering lecturer approved the project on 7 October
2026, and the Projeto de Desenvolvimento de Software lecturer approved the whole repository, from
the UML models to the stack. The Information Security lecturers validated the security design in the same
period.

## Documentation

| Document | Contents |
|---|---|
| [Descriptive report](Fieldnote/01_Memoria_Descritiva/memoria.md) | Summary, context, process, results, reflection |
| [Research](Fieldnote/06_Dados_Investigacao/README.md) | Research context (UNIDCOM/IADE), diary studies, mobile ethnography, existing platforms, prompt timing, fault tolerance, privacy, network access, how the research changed the design, interviews with researchers and designers, response scales, accessibility, and visualising entries |
| [Architecture](Fieldnote/04_Documentacao_Tecnica/architecture.md) | Components, deployment, consistency decisions |
| [Fault model](Fieldnote/04_Documentacao_Tecnica/fault-model.md) | Guarantees, detection, recovery, test scenarios |
| [Data model](Fieldnote/04_Documentacao_Tecnica/data-model.md) | Entities, participant identity, design notes |
| [Domain model](Fieldnote/04_Documentacao_Tecnica/domain-model.md) | UML class diagram of the domain and activity diagram of a study |
| [Requirements](Fieldnote/04_Documentacao_Tecnica/requirements/requirements.md) | Functional, non-functional and development requirements, traceability matrix, what is not done, portal pages |
| [Use cases](Fieldnote/04_Documentacao_Tecnica/requirements/use-cases.md) | Textual descriptions of every use case |
| [Personas and scenarios](Fieldnote/04_Documentacao_Tecnica/requirements/personas-and-scenarios.md) | Fictional personas and user scenarios |
| [Scheduler](Fieldnote/04_Documentacao_Tecnica/scheduler.md) | Constraint satisfaction formulation and evaluation |
| [Security](Fieldnote/04_Documentacao_Tecnica/security.md) | Assets and measures |
| [Backup pull and restore](infra/backup-offsite/README.md) | The second machine that pulls the encrypted backups, and the restore drill |
| [Mockups](Fieldnote/05_Artefactos/mockups/README.md) | The 68 screens of the app and the portal, made before the final features |
| [Figures](Fieldnote/02_Imagens/captions.md) | Every figure with its caption |

## Repository layout

```text
fieldnote/
├── apps/                         client applications
│   ├── mobile/                   participant app: React Native + Expo, offline queue in SQLite, drawing, gallery, route and weather, and the team field diary
│   └── dashboard/                researcher and administrator web dashboard: React + Vite
├── services/                     backend services, Python 3.12
│   ├── api/                      REST API, signed upload URLs, server-sent events, outbox relay
│   ├── scheduler/                constraint satisfaction planner and push notifications
│   ├── media-worker/             ffmpeg thumbnails, video conversion, metadata removal
│   └── backup/                   daily backup of the database and the media bucket, encrypted with a public key
├── infra/
│   ├── deploy/                   Docker Compose: single-VM cluster, one-VM-per-node cluster and development stack, networks, gateways
│   ├── backup-offsite/           scripts for the second machine that pulls and verifies the backups
│   └── chaos/                    failure injection scripts for the fault tolerance demonstration
├── tools/
│   ├── demo-data/                demonstration study seeded through the API
│   └── loadgen/                  load generator with loss and duplicate checks
├── Fieldnote/                    project archive, folder names fixed by the course briefing
│   ├── 00_Identificacao/         info.md: project metadata, team, keywords, short summary
│   ├── 01_Memoria_Descritiva/    memoria.md: the descriptive report
│   ├── 02_Imagens/               figures (PNG, 3000 px or more) and their captions
│   ├── 03_Videos/                demonstration and presentation videos
│   ├── 04_Documentacao_Tecnica/  architecture, fault model, data model, scheduler, security, diagrams (SVG and PNG)
│   ├── 05_Artefactos/            presentations, posters and mockups
│   ├── 06_Dados_Investigacao/    research files, one per subject
│   └── 07_Autorizacoes/          consents and authorisations
├── .github/assets/               logo
├── LICENSE
└── README.md
```

The archive folder names are in Portuguese because the course briefing fixes them; their content is in English.

## Team

Tiago Manuel Antunes Cabaça (20241185)\
César de Oliveira Rodrigues (20240449)

BSc in Computer Engineering (Licenciatura em Engenharia Informática)\
IADE, Universidade Europeia

## Course units and lecturers

| Course unit | Lecturers | Focus in this project |
|---|---|---|
| Projeto de Desenvolvimento de Software | Rui Pascoal, Miguel Boavida | Planning, process, deliveries |
| Engenharia de Software | Rui Ramos | Requirements and modelling |
| Sistemas Distribuídos | Pedro Rosa | Distributed architecture, replication, fault tolerance |
| Inteligência Artificial | Samuel Gomes | Activity scheduling as a constraint satisfaction problem |
| Segurança Informática | Sérgio Nunes, Pedro Brandão | Authentication, access control, protection of research data |

## License

Copyright (c) 2026 Tiago Manuel Antunes Cabaça and César de Oliveira Rodrigues. All rights
reserved. See [LICENSE](LICENSE).

This repository is public so that the work can be read, followed and evaluated. It is not open
source.

- You may read the code, the documentation, the diagrams and the mockups on GitHub, and cite them
  with a reference to this repository.
- You may not copy, reuse, modify, distribute or build on any part of this repository, in another
  project, course work, publication or product, academic or commercial, without written permission
  from both authors.
- The lecturers and evaluators of IADE, Universidade Europeia may download, run and copy it for the
  evaluation of the course units.
- IADE and Universidade Europeia may archive, reproduce and exhibit the project archive (the
  `Fieldnote` folder) in exhibitions, books and other academic outputs, with the authors credited.
- Third-party software, libraries, fonts and services used by the project keep their own licenses.

To ask for permission, write to 20241185@iade.pt and 20240449@iade.pt.
