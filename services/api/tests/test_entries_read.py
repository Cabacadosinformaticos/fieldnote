"""Tests for researcher entry reading: list filters, pagination, media presigning, timeline, adherence, and tags."""

from datetime import UTC, date, datetime, time, timedelta

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    Activity,
    AuditLog,
    Entry,
    EntryTag,
    MediaObject,
    Participant,
    Prompt,
    Study,
    Tag,
    UserAccount,
)
from app.models.enums import (
    EntryType,
    MediaStatus,
    ParticipantStatus,
    PromptStatus,
    StudyRole,
    UserRole,
)


def _add_member(session: Session, study: Study, user: UserAccount, role=StudyRole.MEMBER) -> None:
    """Attach a user to a study with the given role."""
    from app.models import StudyMember

    session.add(StudyMember(study_id=study.id, user_id=user.id, role=role))
    session.commit()


def _make_activity(session: Session, study: Study, title: str = "Walk") -> Activity:
    """Seed a multi-type activity so entries of any test type can reference it."""
    activity = Activity(
        study_id=study.id,
        title=title,
        entry_types=[EntryType.TEXT.value, EntryType.SCALE.value, EntryType.PHOTO.value],
        prompts_per_day=1,
        window_start=time(8, 0),
        window_end=time(20, 0),
        min_gap_minutes=30,
        expected_minutes=3,
    )
    session.add(activity)
    session.commit()
    return activity


def _make_entry(
    session: Session,
    participant: Participant,
    activity: Activity | None,
    entry_type: EntryType = EntryType.TEXT,
    *,
    recorded_at: datetime,
    body: str | None = "A note",
    value: int | None = None,
    scale_shown: dict[str, object] | None = None,
    choice: str | None = None,
    latitude: float | None = None,
    longitude: float | None = None,
    route: list[dict[str, object]] | None = None,
    weather: dict[str, object] | None = None,
    from_gallery: bool = False,
    captured_at: datetime | None = None,
) -> Entry:
    """Insert and commit a test Entry with received_at 5s after recorded_at by default (not late)."""
    entry = Entry(
        participant_id=participant.id,
        activity_id=activity.id if activity is not None else None,
        entry_type=entry_type,
        content_sha256="a" * 64,
        recorded_at=recorded_at,
        received_at=recorded_at + timedelta(seconds=5),
        body=body,
        value=value,
        scale_shown=scale_shown,
        choice=choice,
        latitude=latitude,
        longitude=longitude,
        weather=weather,
        from_gallery=from_gallery,
        captured_at=captured_at,
        # Only pass route when provided so default entries keep SQL NULL rather than [].
        **({"route": route} if route is not None else {}),
    )
    session.add(entry)
    session.commit()
    return entry


def _make_prompt(
    session: Session,
    participant: Participant,
    activity: Activity,
    *,
    plan_date: date,
    occurrence: int,
    status: PromptStatus,
    scheduled_at: datetime | None = None,
) -> Prompt:
    """Insert and commit a Prompt row for timeline or adherence tests."""
    prompt = Prompt(
        participant_id=participant.id,
        activity_id=activity.id,
        plan_date=plan_date,
        occurrence=occurrence,
        scheduled_at=scheduled_at,
        status=status,
    )
    session.add(prompt)
    session.commit()
    return prompt


BASE = datetime(2026, 1, 5, 9, 0, tzinfo=UTC)


