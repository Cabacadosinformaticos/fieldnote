"""Tests for push notification helper formatting, opt-out guards, and error swallowing."""

import json
import logging

from app.services import push_notice


def test_participation_decision_push_uses_neutral_content_and_token(
    monkeypatch,
) -> None:
    """Ensure decision pushes send generic PT copy with no study title or participant alias."""
    monkeypatch.setattr(push_notice.settings, "push_enabled", True)
    calls: list[tuple[str, dict[str, str], bytes, float]] = []

    def fake_send(url, headers, body, timeout):
        calls.append((url, headers, body, timeout))
        return 200, b"{}"

    push_notice.notify_participation_decided(
        "ExponentPushToken[test]", "study-123", send=fake_send
    )

    assert len(calls) == 1
    url, headers, body, timeout = calls[0]
    payload = json.loads(body)
    assert url == push_notice.settings.expo_push_url
    assert headers["Content-Type"] == "application/json"
    assert timeout == push_notice.settings.push_timeout_seconds
    assert payload == {
        "to": "ExponentPushToken[test]",
        "title": "Fieldnote",
        "body": "Há novidades sobre a sua entrada num estudo.",
        "data": {"kind": "participation_decision", "study_id": "study-123"},
        "sound": "default",
        "priority": "high",
    }
    assert "A study title" not in body.decode()
    assert "P-01" not in body.decode()


def test_participation_decision_push_is_skipped_when_disabled_or_token_missing(
    monkeypatch,
) -> None:
    """Skip HTTP transport when push_enabled is False or the participant has no token."""
    monkeypatch.setattr(push_notice.settings, "push_enabled", False)
    calls = []

    def fake_send(*args):
        calls.append(args)
        return 200, b"{}"

    push_notice.notify_participation_decided("token", "study-123", send=fake_send)
    monkeypatch.setattr(push_notice.settings, "push_enabled", True)
    push_notice.notify_participation_decided(None, "study-123", send=fake_send)

    assert calls == []


def test_participation_decision_push_swallows_transport_errors(
    monkeypatch, caplog
) -> None:
    """Log transport failures as warnings instead of breaking the approval HTTP call."""
    caplog.set_level(logging.WARNING, logger=push_notice.__name__)
    monkeypatch.setattr(push_notice.logger, "disabled", False)
    monkeypatch.setattr(push_notice.settings, "push_enabled", True)
    calls = []

    def failing_send(*args):
        calls.append(args)
        raise OSError("network unavailable")

    push_notice.notify_participation_decided("token", "study-123", send=failing_send)

    assert len(calls) == 1
    assert "Participation decision push failed" in caplog.text


def test_pool_invitation_push_uses_neutral_content_and_token(monkeypatch) -> None:
    """Ensure pool invitation pushes carry only invitation_id and neutral copy."""
    monkeypatch.setattr(push_notice.settings, "push_enabled", True)
    calls: list[tuple[str, dict[str, str], bytes, float]] = []

    def fake_send(url, headers, body, timeout):
        calls.append((url, headers, body, timeout))
        return 200, b"{}"

    push_notice.notify_pool_invitation(
        "ExponentPushToken[pool]", "inv-456", send=fake_send
    )

    assert len(calls) == 1
    url, headers, body, timeout = calls[0]
    payload = json.loads(body)
    assert url == push_notice.settings.expo_push_url
    assert headers["Content-Type"] == "application/json"
    assert timeout == push_notice.settings.push_timeout_seconds
    assert payload == {
        "to": "ExponentPushToken[pool]",
        "title": "Fieldnote",
        "body": "Há um novo estudo disponível.",
        "data": {"kind": "pool_invitation", "invitation_id": "inv-456"},
        "sound": "default",
        "priority": "high",
    }


def test_pool_invitation_push_is_skipped_when_disabled_or_token_missing(
    monkeypatch,
) -> None:
    """Do not call Expo when push notifications are disabled or token is None."""
    monkeypatch.setattr(push_notice.settings, "push_enabled", False)
    calls = []

    def fake_send(*args):
        calls.append(args)
        return 200, b"{}"

    push_notice.notify_pool_invitation("token", "inv-456", send=fake_send)
    monkeypatch.setattr(push_notice.settings, "push_enabled", True)
    push_notice.notify_pool_invitation(None, "inv-456", send=fake_send)

    assert calls == []


def test_pool_invitation_push_swallows_transport_errors(monkeypatch, caplog) -> None:
    """Log pool push transport errors and continue without raising."""
    caplog.set_level(logging.WARNING, logger=push_notice.__name__)
    monkeypatch.setattr(push_notice.logger, "disabled", False)
    monkeypatch.setattr(push_notice.settings, "push_enabled", True)
    calls = []

    def failing_send(*args):
        calls.append(args)
        raise OSError("network unavailable")

    push_notice.notify_pool_invitation("token", "inv-456", send=failing_send)

    assert len(calls) == 1
    assert "Pool invitation push failed" in caplog.text
