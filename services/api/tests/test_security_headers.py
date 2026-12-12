"""Tests for baseline security headers and dashboard CSP (IN-011)."""

import asyncio
from pathlib import Path

import pytest
from fastapi import Response
from fastapi.testclient import TestClient
from starlette.requests import Request

from app import main
from app.main import DASHBOARD_CSP, app

client = TestClient(app)

INDEX = '<!doctype html><div id="root">Fieldnote</div>'


@pytest.fixture
def dashboard(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Point dashboard_dir to a temp static build so SPA and asset routes can be tested."""
    (tmp_path / "assets").mkdir()
    (tmp_path / "assets" / "app.js").write_text("console.log('fieldnote')\n")
    (tmp_path / "index.html").write_text(INDEX)
    monkeypatch.setattr(main.settings, "dashboard_dir", str(tmp_path))
    return tmp_path


def test_health_response_has_baseline_security_headers() -> None:
    """Verify 200 API responses include nosniff and no-referrer headers."""
    response = client.get("/api/v1/health")

    assert response.status_code == 200
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["referrer-policy"] == "no-referrer"


def test_api_error_response_has_baseline_security_headers() -> None:
    """Ensure 404 API error responses still go through the security headers middleware."""
    response = client.get("/api/v1/unknown")

    assert response.status_code == 404
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["referrer-policy"] == "no-referrer"


def test_dashboard_index_has_csp_and_security_headers(dashboard: Path) -> None:
    """Confirm SPA fallback HTML routes attach DASHBOARD_CSP alongside baseline headers."""
    for path in ("/", "/estudos/abc"):
        response = client.get(path)

        assert response.status_code == 200
        assert response.headers["x-content-type-options"] == "nosniff"
        assert response.headers["referrer-policy"] == "no-referrer"
        assert response.headers["content-security-policy"] == DASHBOARD_CSP


def test_dashboard_asset_has_csp_and_security_headers(dashboard: Path) -> None:
    """Confirm static JS assets under /assets/ also carry DASHBOARD_CSP."""
    response = client.get("/assets/app.js")

    assert response.status_code == 200
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["referrer-policy"] == "no-referrer"
    assert response.headers["content-security-policy"] == DASHBOARD_CSP


def test_security_headers_middleware_does_not_overwrite_existing_headers() -> None:
    """Verify the middleware uses setdefault semantics and preserves handler-set headers."""
    # Build a minimal ASGI scope instead of mutating the shared FastAPI router.
    request = Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/custom",
            "headers": [],
            "query_string": b"",
            "scheme": "https",
        }
    )

    async def call_next(_request: Request) -> Response:
        return Response(
            content="ok",
            headers={
                "X-Content-Type-Options": "custom-nosniff",
                "Referrer-Policy": "same-origin",
            },
        )

    response = asyncio.run(main.security_headers(request, call_next))

    assert response.headers["x-content-type-options"] == "custom-nosniff"
    assert response.headers["referrer-policy"] == "same-origin"
