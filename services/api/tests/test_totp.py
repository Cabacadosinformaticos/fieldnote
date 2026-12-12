"""Tests for TOTP verification against RFC 6238 and replay protection."""

import base64
from datetime import UTC, datetime

from app.security.totp import verify_code


def test_verify_code_matches_rfc_6238_six_digit_vector() -> None:
    """Check the standard RFC 6238 SHA-1 test vector at t=59s (step 1)."""
    # Strip base32 padding since stored secrets omit '='.
    secret = base64.b32encode(b"12345678901234567890").decode("ascii").rstrip("=")

    result = verify_code(secret, "287082", datetime.fromtimestamp(59, UTC))

    # Must return the matched step as an int, not a bool.
    assert type(result) is int and result == 1


def test_verify_code_rejects_a_step_that_was_already_used() -> None:
    """Reject a valid TOTP code if its 30s time step was already consumed."""
    secret = base64.b32encode(b"12345678901234567890").decode("ascii").rstrip("=")
    at = datetime.fromtimestamp(59, UTC)

    assert verify_code(secret, "287082", at, last_step=1) is None

