import json
import logging

from app.services import push_notice


def test_participation_decision_push_uses_neutral_content_and_token(
    monkeypatch,
) -> None:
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
