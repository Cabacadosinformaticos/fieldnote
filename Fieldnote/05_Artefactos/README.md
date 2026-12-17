# Artefacts

Source code, design files, assets and database of the final delivery.

## Repository

- Git repository: https://github.com/Cabacadosinformaticos/fieldnote (branch `main`). The delivery tag will be named
  `entrega-final` and is created when the delivery is closed; until then the delivery state is the last commit of `main`.
- Layout: `apps/mobile` (Expo app), `apps/dashboard` (researcher and administrator portal), `services/` (API,
  scheduler, media worker, backup), `infra/` (deploy, fault scripts, monitoring), `tools/loadgen`.
- How to run it: the `README.md` at the root of the repository.

## Contents of this folder

| Item | What it is |
|---|---|
| [schema.sql](schema.sql) | Database schema in SQL, up to migration `0015_team_diary`, generated from the Alembic migrations with `alembic upgrade head --sql`. The source of truth is `services/api/migrations/versions` |
| [assets/](assets/) | Logo (light and dark SVG) and the app icon |
| [captures/](captures) | Screenshots of the November prototype and the charts of the fault recovery times; the screens of the final app and portal are in [captures/final/](captures/final/README.md) |
| [mockups/](mockups/README.md) | 68 high-fidelity mockups (app and portal), the approved design |
| [posters/](posters) | Study poster and A1 project poster |
| [presentations/](presentations) | Slides of the first delivery and the summaries |

The data model diagram is in `../04_Documentacao_Tecnica/diagrams/data-model.svg`. The editable sources of the mockups
are not kept in this archive.
