"""Integration tests running real ffmpeg/ffprobe on generated samples."""

from pathlib import Path

import pytest

from media_worker.processing import (
    MediaProcessingError,
    UnsupportedMediaError,
    probe_media,
    process_audio,
    process_media,
    process_photo,
    process_video,
)
from tests.conftest import Samples
from tests.support import first_stream, metadata_tags, probe

SENSITIVE_PARTS = ("gps", "location", "title", "comment", "secret")


def assert_no_sensitive_metadata(path: Path) -> None:
    """Fail if any container or stream tag contains GPS, location, title or secret values."""
    suspicious = {
        name: value
        for name, value in metadata_tags(path).items()
        if any(part in f"{name} {value}".lower() for part in SENSITIVE_PARTS)
    }
    assert suspicious == {}


def test_probe_detects_the_real_media_type(samples: Samples) -> None:
    """probe_media identifies photo, video and audio files from their container/streams."""
    photo = probe_media(samples.photo)
    video = probe_media(samples.video)
    audio = probe_media(samples.audio)

    assert (photo.kind, photo.mime_type) == ("photo", "image/jpeg")
    assert (video.kind, video.mime_type) == ("video", "video/mp4")
    assert (audio.kind, audio.mime_type) == ("audio", "audio/mp4")


def test_photo_is_reencoded_without_exif_and_gets_a_thumbnail(
    samples: Samples, tmp_path: Path
) -> None:
    """Photo transcoding strips EXIF GPS bytes and writes a <=480px JPEG thumbnail."""
    assert b"Exif" in samples.photo.read_bytes()

    output = tmp_path / "photo.jpg"
    thumbnail = tmp_path / "thumbnail.jpg"
    result = process_photo(samples.photo, output, thumbnail)

    assert result.mime_type == "image/jpeg"
    assert result.thumbnail_path == thumbnail
    assert b"Exif" not in output.read_bytes()
    assert b"Exif" not in thumbnail.read_bytes()

    payload = probe(output)
    stream = first_stream(payload, "video")
    assert stream["codec_name"] == "mjpeg"
    assert (
        "jpeg" in payload["format"]["format_name"] or "image2" in payload["format"]["format_name"]
    )
    assert_no_sensitive_metadata(output)

    thumbnail_stream = first_stream(probe(thumbnail), "video")
    assert thumbnail_stream["codec_name"] == "mjpeg"
    assert max(thumbnail_stream["width"], thumbnail_stream["height"]) <= 480


def test_video_is_h264_mp4_with_aac_and_a_thumbnail(samples: Samples, tmp_path: Path) -> None:
    """Video transcoding outputs faststart H.264/AAC MP4 without tags plus a thumbnail."""
    assert "location" in {name.lower() for name in metadata_tags(samples.video)}

    output = tmp_path / "video.mp4"
    thumbnail = tmp_path / "thumbnail.jpg"
    result = process_video(samples.video, output, thumbnail)

    assert result.mime_type == "video/mp4"
    payload = probe(output)
    video_stream = first_stream(payload, "video")
    audio_stream = first_stream(payload, "audio")
    assert video_stream["codec_name"] == "h264"
    assert audio_stream["codec_name"] == "aac"
    assert "mp4" in payload["format"]["format_name"]
    assert video_stream["width"] <= 1280
    assert video_stream["height"] <= 720
    assert_no_sensitive_metadata(output)

    data = output.read_bytes()
    # o átomo moov tem de vir antes do mdat por causa do +faststart
    assert data.find(b"moov") < data.find(b"mdat")

    thumbnail_stream = first_stream(probe(thumbnail), "video")
    assert thumbnail_stream["codec_name"] == "mjpeg"
    assert max(thumbnail_stream["width"], thumbnail_stream["height"]) <= 480


def test_hd_video_is_downscaled_to_720p(samples: Samples, tmp_path: Path) -> None:
    """1080p inputs are scaled down to fit inside 1280x720."""
    output = tmp_path / "hd.mp4"
    thumbnail = tmp_path / "thumbnail.jpg"
    process_video(samples.hd_video, output, thumbnail)

    stream = first_stream(probe(output), "video")
    assert stream["width"] <= 1280
    assert stream["height"] <= 720
    assert stream["width"] * stream["height"] < 1920 * 1080


def test_audio_is_aac_m4a_without_metadata(samples: Samples, tmp_path: Path) -> None:
    """Audio transcoding produces stripped AAC M4A with no thumbnail."""
    assert "location" in {name.lower() for name in metadata_tags(samples.audio)}

    output = tmp_path / "audio.m4a"
    result = process_audio(samples.audio, output)

    assert result.mime_type == "audio/mp4"
    assert result.thumbnail_path is None
    payload = probe(output)
    assert first_stream(payload, "audio")["codec_name"] == "aac"
    assert "mp4" in payload["format"]["format_name"]
    assert_no_sensitive_metadata(output)


