"""Migration 0015 upgrade and downgrade round-trip test."""

from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import inspect, text

from app.db import engine

API_DIR = Path(__file__).resolve().parent.parent
NEW_TABLES = {"team_device", "team_pairing", "diary_tab", "diary_note", "diary_note_media"}


def _alembic_config() -> Config:
    config = Config(str(API_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(API_DIR / "migrations"))
    return config


def test_migration_0015_upgrade_and_downgrade_round_trip() -> None:
    """Downgrading to 0014 removes team diary tables/column/enum; upgrading restores them."""
    config = _alembic_config()
    engine.dispose()
    try:
        command.downgrade(config, "0014_wave3_features")
        inspector = inspect(engine)
        tables_after_down = set(inspector.get_table_names())
        assert NEW_TABLES.isdisjoint(tables_after_down)
        study_cols_after_down = {col["name"] for col in inspector.get_columns("study")}
        assert "kind" not in study_cols_after_down
        with engine.connect() as conn:
            enum_exists = conn.scalar(
                text("SELECT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'study_kind')")
            )
            assert enum_exists is False

        command.upgrade(config, "head")
        inspector = inspect(engine)
        tables_after_up = set(inspector.get_table_names())
        assert NEW_TABLES.issubset(tables_after_up)
        study_cols_after_up = {col["name"] for col in inspector.get_columns("study")}
        assert "kind" in study_cols_after_up
        with engine.connect() as conn:
            enum_exists = conn.scalar(
                text("SELECT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'study_kind')")
            )
            assert enum_exists is True
    finally:
        command.upgrade(config, "head")
        engine.dispose()
