"""FastAPI application wiring: middlewares, error envelope, health checks and SPA fallback."""

from http import HTTPStatus
from pathlib import Path

import pika
from fastapi import APIRouter, FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from sqlalchemy import text
from starlette.exceptions import HTTPException

from app.config import settings
from app.db import engine
from app.routers import discover_routers
from app.security import origin

API_PREFIX = "/api/v1"
# Dashboard assets, bundled fonts and /media signed URLs all share the gateway origin;
# inline style attributes are still used by a few React components (timeline markers, waveforms).
DASHBOARD_CSP = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; "
    "media-src 'self' blob:; "
    "font-src 'self'; "
    "connect-src 'self'; "
    "frame-ancestors 'none'; "
    "base-uri 'self'; "
    "form-action 'self'"
)

app = FastAPI(title="Fieldnote API", version="0.1.0")
router = APIRouter(prefix=API_PREFIX)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    """Add baseline response hardening headers without overwriting route-specific values."""
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    return response


@app.middleware("http")
async def audit_origin(request: Request, call_next):
    """Bind request origin metadata (client, IP, browser) to a ContextVar for audit logs."""
    token = origin.bind(request)
    try:
        return await call_next(request)
    finally:
        origin.reset(token)


def _error_code(status_code: int) -> str:
    """Fallback snake_case error code derived from the standard HTTP reason phrase."""
    try:
        phrase = HTTPStatus(status_code).phrase
    except ValueError:
        return "http_error"
    return phrase.lower().replace(" ", "_").replace("'", "")


def _dashboard_file(root: Path, path: str) -> Path | None:
    """Resolve a request path inside the dashboard directory, refusing traversal."""
    candidate = (root / path).resolve()
    if (candidate == root or root in candidate.parents) and candidate.is_file():
        return candidate
    return None


def _dashboard_response(path: str) -> Response | None:
    """The built dashboard for a non-API GET, or None when it is not available."""
    if path == "/api" or path.startswith("/api/"):
        # Never shadow the API: an unknown API path keeps the API's own 404.
        return None
    # Resolved, so a relative setting compares with the resolved file paths below.
    root = Path(settings.dashboard_dir).resolve()
    if not root.is_dir():
        return None
    if (relative := path.lstrip("/")) and (asset := _dashboard_file(root, relative)):
        # Vite puts a content hash in every name under assets/, so those never change.
        immutable = relative.startswith("assets/")
        cache_control = "public, max-age=31536000, immutable" if immutable else "no-cache"
        return FileResponse(
            asset,
            headers={
                "Cache-Control": cache_control,
                "Content-Security-Policy": DASHBOARD_CSP,
            },
        )
    if path.startswith("/assets/"):
        # A missing asset is a 404, never the index: a cached index under an asset URL would
        # break the page until the browser cache is cleared.
        return None
    index = root / "index.html"
    # The index names the current assets, so the browser asks for it again on every visit.
    return (
        FileResponse(
            index,
            headers={
                "Cache-Control": "no-store",
                "Content-Security-Policy": DASHBOARD_CSP,
            },
        )
        if index.is_file()
        else None
    )


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException) -> Response:
    """Wrap HTTP errors in our JSON envelope, or serve the SPA on non-API 404 GETs."""
    # An unmatched GET that is not under /api is a client-side route of the dashboard.
    if (
        exc.status_code == 404
        and request.method == "GET"
        and (page := _dashboard_response(request.url.path))
    ):
        return page
    error_body: dict[str, object] = {
        "code": getattr(exc, "code", _error_code(exc.status_code)),
        "message": getattr(exc, "message", str(exc.detail)),
    }
    details = getattr(exc, "details", None)
    if details is not None:
        error_body["details"] = details
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": error_body},
        headers=exc.headers,
    )


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(
    _request: Request, _exc: RequestValidationError
) -> JSONResponse:
    """Hide Pydantic's internal error structure behind a consistent 422 payload."""
    return JSONResponse(
        status_code=422,
        content={"error": {"code": "validation_error", "message": "Request validation failed."}},
    )


@router.get("/health")
async def health() -> dict[str, str]:
    """Liveness probe: only confirms the Python process is answering requests."""
    return {"status": "ok"}


@router.get("/health/ready")
def ready() -> JSONResponse:
    """Ready only when this replica reaches the database primary and the broker.

    The gateways route on this check, so a replica cut off from the cluster stops receiving
    requests, as the fault model expects.
    """
    checks = {"database": _database_ok(), "broker": _broker_ok()}
    ready_now = all(checks.values())
    return JSONResponse(
        status_code=200 if ready_now else 503,
        content={"status": "ok" if ready_now else "unavailable", "checks": checks},
    )


def _database_ok() -> bool:
    """Run a trivial query to verify the replica can reach the Postgres primary."""
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
    except Exception:
        return False
    return True


def _broker_ok() -> bool:
    """Ready when any broker address of the cluster accepts a connection."""
    # Short timeouts keep /health/ready snappy even when a broker node is blackholed.
    for address in settings.rabbitmq_url.split(","):
        url = address.strip()
        if not url:
            continue
        parameters = pika.URLParameters(url)
        parameters.socket_timeout = 2
        parameters.blocked_connection_timeout = 2
        parameters.connection_attempts = 1
        try:
            pika.BlockingConnection(parameters).close()
        except Exception:
            continue
        return True
    return False


# Discover and mount every router module under /api/v1 automatically.
app.include_router(router)
for module_router in discover_routers():
    app.include_router(module_router, prefix=API_PREFIX)
