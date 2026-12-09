"""Command line: ``python -m backup run``, ``prune``, ``restore``, ``stats`` and ``download``."""

from __future__ import annotations

import argparse
import json
import logging
import signal
import sys
from collections.abc import Sequence
from pathlib import Path

from backup.config import Settings, load_legacy_key, load_private_key, load_public_key
from backup.errors import BackupError
from backup.job import prune_backups, restore_backup, run_backup, source_stats
from backup.storage import ObjectStorage

logger = logging.getLogger("backup")


def _parser() -> argparse.ArgumentParser:
    """Build the CLI argument parser for all backup subcommands."""
    parser = argparse.ArgumentParser(prog="python -m backup")
    subcommands = parser.add_subparsers(dest="command", required=True)

    subcommands.add_parser("run", help="write one encrypted archive and prune old ones")
    subcommands.add_parser("prune", help="remove expired backup archives without taking a backup")

    restore = subcommands.add_parser("restore", help="restore an archive into this stack")
    restore.add_argument("archive", help="local archive path or key in the backups bucket")
    # The private key is never read by default: the operator has to hand it over for each restore.
    restore.add_argument(
        "--private-key",
        help="PEM RSA private key for v2 archives (or FIELDNOTE_BACKUP_PRIVATE_KEY_FILE)",
    )
    restore.add_argument(
        "--legacy-key",
        help="32-byte symmetric key file, only for old FNBACKUP1 archives",
    )

    subcommands.add_parser("stats", help="print the source counts and pending participants")

    download = subcommands.add_parser("download", help="copy an archive out of the bucket")
    download.add_argument("archive", help="key in the backups bucket")
    download.add_argument("destination", help="local path to write")
    return parser


def _handle_sigterm(signum: int, _frame: object) -> None:
    # Turn SIGTERM into KeyboardInterrupt so finally blocks run on container stop.
    raise KeyboardInterrupt(f"received signal {signum}")


def main(argv: Sequence[str] | None = None) -> int:
    """Run the requested backup subcommand and return a POSIX exit code."""
    logging.basicConfig(
        level=logging.INFO,
        stream=sys.stderr,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    arguments = _parser().parse_args(argv)

    # Map SIGTERM to our handler so Kubernetes/Docker stops clean up temp files cleanly.
    previous_sigterm = None
    installed_sigterm = False
    if hasattr(signal, "SIGTERM"):
        try:
            previous_sigterm = signal.signal(signal.SIGTERM, _handle_sigterm)
            installed_sigterm = True
        except ValueError:
            # signal.signal only works from the main thread.
            installed_sigterm = False

    try:
        settings = Settings()
        storage = ObjectStorage(settings)

        if arguments.command == "prune":
            pruned = prune_backups(settings, storage)
            print(f"pruned: {pruned}")
        elif arguments.command == "stats":
            print(json.dumps(source_stats(settings, storage), sort_keys=True))
        elif arguments.command == "run":
            try:
                public_key = load_public_key(settings.backup_public_key_file)
            except ValueError:
                # Still prune expired archives if the public key is missing or unreadable.
                try:
                    prune_backups(settings, storage)
                except Exception as prune_exc:
                    logger.error("prune after backup key error failed: %s", prune_exc)
                raise
            result = run_backup(settings, storage, public_key)
            manifest = result.manifest
            print(
                "backup: "
                f"archive={result.archive} "
                f"entries={manifest['entries']} "
                f"media_objects={manifest['media_objects']} "
                f"bucket_objects={manifest['bucket_objects']} "
                f"pending_participants={manifest['pending_participants']} "
                f"pruned={result.pruned}"
            )
        elif arguments.command == "restore":
            private_path = arguments.private_key or settings.backup_private_key_file
            if private_path is None and arguments.legacy_key is None:
                raise ValueError(
                    "restore needs the private key: pass --private-key FILE "
                    "(or --legacy-key FILE for an old FNBACKUP1 archive)"
                )
            private_key = load_private_key(Path(private_path)) if private_path else None
            legacy_path = arguments.legacy_key
            legacy_key = load_legacy_key(Path(legacy_path)) if legacy_path else None
            result = restore_backup(
                settings,
                storage,
                arguments.archive,
                private_key=private_key,
                legacy_key=legacy_key,
            )
            print(
                "restore: "
                f"entries={result.entries} "
                f"media_objects={result.media_objects} "
                f"bucket_objects={result.bucket_objects}"
            )
        else:
            # 'download' pulls an archive straight to disk without decrypting it.
            destination = Path(arguments.destination)
            destination.parent.mkdir(parents=True, exist_ok=True)
            storage.download_archive(arguments.archive, destination)
            print(f"downloaded: {destination}")
    except KeyboardInterrupt as exc:
        logger.warning("backup interrupted: %s", exc)
        return 143  # 128 + 15 (SIGTERM) convention for interrupted jobs
    except (BackupError, ValueError, OSError) as exc:
        logger.error("backup command failed: %s", exc)
        return 1
    finally:
        # Restore whatever handler the caller had (matters when main() is invoked in tests).
        if installed_sigterm and previous_sigterm is not None:
            signal.signal(signal.SIGTERM, previous_sigterm)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
