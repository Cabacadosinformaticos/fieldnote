"""Best-effort neutral push notices for participation decisions."""

import json
import logging
import urllib.request
from collections.abc import Callable

from pydantic_settings import BaseSettings, SettingsConfigDict

logger = logging.getLogger(__name__)


class PushSettings(BaseSettings):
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
    request = urllib.request.Request(url, data=body, headers=headers, method="POST")
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.status, response.read()


def notify_participation_decided(
    push_token: str | None,
    study_id: str,
    send: PushSender | None = None,
) -> None:
    if not settings.push_enabled or not push_token:
        return

    payload = {
        "to": push_token,
        "title": "Fieldnote",
        "body": "Há novidades sobre a sua entrada num estudo.",
        "data": {"kind": "participation_decision", "study_id": str(study_id)},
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
            logger.warning("Participation decision push returned HTTP %s", status)
    except Exception:
        logger.warning("Participation decision push failed", exc_info=True)
