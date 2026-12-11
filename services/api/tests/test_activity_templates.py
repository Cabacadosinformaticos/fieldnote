"""Tests for personal activity templates: saving, listing, instantiating into a study, and ownership limits."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import ActivityTemplate, AuditLog, Study, StudyMember, UserAccount
from app.models.enums import StudyRole, StudyStatus

NUMBER_SCALE = {
    "scale_type": "numbers",
    "points": 5,
    "start_label": "Not at all",
    "end_label": "Very much",
}


def _activity_payload(**overrides):
    """Return a valid default activity request body with optional overrides."""
    payload = {
        "title": "Walk",
        "instructions": "Record a short walk.",
        "entry_types": ["text", "photo"],
        "prompts_per_day": 2,
        "window_start": "09:00:00",
        "window_end": "18:00:00",
        "min_gap_minutes": 60,
        "capture_location": False,
        "track_route": False,
        "allow_free_entries": False,
        "max_free_entries_per_day": None,
        "expected_minutes": 5,
    }
    payload.update(overrides)
    return payload


def _add_member(session: Session, study_id, user: UserAccount, role: StudyRole) -> None:
    """Insert a StudyMember row for test setup."""
    session.add(StudyMember(study_id=study_id, user_id=user.id, role=role))
    session.commit()


@pytest.fixture
def principal(session: Session, make_user) -> UserAccount:
    """Principal investigator fixture for the template test study."""
    user = make_user(email="template-principal@example.org")
    return user


@pytest.fixture
def study(session: Session, make_study, principal: UserAccount) -> Study:
    """Study fixture with a principal investigator attached."""
    study = make_study(title="Template study")
    _add_member(session, study.id, principal, StudyRole.PRINCIPAL_INVESTIGATOR)
    return study


@pytest.fixture
def designer(session: Session, study: Study, make_user) -> UserAccount:
    """Co-investigator who can both save templates and instantiate activities from them."""
    user = make_user(email="template-co@example.org")
    _add_member(session, study.id, user, StudyRole.CO_INVESTIGATOR)
    return user


@pytest.fixture
def member(session: Session, study: Study, make_user) -> UserAccount:
    """Plain study member: can save an activity as a personal template, cannot instantiate into a study."""
    user = make_user(email="template-member@example.org")
    _add_member(session, study.id, user, StudyRole.MEMBER)
    return user


def _create_activity(
    client: TestClient,
    study: Study,
    user: UserAccount,
    bearer_headers,
    **overrides,
):
    """Helper to POST a new activity and return its JSON body."""
    response = client.post(
        f"/api/v1/studies/{study.id}/activities",
        headers=bearer_headers(user),
        json=_activity_payload(**overrides),
    )
    assert response.status_code == 201, response.text
    return response.json()


def _save_template(
    client: TestClient,
    study: Study,
    activity_id: str,
    user: UserAccount,
    bearer_headers,
    name="Walk template",
):
    """Helper to call save-as-template on an existing activity."""
    return client.post(
        f"/api/v1/studies/{study.id}/activities/{activity_id}/save-as-template",
        headers=bearer_headers(user),
        json={"name": name},
    )


def test_saving_an_activity_stores_only_validated_activity_fields(
    client: TestClient, study: Study, designer: UserAccount, bearer_headers
) -> None:
    """Verify save-as-template persists and returns the activity's validated definition."""
    activity = _create_activity(
        client,
        study,
        designer,
        bearer_headers,
        entry_types=["scale"],
        options=NUMBER_SCALE,
        window_start="08:30:00",
        window_end="20:15:00",
        track_route=True,
    )

    saved = _save_template(client, study, activity["id"], designer, bearer_headers)

    assert saved.status_code == 201, saved.text
    assert saved.json()["title"] == "Walk"
    assert saved.json()["entry_types"] == ["scale"]
    assert saved.json()["expected_minutes"] == 5


