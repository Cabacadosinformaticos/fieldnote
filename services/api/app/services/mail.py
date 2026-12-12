"""Account mail, sent through the platform's own SMTP server.

In development the server is Mailpit (``mailpit:1025`` inside Compose, ``127.0.0.1:1025`` from the
host). The message names no study and holds no participant data, as NFR-78 requires.
"""

import smtplib
from email.message import EmailMessage

from pydantic_settings import BaseSettings, SettingsConfigDict

from app.config import settings as app_settings

SUBJECT = "O seu código de acesso Fieldnote"
BODY = "O seu código é {code}. É válido durante 10 minutos."
PASSWORD_RESET_SUBJECT = "Recuperação de palavra-passe Fieldnote"
# The token travels in the URL fragment so the dashboard can read it but servers never log it.
PASSWORD_RESET_BODY = (
    "Use este link para definir uma nova palavra-passe:\n\n{link}\n\n"
    "É válido durante 1 hora e só pode ser usado uma vez."
)
ACCOUNT_LINK_SUBJECT = "Acesso à sua conta Fieldnote"
ACCOUNT_LINK_BODY = (
    "Use este link para escolher a palavra-passe da sua conta Fieldnote:\n\n{link}\n\n"
    "É válido durante 30 minutos e só pode ser usado uma vez."
)


class MailSettings(BaseSettings):
    """SMTP configuration loaded from FIELDNOTE_* env vars (defaults to local Mailpit)."""

    model_config = SettingsConfigDict(env_prefix="FIELDNOTE_", extra="ignore")

    smtp_host: str = "127.0.0.1"
    smtp_port: int = 1025
    smtp_from: str = "Fieldnote <no-reply@fieldnote.local>"
    smtp_timeout_seconds: float = 10.0
    smtp_starttls: bool = False
    smtp_username: str | None = None
    smtp_password: str | None = None


settings = MailSettings()


class MailUnavailable(RuntimeError):
    """The SMTP server could not take the message."""


def _send(to: str, subject: str, body: str) -> None:
    """Deliver one plain-text email, raising MailUnavailable on any transport error."""
    message = EmailMessage()
    message["From"] = settings.smtp_from
    message["To"] = to
    message["Subject"] = subject
    message.set_content(body)
    try:
        with smtplib.SMTP(
            settings.smtp_host, settings.smtp_port, timeout=settings.smtp_timeout_seconds
        ) as smtp:
            if settings.smtp_starttls:
                smtp.starttls()
            if settings.smtp_username:
                smtp.login(settings.smtp_username, settings.smtp_password or "")
            smtp.send_message(message)
    except (OSError, smtplib.SMTPException) as exc:
        # Collapse network and SMTP protocol failures so callers can decide whether to mask them.
        raise MailUnavailable("The mail server is unavailable.") from exc


def send_email_code(to: str, code: str) -> None:
    """Send a 10-minute verification code for researcher login."""
    _send(to, SUBJECT, BODY.format(code=code))


def password_reset_link(token: str) -> str:
    """Build the dashboard recovery URL with the token kept in the # fragment."""
    base = app_settings.dashboard_base_url.rstrip("/")
    return f"{base}/recuperar#token={token}"


def send_password_reset(to: str, token: str) -> None:
    """Send a 1-hour password recovery link."""
    _send(
        to,
        PASSWORD_RESET_SUBJECT,
        PASSWORD_RESET_BODY.format(link=password_reset_link(token)),
    )


def send_account_link(to: str, token: str) -> None:
    """Send the initial account-setup link for a newly created researcher."""
    _send(
        to,
        ACCOUNT_LINK_SUBJECT,
        # The flag only changes the wording of the page: the token is what authorises the change.
        ACCOUNT_LINK_BODY.format(link=f"{password_reset_link(token)}&primeira=1"),
    )
