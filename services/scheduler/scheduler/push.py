"""Expo Push HTTP API client.

The notification text is neutral and carries no study name; the payload carries only the prompt
id, with which the app finds the study locally (security.md, NFR-52). The client batches up to the
100 messages Expo accepts per request. Receipts are not fetched: the app has a local-notification
fallback and pulls pending prompts when it opens (architecture.md, notifications).
"""

from __future__ import annotations

import json
import logging
import urllib.error
import urllib.request
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

logger = logging.getLogger(__name__)

EXPO_BATCH_SIZE = 100  # Expo Push API rejects arrays larger than 100 messages

# Deliberately generic wording so a lock-screen notification never reveals which study
# a participant belongs to (NFR-52).
_MESSAGES = {
    "pt": ("Fieldnote", "Tem uma nova atividade disponível."),
    "en": ("Fieldnote", "A new activity is available."),
}


@dataclass(frozen=True)
class PushMessage:
    """One notification queued for Expo Push (already claimed as 'sent' in PostgreSQL)."""

    prompt_id: UUID
    push_token: str
    locale: str | None = None


@dataclass(frozen=True)
class PushResult:
    """Per-message outcome parsed from Expo's ticket array."""

    prompt_id: UUID
    # False covers Expo rejections and network failures alike. service.py only reacts to
    # DeviceNotRegistered, because the prompt is already 'sent' and the app pulls it on open.
    delivered: bool
    error: str | None = None
    error_code: str | None = None

    @property
    def device_not_registered(self) -> bool:
        """True when Expo reported that the token is no longer registered on any device."""
        # Expo normally puts this in details.error (error_code), but checking error too keeps
        # us resilient if a proxy or response flattens it into message.
        return self.error_code == "DeviceNotRegistered" or self.error == "DeviceNotRegistered"


class PushTransport(Protocol):
    """Minimal HTTP POST interface so unit tests can stub Expo without touching urllib."""

    def post(
        self, url: str, headers: dict[str, str], body: bytes, timeout: float
    ) -> tuple[int, bytes]:
        """Return the HTTP status and the response body."""


class UrllibTransport:
    """Default stdlib HTTP transport; avoids pulling in requests/httpx just for one POST."""

    def post(
        self, url: str, headers: dict[str, str], body: bytes, timeout: float
    ) -> tuple[int, bytes]:
        """POST the JSON body and return (status, body), also for 4xx and 5xx answers."""
        request = urllib.request.Request(url, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            # urllib raises on 4xx/5xx; return the status and body so _send_batch handles all
            # non-2xx responses in one place.
            return error.code, error.read()


class ExpoPushClient:
    """Batched client for Expo's v2 push endpoint, with a dry-run toggle for local dev."""

    def __init__(
        self,
        access_token: str | None,
        *,
        enabled: bool = True,
        url: str = "https://exp.host/--/api/v2/push/send",
        timeout_seconds: float = 10.0,
        transport: PushTransport | None = None,
    ) -> None:
        # The token is optional: Expo only requires it when push security is on for the project.
        self.access_token = access_token
        self.enabled = enabled
        self.url = url
        self.timeout_seconds = timeout_seconds
        # Tests inject a fake transport, so no test ever calls Expo.
        self.transport = transport or UrllibTransport()

    def send(self, messages: Sequence[PushMessage]) -> list[PushResult]:
        """Send messages in batches of 100; never raises on network or HTTP errors."""
        if not messages:
            return []
        if not self.enabled:
            # Switched off by configuration: log the prompt ids instead of sending.
            for message in messages:
                logger.info("push disabled, would send prompt %s", message.prompt_id)
            return [
                PushResult(message.prompt_id, delivered=False, error="push_disabled")
                for message in messages
            ]

        # service.py already marked these prompts 'sent' in PostgreSQL (claim first, push second).
        # So a failed batch is reported but never retried: at worst one notification is lost and
        # the app's pull recovers it, but a duplicate push cannot happen.
        results: list[PushResult] = []
        for start in range(0, len(messages), EXPO_BATCH_SIZE):
            results.extend(self._send_batch(messages[start : start + EXPO_BATCH_SIZE]))
        return results

    def _send_batch(self, messages: Sequence[PushMessage]) -> list[PushResult]:
        """POST one chunk (<= 100 messages) and align Expo's positional tickets back to prompts."""
        payload = [self._payload(message) for message in messages]
        # Headers as in the Expo Push API documentation.
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "Accept-Encoding": "gzip, deflate",
        }
        if self.access_token:
            headers["Authorization"] = f"Bearer {self.access_token}"
        body = json.dumps(payload).encode("utf-8")
        try:
            status, response_body = self.transport.post(
                self.url, headers, body, self.timeout_seconds
            )
        except OSError as error:
            # Treat timeouts/DNS errors as batch failure rather than crashing the scheduler loop
            # (the prompt is already marked sent and the app's fallback pull will recover it).
            logger.warning("Expo Push request failed: %s", error)
            return [
                PushResult(message.prompt_id, delivered=False, error=str(error))
                for message in messages
            ]
        if not 200 <= status < 300:
            logger.warning("Expo Push answered HTTP %s", status)
            return [
                PushResult(
                    message.prompt_id,
                    delivered=False,
                    error=f"http_{status}",
                )
                for message in messages
            ]

        # Expo returns one ticket per message in the exact order we sent them.
        tickets = _tickets(response_body)
        results: list[PushResult] = []
        for index, message in enumerate(messages):
            ticket = tickets[index] if index < len(tickets) else {}  # short array -> unknown_error
            if ticket.get("status") == "ok":
                results.append(PushResult(message.prompt_id, delivered=True))
            else:
                # Extract details.error (e.g. DeviceNotRegistered) so service.py can clear dead tokens.
                details = ticket.get("details")
                detail_error = details.get("error") if isinstance(details, dict) else None
                error_code = str(detail_error) if detail_error else None
                error = str(ticket.get("message") or error_code or "unknown_error")
                logger.warning("Expo Push rejected prompt %s: %s", message.prompt_id, error)
                results.append(
                    PushResult(
                        message.prompt_id,
                        delivered=False,
                        error=error,
                        error_code=error_code,
                    )
                )
        return results

    @staticmethod
    def _payload(message: PushMessage) -> dict[str, object]:
        """Build one Expo push object with neutral text and only the prompt UUID in data."""
        # Anything other than "en" gets PT; our test cohort is in Portugal anyway.
        title, body = _MESSAGES["en" if message.locale == "en" else "pt"]
        return {
            "to": message.push_token,
            "title": title,
            "body": body,
            "data": {"prompt_id": str(message.prompt_id)},  # app resolves study/activity locally
            "sound": "default",
            "priority": "high",  # helps wake Android devices out of Doze mode on time
        }


def _tickets(response_body: bytes) -> list[dict[str, object]]:
    """Parse Expo's ``{"data": [...]}`` ticket list, returning [] on malformed responses."""
    try:
        parsed = json.loads(response_body or b"{}")
    except json.JSONDecodeError:
        logger.warning("Expo Push returned a body that is not JSON")
        return []
    data = parsed.get("data") if isinstance(parsed, dict) else None
    return data if isinstance(data, list) else []


# service.py builds PushMessage objects and reads PushResult; the rest is internal.
__all__ = ["EXPO_BATCH_SIZE", "ExpoPushClient", "PushMessage", "PushResult", "PushTransport"]
