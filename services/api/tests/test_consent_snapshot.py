"""Stored consent snapshots, version bumping and GET /participation/me/consent (BK-009)."""

from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AuditLog, Consent, InviteCode, Participant, Study, StudyMember
from app.models.enums import InviteCodeKind, ParticipantStatus, StudyRole
from app.security import codes

STUDIES = "/api/v1/studies"
LOOKUP = "/api/v1/participation/invitations/lookup"
ACCEPT = "/api/v1/participation/invitations/accept"
MY_CONSENT = "/api/v1/participation/me/consent"


def _device(token: str) -> dict[str, str]:
    """Build Device Authorization header for participant endpoints."""
    return {"Authorization": f"Device {token}"}


def _study_code(session: Session, study: Study) -> tuple[str, InviteCode]:
    """Insert an active open study invite code and return (raw_code, row)."""
    raw = codes.generate_study_code()
    row = InviteCode(
        study_id=study.id,
        kind=InviteCodeKind.STUDY,
        code_value=raw,
        name="Poster",
        uses=0,
        expires_at=datetime.now(UTC) + timedelta(days=7),
        active=True,
        requires_approval=False,
        requires_account=False,
    )
    session.add(row)
    session.commit()
    return raw, row


def _personal_code(session: Session, participant: Participant) -> tuple[str, InviteCode]:
    """Insert an active single-use personal invite code and return (raw_code, row)."""
    raw = codes.generate_personal_code()
    row = InviteCode(
        study_id=participant.study_id,
        kind=InviteCodeKind.PERSONAL,
        code_hash=codes.hash_code(raw),
        participant_id=participant.id,
        expires_at=datetime.now(UTC) + timedelta(days=7),
        active=True,
        requires_approval=False,
        requires_account=False,
        uses=0,
    )
    session.add(row)
    session.commit()
    return raw, row


def test_editing_consent_text_bumps_version_and_records_audit(
    client: TestClient, session: Session, make_study, make_user, bearer_headers
) -> None:
    """Whitespace-only or unrelated study edits leave consent_version intact; real text edits bump and audit it."""
    study = make_study(title="Mobility")
    study.consent_text = "Versão inicial do consentimento."
    principal = make_user(email="pi@example.org")
    session.add(
        StudyMember(
            study_id=study.id,
            user_id=principal.id,
            role=StudyRole.PRINCIPAL_INVESTIGATOR,
        )
    )
    session.commit()

    headers = bearer_headers(principal)
    url = f"{STUDIES}/{study.id}"

    # Same text with surrounding whitespace does not bump the version.
    same = client.patch(
        url,
        headers=headers,
        json={"consent_text": "  Versão inicial do consentimento.  "},
    )
    assert same.status_code == 200
    session.refresh(study)
    assert study.consent_version == 1

    # Editing an unrelated field leaves consent_version untouched.
    other = client.patch(url, headers=headers, json={"title": "Mobility updated"})
    assert other.status_code == 200
    session.refresh(study)
    assert study.consent_version == 1

    # Changing the consent text bumps the version and writes it to the audit row.
    changed = client.patch(
        url,
        headers=headers,
        json={"consent_text": "Segunda versão do consentimento."},
    )
    assert changed.status_code == 200
    session.refresh(study)
    assert study.consent_version == 2

    audits = list(
        session.scalars(
            select(AuditLog)
            .where(AuditLog.action == "study_updated", AuditLog.target == str(study.id))
            .order_by(AuditLog.at.desc(), AuditLog.id.desc())
        )
    )
    assert audits[0].details is not None
    assert audits[0].details["consent_version"] == "2.0"


