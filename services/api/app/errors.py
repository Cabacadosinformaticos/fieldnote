"""Uniform JSON error shape shared by route exceptions and middleware."""

from fastapi import HTTPException
from fastapi.responses import JSONResponse


class ApiError(HTTPException):
    """HTTP error carrying the stable snake_case code used in error bodies."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(status_code=status_code, detail=message, headers=headers)
        self.code = code
        self.message = message


def error_response(status_code: int, code: str, message: str) -> JSONResponse:
    """Build a JSON error response outside FastAPI's HTTPException handler."""
    return JSONResponse(
        status_code=status_code,
        content={"error": {"code": code, "message": message}},
    )
