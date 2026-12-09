"""Print the public metadata from a Fieldnote backup archive."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from backup.crypto import inspect_archive_header
from backup.errors import ArchiveError


def main() -> int:
    """Validate an archive header and print its format, key id and file size."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    arguments = parser.parse_args()

    try:
        with arguments.archive.open("rb") as source:
            header = inspect_archive_header(source)
        size = arguments.archive.stat().st_size
    except (OSError, ArchiveError) as exc:
        print(f"cannot inspect archive: {exc}", file=sys.stderr)
        return 1

    print(
        f"format=FNBACKUP{header.version} "
        f"key_id={header.key_id or 'none'} size={size}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