def test_accept_stores_snapshot_and_subsequent_edits_do_not_change_what_participant_sees(
    client: TestClient, session: Session, make_study, make_user, bearer_headers
) -> None:
    """Pin immutable consent snapshots: later researcher edits bump to 2.0 and reject stale 1.0 accepts without altering existing participants."""
    study = make_study(title="Daily routes")
    study.consent_text = "Texto original aceite pelo participante."
    principal = make_user(email="pi-snap@example.org")
    session.add(
        StudyMember(
            study_id=study.id,
            user_id=principal.id,
            role=StudyRole.PRINCIPAL_INVESTIGATOR,
        )
    )
    session.commit()
    raw_code, _ = _study_code(session, study)

    lookup = client.post(LOOKUP, json={"code": raw_code})
    assert lookup.status_code == 200
    assert lookup.json()["consent_version"] == "1.0"

    accepted = client.post(
        ACCEPT,
        json={
            "code": raw_code,
            "android_id": "android-snap-1",
            "locale": "pt",
            "consent_version": "1.0",
        },
    )
    assert accepted.status_code == 200
    token = accepted.json()["device_token"]

    # Researcher edits the study consent text afterwards (version moves to 2.0).
    updated = client.patch(
        f"{STUDIES}/{study.id}",
        headers=bearer_headers(principal),
        json={"consent_text": "Texto novo depois da entrada."},
    )
    assert updated.status_code == 200

    # Participant still reads the exact snapshot and version they accepted.
    my_consent = client.get(MY_CONSENT, headers=_device(token))
    assert my_consent.status_code == 200, my_consent.text
    body = my_consent.json()
    assert body["study_id"] == str(study.id)
    assert body["study_title"] == "Daily routes"
    assert body["version"] == "1.0"
    assert body["accepted_at"] is not None
    assert body["text"] == "Texto original aceite pelo participante."
    assert body["is_snapshot"] is True

    # New lookups see version 2.0, and accepting with stale version 1.0 gets 409.
    lookup_v2 = client.post(LOOKUP, json={"code": raw_code})
    assert lookup_v2.status_code == 200
    assert lookup_v2.json()["consent_version"] == "2.0"

    stale = client.post(
        ACCEPT,
        json={
            "code": raw_code,
            "android_id": "android-snap-2",
            "locale": "pt",
            "consent_version": "1.0",
        },
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "consent_version_changed"

    # Accepting with current version 2.0 succeeds and stores the new snapshot.
    fresh = client.post(
        ACCEPT,
        json={
            "code": raw_code,
            "android_id": "android-snap-2",
            "locale": "pt",
            "consent_version": "2.0",
        },
    )
    assert fresh.status_code == 200
    second_consent = client.get(MY_CONSENT, headers=_device(fresh.json()["device_token"]))
    assert second_consent.status_code == 200
    assert second_consent.json()["version"] == "2.0"
    assert second_consent.json()["text"] == "Texto novo depois da entrada."
    assert second_consent.json()["is_snapshot"] is True

    # Consent summary counts only active participants on the current version (2.0).
    summary = client.get(f"{STUDIES}/{study.id}/consent", headers=bearer_headers(principal))
    assert summary.status_code == 200
    assert summary.json() == {"version": "2.0", "accepted": 1}


def test_personal_code_rejects_stale_consent_version_without_consuming_code(
    client: TestClient, session: Session, make_study, make_participant
) -> None:
    """A 409 consent_version_changed rejection must not burn the participant's personal invite code."""
    study = make_study()
    study.consent_text = "Second text."
    study.consent_version = 2
    session.commit()
    participant = make_participant(study, alias="P-01")
    raw_code, code = _personal_code(session, participant)

    stale = client.post(
        ACCEPT,
        json={
            "code": raw_code,
            "android_id": "android-personal",
            "locale": "pt",
            "consent_version": "1.0",
        },
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "consent_version_changed"
    session.refresh(code)
    assert code.used_at is None


def test_legacy_consent_without_snapshot_falls_back_to_current_study_text(
    client: TestClient, session: Session, make_study, make_participant
) -> None:
    """Old consent rows created before BK-009 (text=None) fall back to study.consent_text with is_snapshot=False."""
    study = make_study(title="Legacy study")
    study.consent_text = "Texto atual do estudo."
    session.commit()
    participant = make_participant(study, device_token="legacy-token", alias="P-01")
    session.add(Consent(participant_id=participant.id, version="1.0", text=None))
    session.commit()

    response = client.get(MY_CONSENT, headers=_device("legacy-token"))
    assert response.status_code == 200
    body = response.json()
    assert body["study_id"] == str(study.id)
    assert body["study_title"] == "Legacy study"
    assert body["version"] == "1.0"
    assert body["text"] == "Texto atual do estudo."
    assert body["is_snapshot"] is False


def test_participant_without_consent_gets_404(
    client: TestClient, session: Session, make_study, make_participant
) -> None:
    """Declined or consent-less participants get 404 consent_not_found on /participation/me/consent."""
    study = make_study()
    participant = make_participant(study, device_token="no-consent-token", alias="P-01")
    participant.status = ParticipantStatus.DECLINED
    session.commit()

    response = client.get(MY_CONSENT, headers=_device("no-consent-token"))
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "consent_not_found"
