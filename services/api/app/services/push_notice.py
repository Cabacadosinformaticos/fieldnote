"""Best-effort neutral push notices for participation decisions and pool invitations."""

import json
import logging
import urllib.request
from collections.abc import Callable

from pydantic_settings import BaseSettings, SettingsConfigDict

logger = logging.getLogger(__name__)


class PushSettings(BaseSettings):
    """Expo push configuration; disabled by default so local dev and tests make no network calls."""

    model_config = SettingsConfigDict(env_prefix="FIELDNOTE_", extra="ignore")

    push_enabled: bool = False
    expo_push_url: str = "https://exp.host/--/api/v2/push/send"
    expo_access_token: str | None = None
    push_timeout_seconds: float = 3.0


settings = PushSettings()
PushSender = Callable[[str, dict[str, str], bytes, float], tuple[int, bytes]]


def _send(
    url: str, headers: dict[str, str], body: bytes, timeout: float
) -> tuple[int, bytes]:
    """Default HTTP POST transport; tests inject a stub via the ``send`` parameter."""
    request = urllib.request.Request(url, data=body, headers=headers, method="POST")
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.status, response.read()


def _send_notice(
    push_token: str | None,
    *,
    body: str,
    data: dict[str, str],
    log_label: str,
    send: PushSender | None = None,
) -> None:
    """Send one neutral Expo push payload when enabled; never raises to callers."""
    if not settings.push_enabled or not push_token:
        return

    payload = {
        "to": push_token,
        "title": "Fieldnote",
        "body": body,
        "data": data,
        "sound": "default",
        "priority": "high",
    }
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if settings.expo_access_token:
        headers["Authorization"] = f"Bearer {settings.expo_access_token}"

    try:
        status, _ = (send or _send)(
            settings.expo_push_url,
            headers,
            json.dumps(payload).encode("utf-8"),
            settings.push_timeout_seconds,
        )
        if not 200 <= status < 300:
            logger.warning("%s returned HTTP %s", log_label, status)
    except Exception:
        # Best-effort only: the DB/outbox state is already committed, so log and move on.
        logger.warning("%s failed", log_label, exc_info=True)


def notify_participation_decided(
    push_token: str | None,
    study_id: str,
    send: PushSender | None = None,
) -> None:
    """Send a neutral push telling the phone a pending study entry was decided."""
    _send_notice(
        push_token,
        body="Há novidades sobre a sua entrada num estudo.",
        data={"kind": "participation_decision", "study_id": str(study_id)},
        log_label="Participation decision push",
        send=send,
    )


def notify_pool_invitation(
    push_token: str | None,
    invitation_id: str,
    send: PushSender | None = None,
) -> None:
    """Send a neutral push for a new volunteer-pool invitation (no study title, NFR-52)."""
    _send_notice(
        push_token,
        body="Há um novo estudo disponível.",
        data={"kind": "pool_invitation", "invitation_id": str(invitation_id)},
        log_label="Pool invitation push",
        send=send,
    )
