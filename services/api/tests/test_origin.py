"""Tests for client IP extraction behind Traefik (X-Forwarded-For parsing and fallbacks)."""

from starlette.requests import Request

from app.security import origin

PEER = ("10.0.0.1", 1234)


def _request(forwarded: str | None = None, client: tuple[str, int] | None = PEER) -> Request:
    """Build a minimal Starlette ASGI Request with optional X-Forwarded-For and peer."""
    headers = [] if forwarded is None else [(b"x-forwarded-for", forwarded.encode("latin-1"))]
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/api/v1/health",
            "headers": headers,
            "client": client,
            "scheme": "https",
            "query_string": b"",
            "server": ("testserver", 443),
        }
    )


def test_a_valid_forwarded_address_is_used() -> None:
    """A single valid IP in X-Forwarded-For overrides the proxy peer address."""
    assert origin._address(_request("192.0.2.10")) == "192.0.2.10"


def test_the_address_traefik_appended_is_the_rightmost_entry() -> None:
    """Take the rightmost entry because Traefik appends the real client IP after any client-supplied prefix."""
    assert origin._address(_request("203.0.113.41, 10.0.0.9")) == "10.0.0.9"


def test_an_ipv6_address_is_normalised() -> None:
    """IPv6 addresses are canonicalised so rate-limit hashes stay consistent across representations."""
    assert origin._address(_request("2001:0db8:0:0:0:0:0:1")) == "2001:db8::1"


def test_junk_falls_back_to_the_peer() -> None:
    """Malformed X-Forwarded-For headers safely fall back to the TCP peer address."""
    assert origin._address(_request("not-an-address")) == "10.0.0.1"


def test_a_valid_earlier_entry_does_not_rescue_a_junk_last_entry() -> None:
    """Never walk backwards to an earlier spoofed IP when the rightmost proxy entry is invalid."""
    assert origin._address(_request("192.0.2.10, junk")) == "10.0.0.1"


def test_an_over_long_header_is_ignored() -> None:
    """Oversized X-Forwarded-For headers are ignored to avoid expensive parsing on garbage input."""
    assert origin._address(_request("192.0.2.10," + "9" * 2000)) == "10.0.0.1"


def test_an_absent_header_uses_the_peer() -> None:
    """Without X-Forwarded-For (direct local calls), return the socket peer IP."""
    assert origin._address(_request()) == "10.0.0.1"


def test_a_missing_peer_gives_no_address() -> None:
    """Return None instead of crashing when ASGI scope has no client tuple."""
    assert origin._address(_request(client=None)) is None


def test_public_client_address_matches_forwarded_or_peer() -> None:
    """Smoke-check the public client_address wrapper across forwarded, peer, and missing-client cases."""
    assert origin.client_address(_request("192.0.2.55")) == "192.0.2.55"
    assert origin.client_address(_request("203.0.113.1, 198.51.100.7")) == "198.51.100.7"
    assert origin.client_address(_request()) == "10.0.0.1"
    assert origin.client_address(_request(client=None)) is None
