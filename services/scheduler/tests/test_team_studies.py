"""Tests that the scheduler ignores running team diary studies."""

from __future__ import annotations

from collections.abc import Callable
from uuid import UUID

from psycopg import Connection

from scheduler import db


def test_load_running_studies_excludes_team_studies(
    conn: Connection,
    make_study: Callable[..., UUID],
) -> None:
    participants_id = make_study(status="running")
    team_id = make_study(status="running")
    conn.execute("UPDATE study SET kind = 'team' WHERE id = %s", (team_id,))

    loaded_ids = {row.id for row in db.load_running_studies(conn)}

    assert participants_id in loaded_ids
    assert team_id not in loaded_ids
