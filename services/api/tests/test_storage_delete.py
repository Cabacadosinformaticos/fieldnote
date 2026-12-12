"""Tests for S3 object deletion with botocore's Stubber (BK-005)."""

import uuid

import boto3
import pytest
from botocore.config import Config
from botocore.stub import Stubber

from app.config import settings
from app.services import storage


def _stubbed_client(monkeypatch: pytest.MonkeyPatch):
    """Create a boto3 S3 client wired with dummy creds so Stubber intercepts all calls."""
    client = boto3.client(
        "s3",
        endpoint_url=settings.s3_endpoint,
        region_name=settings.s3_region,
        aws_access_key_id="test",
        aws_secret_access_key="test",
        config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
    )
    monkeypatch.setattr(storage, "_client", lambda _endpoint: client)
    return client


def test_delete_participant_objects_clean_run(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify single-page list_objects_v2 + delete_objects returns exact deleted count."""
    client = _stubbed_client(monkeypatch)
    participant_id = uuid.uuid4()
    prefix = f"entries/{participant_id}/"
    keys = [f"{prefix}e1/a.jpg", f"{prefix}e1/a.jpg.thumb.jpg"]

    with Stubber(client) as stubber:
        stubber.add_response(
            "list_objects_v2",
            {"IsTruncated": False, "Contents": [{"Key": key} for key in keys]},
            {"Bucket": settings.s3_bucket, "Prefix": prefix},
        )
        stubber.add_response(
            "delete_objects",
            {},
            {
                "Bucket": settings.s3_bucket,
                "Delete": {"Objects": [{"Key": key} for key in keys], "Quiet": True},
            },
        )

        deleted = storage.delete_participant_objects(participant_id)

        stubber.assert_no_pending_responses()

    assert deleted == 2


def test_delete_participant_objects_empty_prefix(monkeypatch: pytest.MonkeyPatch) -> None:
    """Skip delete_objects when the participant prefix has no keys at all."""
    client = _stubbed_client(monkeypatch)
    participant_id = uuid.uuid4()
    prefix = f"entries/{participant_id}/"

    with Stubber(client) as stubber:
        stubber.add_response(
            "list_objects_v2",
            {"IsTruncated": False},
            {"Bucket": settings.s3_bucket, "Prefix": prefix},
        )

        deleted = storage.delete_participant_objects(participant_id)

        stubber.assert_no_pending_responses()

    assert deleted == 0


def test_delete_participant_objects_several_pages(monkeypatch: pytest.MonkeyPatch) -> None:
    """Follow NextContinuationToken across paginated S3 listings and sum deleted counts."""
    client = _stubbed_client(monkeypatch)
    participant_id = uuid.uuid4()
    prefix = f"entries/{participant_id}/"
    page_one = [f"{prefix}e1/a.jpg", f"{prefix}e1/b.jpg"]
    page_two = [f"{prefix}e2/c.jpg"]

    with Stubber(client) as stubber:
        stubber.add_response(
            "list_objects_v2",
            {
                "IsTruncated": True,
                "NextContinuationToken": "page-2",
                "Contents": [{"Key": key} for key in page_one],
            },
            {"Bucket": settings.s3_bucket, "Prefix": prefix},
        )
        stubber.add_response(
            "delete_objects",
            {},
            {
                "Bucket": settings.s3_bucket,
                "Delete": {"Objects": [{"Key": key} for key in page_one], "Quiet": True},
            },
        )
        stubber.add_response(
            "list_objects_v2",
            {"IsTruncated": False, "Contents": [{"Key": key} for key in page_two]},
            {"Bucket": settings.s3_bucket, "Prefix": prefix, "ContinuationToken": "page-2"},
        )
        stubber.add_response(
            "delete_objects",
            {},
            {
                "Bucket": settings.s3_bucket,
                "Delete": {"Objects": [{"Key": key} for key in page_two], "Quiet": True},
            },
        )

        deleted = storage.delete_participant_objects(participant_id)

        stubber.assert_no_pending_responses()

    assert deleted == 3


def test_delete_participant_objects_raises_after_attempting_all_pages_on_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Attempt all pages before raising StorageDeleteError with only the failed keys."""
    client = _stubbed_client(monkeypatch)
    participant_id = uuid.uuid4()
    prefix = f"entries/{participant_id}/"
    page_one = [f"{prefix}e1/ok.jpg", f"{prefix}e1/stuck.jpg"]
    page_two = [f"{prefix}e2/also-ok.jpg", f"{prefix}e2/also-stuck.jpg"]

    with Stubber(client) as stubber:
        stubber.add_response(
            "list_objects_v2",
            {
                "IsTruncated": True,
                "NextContinuationToken": "page-2",
                "Contents": [{"Key": key} for key in page_one],
            },
            {"Bucket": settings.s3_bucket, "Prefix": prefix},
        )
        stubber.add_response(
            "delete_objects",
            {
                "Errors": [
                    {
                        "Key": page_one[1],
                        "Code": "InternalError",
                        "Message": "temporary error",
                    }
                ]
            },
            {
                "Bucket": settings.s3_bucket,
                "Delete": {"Objects": [{"Key": key} for key in page_one], "Quiet": True},
            },
        )
        stubber.add_response(
            "list_objects_v2",
            {"IsTruncated": False, "Contents": [{"Key": key} for key in page_two]},
            {"Bucket": settings.s3_bucket, "Prefix": prefix, "ContinuationToken": "page-2"},
        )
        stubber.add_response(
            "delete_objects",
            {
                "Errors": [
                    {
                        "Key": page_two[1],
                        "Code": "AccessDenied",
                        "Message": "denied",
                    }
                ]
            },
            {
                "Bucket": settings.s3_bucket,
                "Delete": {"Objects": [{"Key": key} for key in page_two], "Quiet": True},
            },
        )

        with pytest.raises(storage.StorageDeleteError) as exc_info:
            storage.delete_participant_objects(participant_id)

        # Page 2 must still have been attempted before raising.
        stubber.assert_no_pending_responses()

    assert exc_info.value.keys == (page_one[1], page_two[1])
    assert exc_info.value.deleted == 2
