#!/usr/bin/env python3
"""Check a backup's format header without importing the backup service.

Used by pull-backups.sh (and manually during recovery) so offsite hosts only
need Python's stdlib to verify downloaded .fnb archives.
"""

from __future__ import annotations

import sys
from pathlib import Path

MAGIC_V1 = b"FNBACKUP1\n"
MAGIC_V2 = b"FNBACKUP2\n"
KEY_ID_LENGTH = 16
MAX_WRAPPED_KEY_LENGTH = 1024
HEX_DIGITS = b"0123456789abcdef"


def inspect(path: Path) -> str:
    """Return a short description after validating the archive header fields."""
    with path.open("rb") as archive:
        magic = archive.read(len(MAGIC_V2))
        if magic == MAGIC_V1:
            # v1 archives used the single raw backup key directly without a key id
            return "FNBACKUP1 key_id=none"
        if magic != MAGIC_V2:
            raise ValueError("header is not FNBACKUP1 or FNBACKUP2")

        key_id = archive.read(KEY_ID_LENGTH)
        if len(key_id) != KEY_ID_LENGTH or any(byte not in HEX_DIGITS for byte in key_id):
            raise ValueError("FNBACKUP2 header has an invalid key id")

        # 2-byte big-endian length prefix precedes the wrapped data-encryption key
        wrapped_length = archive.read(2)
        if len(wrapped_length) != 2:
            raise ValueError("FNBACKUP2 header is truncated")
        wrapped_size = int.from_bytes(wrapped_length, "big")
        if wrapped_size == 0 or wrapped_size > MAX_WRAPPED_KEY_LENGTH:
            raise ValueError("FNBACKUP2 header has an invalid wrapped key length")
        if len(archive.read(wrapped_size)) != wrapped_size:
            raise ValueError("FNBACKUP2 header is truncated")

    return f"FNBACKUP2 key_id={key_id.decode('ascii')}"


def main() -> int:
    """Check one archive and return non-zero for unknown or malformed headers."""
    if len(sys.argv) != 2:
        print(f"usage: {Path(sys.argv[0]).name} <archive>", file=sys.stderr)
        return 2  # exit 2 for bad CLI usage, 1 for unreadable/corrupt archive
    try:
        description = inspect(Path(sys.argv[1]))
    except (OSError, ValueError) as exc:
        print(f"invalid backup: {exc}", file=sys.stderr)
        return 1

    print(description)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