def test_list_entries_filters_and_cursor_pagination(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Verify reverse-chronological cursor pagination, type_totals behaviour, and participant/activity/tag/date filters."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    first = make_participant(study, alias="P01")
    second = make_participant(study, alias="P02")
    walk = _make_activity(session, study, "Walk")
    sleep = _make_activity(session, study, "Sleep")

    tag = Tag(study_id=study.id, name="morning")
    session.add(tag)
    session.commit()

    one = _make_entry(session, first, walk, recorded_at=BASE + timedelta(hours=1))
    two = _make_entry(
        session,
        first,
        sleep,
        EntryType.SCALE,
        recorded_at=BASE + timedelta(hours=2),
        body=None,
        value=4,
        scale_shown={"scale_type": "numbers", "points": 5},
    )
    three = _make_entry(
        session, second, walk, EntryType.PHOTO, recorded_at=BASE + timedelta(hours=3), body=None
    )
    four = _make_entry(
        session, second, sleep, recorded_at=BASE + timedelta(hours=4), body="Another note"
    )
    session.add(EntryTag(entry_id=one.id, tag_id=tag.id))
    session.commit()

    headers = bearer_headers(user)
    url = f"/api/v1/studies/{study.id}/entries"

    first_page = client.get(url, params={"limit": 2}, headers=headers)
    assert first_page.status_code == 200
    body = first_page.json()
    assert [item["id"] for item in body["items"]] == [str(four.id), str(three.id)]
    assert body["next_cursor"]
    assert body["total"] == 4
    assert body["type_totals"] == {
        "text": 2,
        "photo": 1,
        "video": 0,
        "audio": 0,
        "scale": 1,
        "choice": 0,
        "drawing": 0,
    }

    second_page = client.get(
        url, params={"limit": 2, "cursor": body["next_cursor"]}, headers=headers
    )
    assert second_page.status_code == 200
    second_body = second_page.json()
    assert [item["id"] for item in second_body["items"]] == [str(two.id), str(one.id)]
    assert second_body["next_cursor"] is None
    assert second_body["total"] == 4

    listed = next(item for item in body["items"] if item["id"] == str(three.id))
    assert listed["participant_alias"] == "P02"
    assert listed["recorded_at"]
    assert listed["received_at"]
    assert listed["media"] == []

    by_participant = client.get(url, params={"participant_id": str(first.id)}, headers=headers)
    assert {item["id"] for item in by_participant.json()["items"]} == {str(one.id), str(two.id)}

    by_activity = client.get(url, params={"activity_id": str(walk.id)}, headers=headers)
    assert {item["id"] for item in by_activity.json()["items"]} == {str(one.id), str(three.id)}

    by_type = client.get(url, params={"entry_type": "text"}, headers=headers)
    assert {item["id"] for item in by_type.json()["items"]} == {str(one.id), str(four.id)}
    # The chips keep counting every type while one type is selected.
    assert by_type.json()["type_totals"] == {
        "text": 2,
        "photo": 1,
        "video": 0,
        "audio": 0,
        "scale": 1,
        "choice": 0,
        "drawing": 0,
    }
    assert by_participant.json()["type_totals"] == {
        "text": 1,
        "photo": 0,
        "video": 0,
        "audio": 0,
        "scale": 1,
        "choice": 0,
        "drawing": 0,
    }

    by_tag = client.get(url, params={"tag_id": str(tag.id)}, headers=headers)
    assert [item["id"] for item in by_tag.json()["items"]] == [str(one.id)]

    by_date = client.get(
        url,
        params={
            "date_from": (BASE + timedelta(hours=1, minutes=30)).isoformat(),
            "date_to": (BASE + timedelta(hours=3, minutes=30)).isoformat(),
        },
        headers=headers,
    )
    assert {item["id"] for item in by_date.json()["items"]} == {str(two.id), str(three.id)}

    invalid = client.get(url, params={"cursor": "not-a-cursor"}, headers=headers)
    assert invalid.status_code == 400
    assert invalid.json()["error"]["code"] == "invalid_cursor"


def test_list_entries_filters_text_free_and_late(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Check case-insensitive text search, free_only (no prompt_id), late_only, and combined filters."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study)
    activity = _make_activity(session, study)
    prompt = _make_prompt(
        session,
        participant,
        activity,
        plan_date=date(2026, 1, 5),
        occurrence=0,
        status=PromptStatus.ANSWERED,
    )
    free_walk = _make_entry(
        session, participant, activity, recorded_at=BASE, body="A walk in the morning"
    )
    prompted = _make_entry(
        session, participant, activity, recorded_at=BASE + timedelta(hours=1), body="A walk later"
    )
    prompted.prompt_id = prompt.id
    late = _make_entry(
        session, participant, activity, recorded_at=BASE + timedelta(hours=2), body="Slept in"
    )
    # 20 minutes between recorded_at and received_at crosses the late-submission threshold.
    late.received_at = late.recorded_at + timedelta(minutes=20)
    session.commit()
    headers = bearer_headers(user)
    url = f"/api/v1/studies/{study.id}/entries"

    by_text = client.get(url, params={"q": "WALK"}, headers=headers)
    assert {item["id"] for item in by_text.json()["items"]} == {str(free_walk.id), str(prompted.id)}
    assert by_text.json()["total"] == 2

    free = client.get(url, params={"free_only": True}, headers=headers)
    assert {item["id"] for item in free.json()["items"]} == {str(free_walk.id), str(late.id)}
    assert free.json()["total"] == 2

    late_only = client.get(url, params={"late_only": True}, headers=headers)
    assert [item["id"] for item in late_only.json()["items"]] == [str(late.id)]
    assert late_only.json()["total"] == 1

    combined = client.get(url, params={"q": "walk", "free_only": True}, headers=headers)
    assert [item["id"] for item in combined.json()["items"]] == [str(free_walk.id)]
    assert combined.json()["total"] == 1


def test_retrying_failed_media_publishes_an_event_and_audits_it(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Retrying entry media resets only FAILED objects to UPLOADED, emits media.process outbox event, and audits."""
    from app.models import OutboxEvent

    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study)
    activity = _make_activity(session, study)
    entry = _make_entry(session, participant, activity, recorded_at=BASE)
    failed = MediaObject(
        entry_id=entry.id,
        object_key=f"entries/{participant.id}/{entry.id}/failed",
        mime_type="image/jpeg",
        size_bytes=10,
        sha256="d" * 64,
        status=MediaStatus.FAILED,
    )
    processed = MediaObject(
        entry_id=entry.id,
        object_key=f"entries/{participant.id}/{entry.id}/processed",
        mime_type="image/jpeg",
        size_bytes=10,
        sha256="e" * 64,
        status=MediaStatus.PROCESSED,
    )
    session.add_all([failed, processed])
    session.commit()

    response = client.post(
        f"/api/v1/studies/{study.id}/entries/{entry.id}/media/retry",
        headers=bearer_headers(user),
    )

    assert response.status_code == 200, response.text
    assert response.json() == {
        "entry_id": str(entry.id),
        "media_ids": [str(failed.id)],
    }
    session.refresh(failed)
    session.refresh(processed)
    assert failed.status == MediaStatus.UPLOADED
    assert processed.status == MediaStatus.PROCESSED
    events = session.scalars(
        select(OutboxEvent).where(OutboxEvent.event_type == "media.process")
    ).all()
    assert [event.payload["media_object_id"] for event in events] == [str(failed.id)]
    audit = session.scalar(select(AuditLog).where(AuditLog.action == "media_retry_requested"))
    assert audit is not None
    assert audit.target == str(entry.id)
    assert audit.details["media_object_ids"] == [str(failed.id)]


def test_only_visible_participant_states_appear(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Only active, withdrawn, and removed participants' entries show up; pending, declined, and erasure_scheduled stay hidden."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    activity = _make_activity(session, study)

    statuses = {
        "active": ParticipantStatus.ACTIVE,
        "withdrawn": ParticipantStatus.WITHDRAWN,
        "removed": ParticipantStatus.REMOVED,
        "pending": ParticipantStatus.PENDING_APPROVAL,
        "declined": ParticipantStatus.DECLINED,
        "erasure": ParticipantStatus.ERASURE_SCHEDULED,
    }
    participants = {}
    for alias, status in statuses.items():
        participant = make_participant(study, alias=alias)
        participant.status = status
        session.commit()
        _make_entry(session, participant, activity, recorded_at=BASE, body=alias)
        participants[alias] = participant

    response = client.get(f"/api/v1/studies/{study.id}/entries", headers=bearer_headers(user))

    assert response.status_code == 200
    visible = {item["participant_alias"] for item in response.json()["items"]}
    assert visible == {"active", "withdrawn", "removed"}


def test_entries_require_membership_but_administrators_pass(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Ensure /entries requires study membership (401 anon, 403 outsider) while global admins always pass."""
    study = make_study()
    member = make_user(email="member@example.org")
    outsider = make_user(email="outsider@example.org")
    admin = make_user(email="admin@example.org", role=UserRole.ADMIN)
    _add_member(session, study, member)
    make_participant(study)

    url = f"/api/v1/studies/{study.id}/entries"
    assert client.get(url).status_code == 401
    assert client.get(url, headers=bearer_headers(outsider)).status_code == 403
    assert client.get(url, headers=bearer_headers(member)).status_code == 200
    assert client.get(url, headers=bearer_headers(admin)).status_code == 200


def test_entry_detail_signs_only_processed_media_and_audits_the_issue(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """Verify entry detail signs URLs and thumbnails solely for PROCESSED media and logs one media_urls_issued row."""
    from app.services import storage

    monkeypatch.setattr(storage, "object_exists", lambda key: key.endswith(".thumb.jpg"))
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study)
    activity = _make_activity(session, study)
    entry = _make_entry(session, participant, activity, recorded_at=BASE)

    processed = MediaObject(
        entry_id=entry.id,
        object_key=f"studies/{study.id}/photo.jpg",
        mime_type="image/jpeg",
        size_bytes=1024,
        sha256="b" * 64,
        status=MediaStatus.PROCESSED,
    )
    failed = MediaObject(
        entry_id=entry.id,
        object_key=f"studies/{study.id}/failed.jpg",
        mime_type="image/jpeg",
        size_bytes=512,
        sha256="c" * 64,
        status=MediaStatus.FAILED,
    )
    session.add_all([processed, failed])
    session.commit()

    response = client.get(
        f"/api/v1/studies/{study.id}/entries/{entry.id}", headers=bearer_headers(user)
    )

    assert response.status_code == 200
    body = response.json()
    media = {item["id"]: item for item in body["media"]}
    signed = media[str(processed.id)]
    assert signed["url"] is not None
    assert "X-Amz-Signature=" in signed["url"]
    assert "X-Amz-Expires=600" in signed["url"]
    assert f"/studies/{study.id}/photo.jpg" in signed["url"]
    assert signed["url_expires_at"]
    assert signed["thumbnail_url"] is not None
    assert f"/studies/{study.id}/photo.jpg.thumb.jpg" in signed["thumbnail_url"]
    assert signed["thumbnail_url_expires_at"]
    assert media[str(failed.id)]["url"] is None
    assert media[str(failed.id)]["thumbnail_url"] is None

    audits = session.scalars(select(AuditLog).where(AuditLog.action == "media_urls_issued")).all()
    assert len(audits) == 1
    assert audits[0].target == str(entry.id)
    assert audits[0].actor_id == user.id
    assert audits[0].details == {"study_id": str(study.id), "count": 1}
    # Check the batch action name: older code logged singular media_url_issued by mistake.
    assert (
        session.scalars(select(AuditLog).where(AuditLog.action == "media_url_issued")).all()
        == []
    )


def test_list_entries_signs_thumbnails_and_writes_single_audit_row(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """List view signs only the first processed photo/video thumbnail per entry, skips S3 HEAD checks, and audits once."""
    from app.services import storage

    # isto garante que a listagem nunca faz HEAD ao S3 por cada ficheiro
    def fail_head(_key: str) -> bool:
        raise AssertionError("list_entries must not call object_exists")

    monkeypatch.setattr(storage, "object_exists", fail_head)
    study = make_study()
    user = make_user()
    outsider = make_user(email="outsider-thumb@example.org")
    _add_member(session, study, user)
    participant = make_participant(study)
    activity = _make_activity(session, study)

    text_entry = _make_entry(session, participant, activity, recorded_at=BASE)
    photo_entry = _make_entry(
        session, participant, activity, EntryType.PHOTO, recorded_at=BASE + timedelta(hours=1)
    )
    video_entry = _make_entry(
        session, participant, activity, EntryType.VIDEO, recorded_at=BASE + timedelta(hours=2)
    )
    pending_entry = _make_entry(
        session, participant, activity, EntryType.PHOTO, recorded_at=BASE + timedelta(hours=3)
    )
    audio_entry = _make_entry(
        session, participant, activity, EntryType.AUDIO, recorded_at=BASE + timedelta(hours=4)
    )

    first_photo = MediaObject(
        entry_id=photo_entry.id,
        object_key=f"entries/{participant.id}/{photo_entry.id}/first.jpg",
        mime_type="image/jpeg",
        size_bytes=1024,
        sha256="1" * 64,
        status=MediaStatus.PROCESSED,
        created_at=BASE,
    )
    second_photo = MediaObject(
        entry_id=photo_entry.id,
        object_key=f"entries/{participant.id}/{photo_entry.id}/second.jpg",
        mime_type="image/jpeg",
        size_bytes=1024,
        sha256="2" * 64,
        status=MediaStatus.PROCESSED,
        created_at=BASE + timedelta(seconds=1),
    )
    failed_video = MediaObject(
        entry_id=video_entry.id,
        object_key=f"entries/{participant.id}/{video_entry.id}/failed.mp4",
        mime_type="video/mp4",
        size_bytes=2048,
        sha256="3" * 64,
        status=MediaStatus.FAILED,
    )
    processed_video = MediaObject(
        entry_id=video_entry.id,
        object_key=f"entries/{participant.id}/{video_entry.id}/ready.mp4",
        mime_type="video/mp4",
        size_bytes=4096,
        sha256="4" * 64,
        status=MediaStatus.PROCESSED,
    )
    processing_photo = MediaObject(
        entry_id=pending_entry.id,
        object_key=f"entries/{participant.id}/{pending_entry.id}/pending.jpg",
        mime_type="image/jpeg",
        size_bytes=512,
        sha256="5" * 64,
        status=MediaStatus.UPLOADED,
    )
    processed_audio = MediaObject(
        entry_id=audio_entry.id,
        object_key=f"entries/{participant.id}/{audio_entry.id}/clip.m4a",
        mime_type="audio/mp4",
        size_bytes=512,
        sha256="6" * 64,
        status=MediaStatus.PROCESSED,
    )
    session.add_all(
        [
            first_photo,
            second_photo,
            failed_video,
            processed_video,
            processing_photo,
            processed_audio,
        ]
    )
    session.commit()

    url = f"/api/v1/studies/{study.id}/entries"
    assert client.get(url, headers=bearer_headers(outsider)).status_code == 403

    response = client.get(url, headers=bearer_headers(user))
    assert response.status_code == 200
    by_entry = {item["id"]: item for item in response.json()["items"]}

    assert by_entry[str(text_entry.id)]["media"] == []

    photo_media = {m["id"]: m for m in by_entry[str(photo_entry.id)]["media"]}
    assert photo_media[str(first_photo.id)]["url"] is None
    first_thumb = photo_media[str(first_photo.id)]["thumbnail_url"]
    assert first_thumb is not None
    assert first_thumb.split("?")[0].endswith(storage.THUMBNAIL_SUFFIX)
    assert photo_media[str(first_photo.id)]["thumbnail_url_expires_at"] is not None
    # Second photo on the same entry gets no thumbnail on the list card (only the cover image is signed).
    assert photo_media[str(second_photo.id)]["thumbnail_url"] is None

    video_media = {m["id"]: m for m in by_entry[str(video_entry.id)]["media"]}
    assert video_media[str(failed_video.id)]["thumbnail_url"] is None
    video_thumb = video_media[str(processed_video.id)]["thumbnail_url"]
    assert video_thumb is not None
    assert video_thumb.split("?")[0].endswith(storage.THUMBNAIL_SUFFIX)
    assert video_media[str(processed_video.id)]["url"] is None

    pending_media = by_entry[str(pending_entry.id)]["media"][0]
    assert pending_media["thumbnail_url"] is None
    audio_media = by_entry[str(audio_entry.id)]["media"][0]
    assert audio_media["thumbnail_url"] is None

    audits = session.scalars(
        select(AuditLog).where(AuditLog.action == "thumbnail_urls_issued")
    ).all()
    assert len(audits) == 1
    assert audits[0].target == str(study.id)
    assert audits[0].actor_id == user.id
    assert audits[0].details == {"count": 2}

    # No thumbnails issued on a text-only filter, so no second audit row should appear.
    text_only = client.get(url, params={"entry_type": "text"}, headers=bearer_headers(user))
    assert text_only.status_code == 200
    # Check the batch action name: older code logged singular media_url_issued by mistake.
    assert (
        len(
            session.scalars(
                select(AuditLog).where(AuditLog.action == "thumbnail_urls_issued")
            ).all()
        )
        == 1
    )


def test_entry_detail_refuses_an_entry_of_another_study(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Prevent cross-study IDOR even when the caller is a member of both studies."""
    study = make_study(title="One")
    other = make_study(title="Two")
    user = make_user()
    _add_member(session, study, user)
    _add_member(session, other, user)
    participant = make_participant(other)
    activity = _make_activity(session, other)
    entry = _make_entry(session, participant, activity, recorded_at=BASE)

    response = client.get(
        f"/api/v1/studies/{study.id}/entries/{entry.id}", headers=bearer_headers(user)
    )

    assert response.status_code == 404


def test_timeline_has_one_lane_per_participant_and_hollow_expired_markers(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Verify timeline builds one lane per participant, renders expired prompts as hollow markers, and omits planned ones."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    first = make_participant(study, alias="P01")
    second = make_participant(study, alias="P02")
    activity = _make_activity(session, study)
    _make_entry(session, first, activity, recorded_at=BASE + timedelta(hours=1))
    _make_entry(
        session, second, activity, EntryType.PHOTO, recorded_at=BASE + timedelta(hours=2), body=None
    )
    _make_prompt(
        session,
        first,
        activity,
        plan_date=BASE.date(),
        occurrence=0,
        status=PromptStatus.EXPIRED,
        scheduled_at=BASE,
    )
    _make_prompt(
        session,
        second,
        activity,
        plan_date=BASE.date(),
        occurrence=0,
        status=PromptStatus.PLANNED,
        scheduled_at=BASE,
    )

    url = f"/api/v1/studies/{study.id}/timeline"
    response = client.get(
        url,
        params={
            "start": (BASE - timedelta(days=1)).isoformat(),
            "end": (BASE + timedelta(days=1)).isoformat(),
            "zoom": "hours",
        },
        headers=bearer_headers(user),
    )

    assert response.status_code == 200
    body = response.json()
    assert body["zoom"] == "hours"
    assert [lane["alias"] for lane in body["lanes"]] == ["P01", "P02"]
    lanes = {lane["alias"]: lane for lane in body["lanes"]}
    assert len(lanes["P01"]["entries"]) == 1
    assert lanes["P01"]["entries"][0]["entry_type"] == "text"
    assert lanes["P01"]["markers"][0]["hollow"] is True
    assert lanes["P01"]["markers"][0]["status"] == "expired"
    assert lanes["P02"]["markers"] == []

    filtered = client.get(
        url,
        params={
            "participant_id": str(first.id),
            "start": (BASE - timedelta(days=1)).isoformat(),
            "end": (BASE + timedelta(days=1)).isoformat(),
        },
        headers=bearer_headers(user),
    )
    assert len(filtered.json()["lanes"]) == 1

    invalid_zoom = client.get(url, params={"zoom": "minute"}, headers=bearer_headers(user))
    assert invalid_zoom.status_code == 422


def test_adherence_matrix_counts_states_and_free_entries(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Verify adherence matrix maps prompt statuses, excludes UNPLANNED/future PLANNED from denominator, and counts free entries."""
    study = make_study()
    study.starts_on = date(2026, 1, 5)
    study.ends_on = date(2026, 1, 6)
    session.commit()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study, alias="P01")
    activity = _make_activity(session, study)

    _make_prompt(
        session,
        participant,
        activity,
        plan_date=date(2026, 1, 5),
        occurrence=0,
        status=PromptStatus.ANSWERED,
        scheduled_at=BASE,
    )
    _make_prompt(
        session,
        participant,
        activity,
        plan_date=date(2026, 1, 5),
        occurrence=1,
        status=PromptStatus.EXPIRED,
        scheduled_at=BASE + timedelta(hours=2),
    )
    _make_prompt(
        session,
        participant,
        activity,
        plan_date=date(2026, 1, 6),
        occurrence=0,
        status=PromptStatus.SENT,
        scheduled_at=BASE + timedelta(days=1),
    )
    _make_prompt(
        session,
        participant,
        activity,
        plan_date=date(2026, 1, 6),
        occurrence=1,
        status=PromptStatus.PLANNED,
        scheduled_at=BASE + timedelta(days=1, hours=2),
    )
    _make_prompt(
        session,
        participant,
        activity,
        plan_date=date(2026, 1, 5),
        occurrence=2,
        status=PromptStatus.UNPLANNED,
    )
    _make_entry(
        session,
        participant,
        activity,
        recorded_at=datetime(2026, 1, 5, 12, 0, tzinfo=UTC),
    )

    response = client.get(
        f"/api/v1/studies/{study.id}/participants/{participant.id}/adherence",
        headers=bearer_headers(user),
    )

    assert response.status_code == 200
    body = response.json()
    assert body["participant"]["alias"] == "P01"
    assert body["slots"] == [0, 1]
    assert [day["date"] for day in body["days"]] == ["2026-01-05", "2026-01-06"]
    day_one = body["days"][0]
    assert day_one["free_entries"] == 1
    assert {cell["occurrence"]: cell["state"] for cell in day_one["cells"]} == {
        0: "answered",
        1: "expired",
    }
    day_two = body["days"][1]
    assert {cell["occurrence"]: cell["state"] for cell in day_two["cells"]} == {
        0: "sent_pending",
        1: "not_sent",
    }
    # 1 answered / (1 answered + 1 expired + 1 sent_pending) = 33.3%; not_sent stays out of the denominator.
    # Don't ask why 33.3 instead of 33.33, the API rounds to one decimal place.
    summary = body["summary"]
    assert summary["answered"] == 1
    assert summary["expired"] == 1
    assert summary["sent_pending"] == 1
    assert summary["not_sent"] == 1
    assert summary["denominator"] == 3
    assert summary["percentage"] == 33.3


def test_adherence_hides_a_participant_with_a_scheduled_erasure(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Return 404 for adherence of a participant pending erasure."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study)
    participant.status = ParticipantStatus.ERASURE_SCHEDULED
    session.commit()

    response = client.get(
        f"/api/v1/studies/{study.id}/participants/{participant.id}/adherence",
        headers=bearer_headers(user),
    )

    assert response.status_code == 404


def test_presign_get_uses_the_dashboard_gateway_and_path_style() -> None:
    """Verify presigned GET URLs target the dashboard media gateway with path-style addressing and never leak the secret key."""
    from app.config import settings
    from app.services.storage import presign_get

    first, first_expiry = presign_get("one/a.jpg")
    second, _ = presign_get("one/b.jpg")

    assert first != second
    assert first.startswith(
        f"{settings.media_dashboard_endpoint.rstrip('/')}/{settings.s3_bucket}/one/a.jpg?"
    )
    assert "one/a.jpg" in first
    assert "X-Amz-Signature=" in first
    assert "X-Amz-Credential=" in first
    assert "X-Amz-Expires=600" in first
    # Paranoia check: make sure the S3 secret key isn't hiding anywhere in the query string.
    assert settings.s3_secret_key not in first
    assert first_expiry > datetime.now(UTC)


def test_put_entry_tags_replaces_the_set_and_audits_it(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Verify PUT /tags replaces the entry's full tag set (including clearing to []) and audits every change."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study)
    activity = _make_activity(session, study)
    entry = _make_entry(session, participant, activity, recorded_at=BASE)

    morning = Tag(study_id=study.id, name="morning")
    evening = Tag(study_id=study.id, name="evening")
    session.add_all([morning, evening])
    session.commit()
    session.add(EntryTag(entry_id=entry.id, tag_id=morning.id))
    session.commit()

    url = f"/api/v1/studies/{study.id}/entries/{entry.id}/tags"
    response = client.put(
        url,
        json={"tag_ids": [str(evening.id), str(morning.id)]},
        headers=bearer_headers(user),
    )

    assert response.status_code == 200, response.text
    assert response.json()["entry_id"] == str(entry.id)
    assert {tag["name"] for tag in response.json()["tags"]} == {"morning", "evening"}

    replaced = client.put(
        url,
        json={"tag_ids": [str(evening.id)]},
        headers=bearer_headers(user),
    )
    assert replaced.status_code == 200
    assert [tag["name"] for tag in replaced.json()["tags"]] == ["evening"]

    cleared = client.put(url, json={"tag_ids": []}, headers=bearer_headers(user))
    assert cleared.status_code == 200
    assert cleared.json()["tags"] == []

    audits = session.scalars(select(AuditLog).where(AuditLog.action == "entry_tags_changed")).all()
    assert len(audits) == 3
    audited = {tag_id for audit in audits for tag_id in audit.details["tag_ids"]}
    assert audited == {str(morning.id), str(evening.id)}
    assert sorted(audits[0].details["tag_ids"]) == sorted([str(evening.id), str(morning.id)])
    assert audits[1].details["tag_ids"] == [str(evening.id)]
    assert audits[2].details["tag_ids"] == []


def test_put_entry_tags_rejects_unknown_tags_and_entries_of_other_studies(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Reject tags or entries belonging to another study with 404."""
    study = make_study(title="One")
    other = make_study(title="Two")
    user = make_user()
    _add_member(session, study, user)
    _add_member(session, other, user)
    participant = make_participant(study)
    activity = _make_activity(session, study)
    entry = _make_entry(session, participant, activity, recorded_at=BASE)
    foreign_tag = Tag(study_id=other.id, name="foreign")
    session.add(foreign_tag)
    session.commit()

    url = f"/api/v1/studies/{study.id}/entries/{entry.id}/tags"
    unknown = client.put(url, json={"tag_ids": [str(foreign_tag.id)]}, headers=bearer_headers(user))
    assert unknown.status_code == 404
    assert unknown.json()["error"]["code"] == "tag_not_found"

    other_participant = make_participant(other, alias="P02")
    other_activity = _make_activity(session, other, "Other")
    other_entry = _make_entry(session, other_participant, other_activity, recorded_at=BASE)
    wrong_study = client.put(
        f"/api/v1/studies/{study.id}/entries/{other_entry.id}/tags",
        json={"tag_ids": []},
        headers=bearer_headers(user),
    )
    assert wrong_study.status_code == 404


def test_list_entries_counts_tags_free_late_and_choice_across_pages(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Ensure aggregate totals (tagged_total, tag_totals, free_total, late_total) reflect the full match set, not just page 1."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study, alias="P01")
    activity = _make_activity(session, study)
    prompt = _make_prompt(
        session,
        participant,
        activity,
        plan_date=date(2026, 1, 5),
        occurrence=0,
        status=PromptStatus.ANSWERED,
    )
    morning = Tag(study_id=study.id, name="morning")
    evening = Tag(study_id=study.id, name="evening")
    session.add_all([morning, evening])
    session.commit()

    # 3 entries across multiple pages (limit=1 later): 2 tagged, 2 free, 1 late, 1 choice.
    free_tagged = _make_entry(
        session,
        participant,
        activity,
        EntryType.CHOICE,
        recorded_at=BASE,
        body=None,
        choice="Café",
    )
    prompted_tagged = _make_entry(
        session, participant, activity, recorded_at=BASE + timedelta(hours=1), body="Prompted"
    )
    prompted_tagged.prompt_id = prompt.id
    late_free = _make_entry(
        session, participant, activity, recorded_at=BASE + timedelta(hours=2), body="Late"
    )
    late_free.received_at = late_free.recorded_at + timedelta(minutes=25)
    session.add_all(
        [
            EntryTag(entry_id=free_tagged.id, tag_id=morning.id),
            EntryTag(entry_id=free_tagged.id, tag_id=evening.id),
            EntryTag(entry_id=prompted_tagged.id, tag_id=morning.id),
        ]
    )
    session.commit()

    url = f"/api/v1/studies/{study.id}/entries"
    headers = bearer_headers(user)

    page = client.get(url, params={"limit": 1}, headers=headers)
    assert page.status_code == 200
    body = page.json()
    assert len(body["items"]) == 1
    assert body["total"] == 3
    assert body["tagged_total"] == 2
    assert body["tag_totals"] == {str(morning.id): 2, str(evening.id): 1}
    assert body["free_total"] == 2
    assert body["late_total"] == 1
    assert body["type_totals"]["choice"] == 1

    # Filtering by free_only still keeps late_total scoped to free entries, and vice versa.
    only_free = client.get(url, params={"free_only": True, "limit": 1}, headers=headers)
    assert only_free.status_code == 200
    assert only_free.json()["free_total"] == 2
    assert only_free.json()["late_total"] == 1
    assert only_free.json()["tagged_total"] == 1

    only_late = client.get(url, params={"late_only": True}, headers=headers)
    assert only_late.status_code == 200
    assert only_late.json()["free_total"] == 1
    assert only_late.json()["late_total"] == 1

    choice_only = client.get(url, params={"entry_type": "choice"}, headers=headers)
    assert choice_only.status_code == 200
    assert choice_only.json()["items"][0]["choice"] == "Café"
    assert choice_only.json()["items"][0]["entry_type"] == "choice"


def test_entry_detail_audits_media_count_location_and_exposes_prompt_times(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Verify entry detail exposes prompt lifecycle timestamps and logs separate audits for media URLs and GPS coordinates."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study)
    activity = _make_activity(session, study, "Check-in")
    prompt = Prompt(
        participant_id=participant.id,
        activity_id=activity.id,
        plan_date=date(2026, 1, 5),
        occurrence=0,
        scheduled_at=BASE,
        sent_at=BASE + timedelta(minutes=1),
        shown_at=BASE + timedelta(minutes=2),
        opened_at=BASE + timedelta(minutes=3),
        status=PromptStatus.ANSWERED,
    )
    session.add(prompt)
    session.flush()

    with_media_and_loc = _make_entry(
        session,
        participant,
        activity,
        EntryType.PHOTO,
        recorded_at=BASE + timedelta(minutes=4),
        body=None,
        latitude=38.71667,
        longitude=-9.13333,
    )
    with_media_and_loc.prompt_id = prompt.id
    session.flush()
    for index in range(2):
        session.add(
            MediaObject(
                entry_id=with_media_and_loc.id,
                object_key=f"studies/{study.id}/img-{index}.jpg",
                mime_type="image/jpeg",
                size_bytes=512,
                sha256=str(index) * 64,
                status=MediaStatus.PROCESSED,
            )
        )
    plain = _make_entry(session, participant, activity, recorded_at=BASE + timedelta(hours=1))
    session.commit()

    headers = bearer_headers(user)
    detail = client.get(
        f"/api/v1/studies/{study.id}/entries/{with_media_and_loc.id}",
        headers=headers,
    )
    assert detail.status_code == 200
    body = detail.json()
    assert body["activity_title"] == "Check-in"
    assert body["recorded_at"] is not None
    assert body["prompt_sent_at"] == prompt.sent_at.isoformat().replace("+00:00", "Z")
    assert body["prompt_shown_at"] == prompt.shown_at.isoformat().replace("+00:00", "Z")
    assert body["prompt_opened_at"] == prompt.opened_at.isoformat().replace("+00:00", "Z")
    assert body["prompt_plan_date"] == prompt.plan_date.isoformat()
    assert body["prompt_occurrence"] == prompt.occurrence
    assert body["prompt_scheduled_at"] == prompt.scheduled_at.isoformat().replace("+00:00", "Z")

    listed = client.get(
        f"/api/v1/studies/{study.id}/entries", headers=headers
    ).json()["items"]
    listed_entry = next(item for item in listed if item["id"] == str(with_media_and_loc.id))
    assert listed_entry["prompt_plan_date"] == prompt.plan_date.isoformat()
    assert listed_entry["prompt_occurrence"] == prompt.occurrence
    assert listed_entry["prompt_scheduled_at"] == prompt.scheduled_at.isoformat().replace(
        "+00:00", "Z"
    )

    # Opening detail of a plain entry without location/media shouldn't write extra audit noise.
    plain_detail = client.get(f"/api/v1/studies/{study.id}/entries/{plain.id}", headers=headers)
    assert plain_detail.status_code == 200
    assert plain_detail.json()["prompt_sent_at"] is None

    media_audits = session.scalars(
        select(AuditLog).where(AuditLog.action == "media_urls_issued")
    ).all()
    assert len(media_audits) == 1
    assert media_audits[0].target == str(with_media_and_loc.id)
    assert media_audits[0].details == {"study_id": str(study.id), "count": 2}

    location_audits = session.scalars(
        select(AuditLog).where(AuditLog.action == "entry_location_read")
    ).all()
    assert len(location_audits) == 1
    assert location_audits[0].target == str(with_media_and_loc.id)
    assert location_audits[0].details == {"study_id": str(study.id)}


def test_route_points_are_only_returned_by_audited_entry_detail(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """List view returns only route_point_count; full GPS breadcrumbs require detail view and log entry_route_read."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study)
    activity = _make_activity(session, study)
    points = [
        {"lat": 38.7, "lon": -9.1, "t": "2026-01-05T09:00:00Z", "acc": 5},
        {"lat": 38.71, "lon": -9.11, "t": "2026-01-05T09:00:30Z", "acc": None},
    ]
    entry = _make_entry(
        session, participant, activity, recorded_at=BASE, route=points
    )
    headers = bearer_headers(user)

    listed = client.get(f"/api/v1/studies/{study.id}/entries", headers=headers).json()["items"][0]
    detail = client.get(
        f"/api/v1/studies/{study.id}/entries/{entry.id}", headers=headers
    ).json()

    assert listed["route_point_count"] == 2
    assert listed["route"] is None
    assert detail["route_point_count"] == 2
    assert detail["route"][0]["lat"] == 38.7
    assert detail["route"][1]["acc"] is None
    audits = session.scalars(
        select(AuditLog).where(AuditLog.action == "entry_route_read")
    ).all()
    assert len(audits) == 1
    assert audits[0].target == str(entry.id)
    assert audits[0].details == {"study_id": str(study.id)}


def test_entry_list_and_detail_return_weather_and_gallery_context(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Ensure weather snapshot and gallery-upload provenance (from_gallery, captured_at) appear in both list and detail."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study)
    activity = _make_activity(session, study)
    weather = {
        "temperature_c": 14.5,
        "precipitation_mm": 0,
        "wind_kmh": 12,
        "weather_code": 0,
        "source": "open-meteo",
        "fetched_at": BASE.isoformat().replace("+00:00", "Z"),
    }
    entry = _make_entry(
        session,
        participant,
        activity,
        recorded_at=BASE,
        latitude=38.7,
        longitude=-9.1,
        weather=weather,
        from_gallery=True,
        captured_at=BASE - timedelta(minutes=30),
    )
    headers = bearer_headers(user)

    listed = client.get(
        f"/api/v1/studies/{study.id}/entries",
        headers=headers,
    ).json()["items"][0]
    detail = client.get(
        f"/api/v1/studies/{study.id}/entries/{entry.id}",
        headers=headers,
    ).json()

    for result in (listed, detail):
        assert result["weather"]["temperature_c"] == 14.5
        assert result["weather"]["source"] == "open-meteo"
        assert datetime.fromisoformat(
            result["weather"]["fetched_at"].replace("Z", "+00:00")
        ) == BASE
        assert result["from_gallery"] is True
        assert datetime.fromisoformat(result["captured_at"].replace("Z", "+00:00")) == (
            BASE - timedelta(minutes=30)
        )
