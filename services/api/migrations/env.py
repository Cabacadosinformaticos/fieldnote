"""Alembic migration environment for the Fieldnote API database.

Reads the database URL from application settings and binds SQLAlchemy's
Base.metadata for both offline SQL generation and online schema runs.
"""

from logging.config import fileConfig

from alembic import context
from sqlalchemy import engine_from_config, pool

from app.config import settings
from app.models import Base

config = context.config

# Load logging config from alembic.ini when running through the CLI.
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

# Percent signs are doubled because the configuration parser treats them as interpolation.
config.set_main_option("sqlalchemy.url", settings.database_url.replace("%", "%%"))

# Exposed for `alembic revision --autogenerate` and metadata diff checks.
target_metadata = Base.metadata


def run_migrations_offline() -> None:
    """Emit migration SQL to stdout without opening a live DB connection."""
    context.configure(
        url=config.get_main_option("sqlalchemy.url"),
        target_metadata=target_metadata,
        literal_binds=True,  # inline bind params so the generated SQL runs standalone
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    """Apply migrations against a live engine using an unpooled connection."""
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,  # short-lived CLI process should not keep idle pool sockets
    )

    with connectable.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            compare_type=True,  # detect column type/length changes during autogenerate
        )

        with context.begin_transaction():
            context.run_migrations()


# Alembic sets offline mode when invoked with `--sql`.
if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
