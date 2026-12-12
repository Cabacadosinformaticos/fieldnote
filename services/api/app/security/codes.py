"""Invite codes, study codes and device tokens, as security.md describes them.

Codes use the 32-symbol Crockford alphabet (no I, L, O or U), so they are easy to read aloud and
to type. A personal code has 12 symbols in three groups of four (about 60 bits) and is stored
only as its SHA-256 hash; a study code has 8 symbols in two groups of four and is stored
readable, because it is printed on a poster. Device tokens are 256 random bits, stored hashed.
"""

import hashlib
import hmac
import secrets

# Crockford's alphabet saves us from "is that an O or a zero?" support calls.
ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
PERSONAL_CODE_LENGTH = 12
STUDY_CODE_LENGTH = 8

# Symbols people confuse when they type a code read from paper.
_LOOKALIKES = str.maketrans({"I": "1", "L": "1", "O": "0", "U": "V"})


def _random_code(length: int) -> str:
    """Generate a CSPRNG code formatted in 4-character hyphenated groups."""
    raw = "".join(secrets.choice(ALPHABET) for _ in range(length))
    return "-".join(raw[i : i + 4] for i in range(0, length, 4))


def generate_personal_code() -> str:
    """12-symbol (~60-bit) single-use code for an invited participant."""
    return _random_code(PERSONAL_CODE_LENGTH)


def generate_study_code() -> str:
    """8-symbol (~40-bit) code for posters and QR links."""
    return _random_code(STUDY_CODE_LENGTH)


def normalize_code(typed: str) -> str | None:
    """Return the canonical form (groups of four joined by hyphens) or None if it is not a code."""
    # Strip spaces/hyphens and map common transcription lookalikes before checking the alphabet.
    compact = "".join(ch for ch in typed.upper() if ch.isalnum()).translate(_LOOKALIKES)
    if len(compact) not in (PERSONAL_CODE_LENGTH, STUDY_CODE_LENGTH):
        return None
    if any(ch not in ALPHABET for ch in compact):
        return None
    return "-".join(compact[i : i + 4] for i in range(0, len(compact), 4))


def is_personal_code(code: str) -> bool:
    """Distinguish a canonical personal code from a study code by symbol count."""
    return len(code.replace("-", "")) == PERSONAL_CODE_LENGTH


def hash_code(code: str) -> str:
    """SHA-256 of the canonical form of a personal code, as stored in invite_code.code_hash."""
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


def generate_device_token() -> str:
    """Generate a 256-bit URL-safe bearer token for participant/account/pool sessions."""
    return secrets.token_urlsafe(32)


def hash_device_token(token: str) -> str:
    """SHA-256 digest stored in the database instead of the raw device token."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def same_hash(a: str, b: str) -> bool:
    """Constant-time hash comparison."""
    return hmac.compare_digest(a, b)