def test_process_media_dispatches_photos(samples: Samples, tmp_path: Path) -> None:
    """process_media routes probed files to the matching encoder and names outputs."""
    workdir = tmp_path / "work"
    result = process_media(samples.photo, workdir)

    assert result.kind == "photo"
    assert result.path == workdir / "processed.jpg"
    assert result.thumbnail_path == workdir / "thumbnail.jpg"
    assert result.path.is_file()
    assert result.thumbnail_path.is_file()


def test_non_media_input_is_rejected(tmp_path: Path) -> None:
    """Plain text files are rejected by both probe_media and process_media."""
    source = tmp_path / "notes.txt"
    source.write_text("this is not a media file", encoding="utf-8")

    with pytest.raises(UnsupportedMediaError):
        probe_media(source)
    with pytest.raises(MediaProcessingError):
        process_media(source, tmp_path / "work")


def test_processing_functions_reject_the_wrong_kind(samples: Samples, tmp_path: Path) -> None:
    """Each kind-specific encoder rejects inputs whose probed kind differs."""
    with pytest.raises(UnsupportedMediaError):
        process_photo(samples.video, tmp_path / "out.jpg", tmp_path / "thumb.jpg")
    with pytest.raises(UnsupportedMediaError):
        process_video(samples.photo, tmp_path / "out.mp4", tmp_path / "thumb.jpg")
    with pytest.raises(UnsupportedMediaError):
        process_audio(samples.video, tmp_path / "out.m4a")


def test_missing_input_is_reported(tmp_path: Path) -> None:
    """Missing paths raise MediaProcessingError before spawning ffprobe."""
    with pytest.raises(MediaProcessingError, match="does not exist"):
        probe_media(tmp_path / "missing.jpg")


def test_ffprobe_and_ffmpeg_commands_include_protocol_whitelist_and_nostdin(
    samples: Samples, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every subprocess invocation must restrict protocols to file,pipe before -i."""
    from media_worker import processing

    recorded: list[list[str]] = []
    real_run = processing._run

    def spy_run(command: list[str], timeout: int):
        recorded.append(list(command))
        return real_run(command, timeout)

    monkeypatch.setattr(processing, "_run", spy_run)

    process_photo(samples.photo, tmp_path / "p.jpg", tmp_path / "p.thumb.jpg")
    process_video(samples.video, tmp_path / "v.mp4", tmp_path / "v.thumb.jpg")
    process_audio(samples.audio, tmp_path / "a.m4a")

    assert recorded
    for command in recorded:
        assert "-protocol_whitelist" in command
        wl_index = command.index("-protocol_whitelist")
        assert command[wl_index + 1] == "file,pipe"
        input_index = command.index("-i")
        assert wl_index < input_index
        if command[0] == processing.FFMPEG:
            assert "-nostdin" in command


@pytest.mark.parametrize("format_name", ["hls", "hls,applehttp", "concat", "mpegts"])
def test_probe_rejects_disallowed_demuxer_containers(
    format_name: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """HLS, concat and MPEG-TS containers are rejected even if ffprobe can parse them."""
    import json
    import subprocess

    from media_worker import processing

    fake_file = tmp_path / "playlist.m3u8"
    fake_file.write_text("#EXTM3U\n", encoding="utf-8")

    payload = json.dumps(
        {
            "format": {"format_name": format_name},
            "streams": [{"codec_type": "video", "codec_name": "h264"}],
        }
    )

    def fake_run(command: list[str], timeout: int) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(command, 0, stdout=payload, stderr="")

    monkeypatch.setattr(processing, "_run", fake_run)

    with pytest.raises(MediaProcessingError, match="unsupported container"):
        probe_media(fake_file)


def test_transparent_png_keeps_alpha_and_gets_a_white_thumbnail(tmp_path: Path) -> None:
    """A drawing (transparent PNG) stays PNG with alpha; its thumbnail is flattened on white."""
    import subprocess

    from media_worker.processing import FFMPEG

    drawing = tmp_path / "drawing.png"
    # Fully transparent 200x100 canvas with one opaque black box, like a stroke on a drawing.
    subprocess.run(
        [
            FFMPEG,
            "-nostdin",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=black@0.0:s=200x100,format=rgba",
            "-vf",
            "drawbox=x=90:y=40:w=20:h=20:c=black@1.0:t=fill",
            "-frames:v",
            "1",
            str(drawing),
        ],
        check=True,
    )

    result = process_media(drawing, tmp_path / "work")

    assert result.mime_type == "image/png"
    stream = first_stream(probe(result.path), "video")
    assert stream["codec_name"] == "png"
    assert stream["pix_fmt"] == "rgba"
    assert result.thumbnail_path is not None
    # Corner pixel of the thumbnail must be white (flattened), not black.
    corner = subprocess.run(
        [
            FFMPEG,
            "-nostdin",
            "-loglevel",
            "error",
            "-i",
            str(result.thumbnail_path),
            "-vf",
            "crop=2:2:0:0",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-",
        ],
        check=True,
        capture_output=True,
    ).stdout
    assert all(channel > 240 for channel in corner)
