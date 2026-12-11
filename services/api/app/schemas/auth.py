"""Pydantic schemas for dashboard authentication, token refresh, password reset and TOTP."""

import uuid

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import UserRole


class LoginRequest(BaseModel):
    """Email/password sign-in payload, plus optional 6-digit TOTP code on step two."""

    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=1024)
    totp_code: str | None = Field(default=None, max_length=10)


class TotpEnrolmentRequest(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=1024)


class TotpConfirmationRequest(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=1024)
    totp_code: str = Field(min_length=1, max_length=10)


class PasswordResetRequest(BaseModel):
    email: str = Field(min_length=3, max_length=320)


class PasswordResetConfirm(BaseModel):
    token: str = Field(min_length=1, max_length=512)
    # The length and email rule lives in app.security.passwords so the error carries its code.
    new_password: str


class PasswordResetRequestOut(BaseModel):
    message: str


class PasswordChangeRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=1024)
    # The length and email rule lives in app.security.passwords so the error carries its code.
    new_password: str


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str
    name: str | None = None
    role: UserRole


class TokenResponse(BaseModel):
    """Short-lived JWT access token returned alongside the HttpOnly refresh cookie."""

    access_token: str
    token_type: str = "bearer"
    expires_in: int
    user: UserOut


class TotpEnrolmentResponse(BaseModel):
    """Base32 TOTP secret and otpauth URI shown once during admin 2FA setup."""

    secret: str
    otpauth_uri: str
