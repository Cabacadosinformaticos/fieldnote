"""Unit tests for human-readable invite codes, lookalike normalisation, and device token hashing."""

from app.security import codes, tokens


def test_personal_code_shape():
    """Personal codes follow XXXX-XXXX-XXXX and survive round-trip normalisation."""
    code = codes.generate_personal_code()
    assert len(code) == 14 and code.count("-") == 2
    assert codes.normalize_code(code) == code
    assert codes.is_personal_code(code)


def test_study_code_shape():
    """Study codes use the shorter XXXX-XXXX shape and are not mistaken for personal codes."""
    code = codes.generate_study_code()
    assert len(code) == 9 and code.count("-") == 1
    assert not codes.is_personal_code(code)


def test_normalize_accepts_lookalikes_spaces_and_lower_case():
    """Normalisation strips spaces, uppercases, and maps O/I/L/U to 0/1/1/V so typos still work."""
    assert codes.normalize_code(" abcd efgh jkmn ") == "ABCD-EFGH-JKMN"
    assert codes.normalize_code("O1IL-uvwx") == "0111-VVWX"


def test_normalize_rejects_wrong_lengths():
    """Codes that don't match either 8-char or 12-char payload lengths normalise to None."""
    assert codes.normalize_code("ABC") is None
    assert codes.normalize_code("ABCD-EFGH-JK") is None


def test_device_token_hash_matches_the_auth_dependency():
    """Invite acceptance and auth middleware must hash device tokens with the exact same function."""
    token = codes.generate_device_token()
    assert codes.hash_device_token(token) == tokens.hash_token(token)
