# Fieldnote

## Project title

Fieldnote: a distributed platform for mobile ethnography and diary studies

## Academic year

2026-2027

## Semester

5th semester

## Degree

BSc in Computer Engineering (Licenciatura em Engenharia Informática)\
IADE, Universidade Europeia

## Course units

- Projeto de Desenvolvimento de Software
- Engenharia de Software
- Sistemas Distribuídos
- Inteligência Artificial
- Segurança Informática

## Lecturers

| Course unit | Lecturers |
|---|---|
| Projeto de Desenvolvimento de Software | Rui Pascoal, Miguel Boavida |
| Engenharia de Software | Rui Ramos |
| Sistemas Distribuídos | Pedro Rosa |
| Inteligência Artificial | Samuel Gomes |
| Segurança Informática | Sérgio Nunes, Pedro Brandão |

## Students

| Full name | Student number | Degree | Year | Institutional contact |
|---|---|---|---|---|
| Tiago Manuel Antunes Cabaça | 20241185 | Computer Engineering | 3rd | 20241185@iade.pt |
| César de Oliveira Rodrigues | 20240449 | Computer Engineering | 3rd | 20240449@iade.pt |

## Keywords

Mobile ethnography, diary studies, distributed systems, fault tolerance, replication, constraint
satisfaction, offline-first mobile app, user research.

## Technologies

React Native, Expo, React, TypeScript, Python, FastAPI, PostgreSQL, Patroni, etcd, RabbitMQ,
Garage, Traefik, Tailscale, Docker Compose, Prometheus, Grafana.

## Lecturer approvals

The team's notes record that the Artificial Intelligence lecturer approved the constraint satisfaction scheduler on 1 October
2026, the Distributed Systems lecturer the architecture and the stack on 5 October 2026, the Software Engineering lecturer
the project on 7 October 2026, and the Projeto de Desenvolvimento de Software lecturer the repository structure and the
stack. No written record of them is kept in the archive, and they refer to the design at the first delivery, not to the final
delivery. The security design is not recorded as validated by the Information
Security lecturers.

## Short summary

Fieldnote is a distributed platform for mobile ethnography and diary studies. Researchers create studies and activities in a web dashboard, invite participants by code, poster or a volunteer pool, and follow entries and adherence in real time. Participants use an Android app to receive activities and record text, photo, video, audio, drawing, scale or choice entries with date and time, even offline. An entry recorded in the moment cannot be collected again, so the backend runs as three nodes, one per virtual machine, with a replicated database, message broker and file storage. In the failure tests the database leader was replaced in 27.2 s on average and no entry was lost when a gateway or a storage node failed. A constraint satisfaction solver plans when to send each activity to each participant. The final delivery runs on the team's own server; tests used generated data, not real participants.