def test_template_payload_has_no_activity_identity_and_keeps_options_and_times(
    client: TestClient,
    session: Session,
    study: Study,
    designer: UserAccount,
    bearer_headers,
) -> None:
    """Check stored JSON strips id/study_id so templates are portable across studies while keeping options and windows."""
    activity = _create_activity(
        client,
        study,
        designer,
        bearer_headers,
        entry_types=["choice"],
        options={"choices": ["Park", "Street"]},
        window_start="08:30:00",
        window_end="20:15:00",
    )
    saved = _save_template(client, study, activity["id"], designer, bearer_headers)
    template = session.get(ActivityTemplate, uuid.UUID(saved.json()["id"]))

    assert template is not None
    assert "id" not in template.payload
    assert "study_id" not in template.payload
    assert template.payload["options"] == {"choices": ["Park", "Street"]}
    assert template.payload["window_start"] == "08:30:00"
    assert template.payload["window_end"] == "20:15:00"
    assert template.payload["entry_types"] == ["choice"]


def test_template_names_are_case_insensitive_per_owner_but_not_shared(
    client: TestClient,
    study: Study,
    designer: UserAccount,
    make_user,
    make_study,
    session: Session,
    bearer_headers,
) -> None:
    """Enforce case-insensitive uniqueness per owner while letting another researcher reuse the same name."""
    activity = _create_activity(client, study, designer, bearer_headers)
    first = _save_template(client, study, activity["id"], designer, bearer_headers, "Evening")
    duplicate = _save_template(
        client, study, activity["id"], designer, bearer_headers, "eVeNiNg"
    )
    assert first.status_code == 201
    assert duplicate.status_code == 409
    assert duplicate.json()["error"]["code"] == "template_name_taken"

    other_owner = make_user(email="template-other@example.org")
    other_study = make_study(title="Other template study")
    _add_member(session, other_study.id, other_owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    other_activity = _create_activity(client, other_study, other_owner, bearer_headers)
    allowed = _save_template(
        client, other_study, other_activity["id"], other_owner, bearer_headers, "evening"
    )
    assert allowed.status_code == 201, allowed.text


def test_template_limit_is_enforced(
    client: TestClient,
    study: Study,
    designer: UserAccount,
    bearer_headers,
    monkeypatch,
) -> None:
    """Verify saving past TEMPLATE_LIMIT fails with 409 template_limit_reached."""
    from app.services import activity_templates

    # Shrink the limit instead of creating 50+ rows just to hit the cap.
    monkeypatch.setattr(activity_templates, "TEMPLATE_LIMIT", 1)
    activity = _create_activity(client, study, designer, bearer_headers)
    saved = _save_template(client, study, activity["id"], designer, bearer_headers)
    assert saved.status_code == 201

    limited = _save_template(
        client, study, activity["id"], designer, bearer_headers, "Second template"
    )
    assert limited.status_code == 409
    assert limited.json()["error"]["code"] == "template_limit_reached"


def test_listing_returns_only_owned_templates_newest_first(
    client: TestClient,
    study: Study,
    designer: UserAccount,
    make_user,
    make_study,
    session: Session,
    bearer_headers,
) -> None:
    """Ensure GET /activity-templates scopes to the caller and sorts newest-first."""
    first_activity = _create_activity(client, study, designer, bearer_headers, title="First")
    second_activity = _create_activity(client, study, designer, bearer_headers, title="Second")
    first = _save_template(client, study, first_activity["id"], designer, bearer_headers, "First")
    second = _save_template(
        client, study, second_activity["id"], designer, bearer_headers, "Second"
    )
    first_template = session.get(ActivityTemplate, uuid.UUID(first.json()["id"]))
    assert first_template is not None
    # Backdate the first template so the sort order doesn't depend on sub-millisecond clock ties.
    first_template.created_at = datetime.now(UTC) - timedelta(days=1)
    session.commit()
    other_owner = make_user(email="template-list-other@example.org")
    other_study = make_study(title="Other list study")
    _add_member(session, other_study.id, other_owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    other_activity = _create_activity(client, other_study, other_owner, bearer_headers)
    other = _save_template(
        client, other_study, other_activity["id"], other_owner, bearer_headers
    )
    assert first.status_code == second.status_code == other.status_code == 201

    listing = client.get("/api/v1/activity-templates", headers=bearer_headers(designer))

    assert listing.status_code == 200
    assert [item["id"] for item in listing.json()] == [second.json()["id"], first.json()["id"]]
    assert {item["name"] for item in listing.json()} == {"First", "Second"}


def test_members_can_save_but_cannot_create_from_a_template(
    client: TestClient,
    study: Study,
    designer: UserAccount,
    member: UserAccount,
    bearer_headers,
) -> None:
    """Plain members may bookmark an activity into their templates, but cannot mutate study activities from one."""
    activity = _create_activity(client, study, designer, bearer_headers)
    saved = _save_template(client, study, activity["id"], member, bearer_headers)
    assert saved.status_code == 201, saved.text

    created = client.post(
        f"/api/v1/studies/{study.id}/activities/from-template",
        headers=bearer_headers(member),
        json={"template_id": saved.json()["id"]},
    )
    assert created.status_code == 403


def test_non_members_cannot_save_or_create_from_templates(
    client: TestClient, study: Study, designer: UserAccount, make_user, bearer_headers
) -> None:
    """Reject non-members with 403 on both save-as-template and from-template endpoints."""
    outsider = make_user(email="template-outsider@example.org")
    activity = _create_activity(client, study, designer, bearer_headers)

    assert _save_template(
        client, study, activity["id"], outsider, bearer_headers
    ).status_code == 403
    assert (
        client.post(
            f"/api/v1/studies/{study.id}/activities/from-template",
            headers=bearer_headers(outsider),
            json={"template_id": str(uuid.uuid4())},
        ).status_code
        == 403
    )


def test_creating_from_template_copies_activity_and_records_both_audits(
    client: TestClient,
    session: Session,
    study: Study,
    designer: UserAccount,
    bearer_headers,
) -> None:
    """Confirm instantiating from a template clones all fields to a new ID and writes the template audit row."""
    original = _create_activity(client, study, designer, bearer_headers)
    saved = _save_template(client, study, original["id"], designer, bearer_headers)
    created = client.post(
        f"/api/v1/studies/{study.id}/activities/from-template",
        headers=bearer_headers(designer),
        json={"template_id": saved.json()["id"]},
    )

    assert created.status_code == 201, created.text
    body = created.json()
    assert body["id"] != original["id"]
    assert body["study_id"] == str(study.id)
    for field in (
        "title",
        "instructions",
        "entry_types",
        "options",
        "prompts_per_day",
        "window_start",
        "window_end",
        "min_gap_minutes",
        "capture_location",
        "allow_free_entries",
        "max_free_entries_per_day",
        "expected_minutes",
    ):
        assert body[field] == original[field]
    assert body["track_route"] is False
    actions = session.scalars(
        select(AuditLog.action).where(
            AuditLog.action.in_(
                ["activity_created", "activity_created_from_template", "activity_template_saved"]
            )
        )
    ).all()
    assert actions.count("activity_template_saved") == 1
    assert actions.count("activity_created") == 2
    assert actions.count("activity_created_from_template") == 1


def test_title_override_is_applied(
    client: TestClient, study: Study, designer: UserAccount, bearer_headers
) -> None:
    """Verify optional title override replaces the template's saved title on instantiation."""
    activity = _create_activity(client, study, designer, bearer_headers)
    saved = _save_template(client, study, activity["id"], designer, bearer_headers)

    created = client.post(
        f"/api/v1/studies/{study.id}/activities/from-template",
        headers=bearer_headers(designer),
        json={"template_id": saved.json()["id"], "title": "A new title"},
    )

    assert created.status_code == 201, created.text
    assert created.json()["title"] == "A new title"


def test_closed_study_refuses_creation_from_template(
    client: TestClient,
    session: Session,
    study: Study,
    designer: UserAccount,
    bearer_headers,
) -> None:
    """Ensure closed studies refuse from-template creation with 409 study_closed."""
    activity = _create_activity(client, study, designer, bearer_headers)
    saved = _save_template(client, study, activity["id"], designer, bearer_headers)
    study.status = StudyStatus.CLOSED
    session.commit()

    response = client.post(
        f"/api/v1/studies/{study.id}/activities/from-template",
        headers=bearer_headers(designer),
        json={"template_id": saved.json()["id"]},
    )

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "study_closed"


def test_corrupt_template_payload_is_rejected_when_used(
    client: TestClient,
    session: Session,
    study: Study,
    designer: UserAccount,
    bearer_headers,
) -> None:
    """Re-validate stored JSON payload on use so stale/corrupt rows return 422 template_invalid instead of 500."""
    activity = _create_activity(client, study, designer, bearer_headers)
    saved = _save_template(client, study, activity["id"], designer, bearer_headers)
    template = session.get(ActivityTemplate, uuid.UUID(saved.json()["id"]))
    assert template is not None
    template.payload["window_end"] = "08:00:00"
    session.commit()

    response = client.post(
        f"/api/v1/studies/{study.id}/activities/from-template",
        headers=bearer_headers(designer),
        json={"template_id": saved.json()["id"]},
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "template_invalid"


def test_templates_are_private_and_can_be_deleted_by_their_owner(
    client: TestClient,
    study: Study,
    designer: UserAccount,
    make_user,
    bearer_headers,
) -> None:
    """Check template deletion returns 404 to non-owners (to hide existence) and 204 to the owner."""
    activity = _create_activity(client, study, designer, bearer_headers)
    saved = _save_template(client, study, activity["id"], designer, bearer_headers)
    outsider = make_user(email="template-delete-outsider@example.org")

    foreign_delete = client.delete(
        f"/api/v1/activity-templates/{saved.json()['id']}",
        headers=bearer_headers(outsider),
    )
    assert foreign_delete.status_code == 404
    assert foreign_delete.json()["error"]["code"] == "template_not_found"

    deleted = client.delete(
        f"/api/v1/activity-templates/{saved.json()['id']}",
        headers=bearer_headers(designer),
    )
    assert deleted.status_code == 204
    audit = client.get("/api/v1/activity-templates", headers=bearer_headers(designer))
    assert audit.json() == []


@pytest.mark.parametrize(
    ("entry_types", "options"),
    [
        (["choice"], {"choices": ["Park", "Street"]}),
        (["scale"], NUMBER_SCALE),
    ],
)
def test_choice_and_scale_options_round_trip(
    client: TestClient,
    study: Study,
    designer: UserAccount,
    bearer_headers,
    entry_types,
    options,
) -> None:
    """Verify nested choice and scale option dicts survive save-and-instantiate intact."""
    activity = _create_activity(
        client, study, designer, bearer_headers, entry_types=entry_types, options=options
    )
    saved = _save_template(client, study, activity["id"], designer, bearer_headers)
    created = client.post(
        f"/api/v1/studies/{study.id}/activities/from-template",
        headers=bearer_headers(designer),
        json={"template_id": saved.json()["id"]},
    )

    assert created.status_code == 201, created.text
    assert created.json()["entry_types"] == entry_types
    assert created.json()["options"] == activity["options"]


def test_from_template_route_is_not_shadowed_by_activity_id(
    client: TestClient, study: Study, designer: UserAccount, bearer_headers
) -> None:
    """Route-ordering guard: POST .../activities/from-template must not be captured by /{activity_id}."""
    activity = _create_activity(client, study, designer, bearer_headers)
    saved = _save_template(client, study, activity["id"], designer, bearer_headers)

    response = client.post(
        f"/api/v1/studies/{study.id}/activities/from-template",
        headers=bearer_headers(designer),
        json={"template_id": saved.json()["id"]},
    )

    assert response.status_code == 201, response.text
    assert response.json()["id"] != activity["id"]
