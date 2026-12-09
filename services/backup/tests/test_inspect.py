"""Tests for the backup archive inspection command."""

import io

from backup.crypto import ChunkEncryptor, LegacyChunkEncryptor, public_key_id
from backup.inspect import main


def test_inspect_reports_v2_format_key_id_and_size(
    tmp_path, monkeypatch, capsys, private_key
):
    """The public key id is useful when choosing a private key for restore."""
    archive_path = tmp_path / "backup.fnb"
    sink = io.BytesIO()
    writer = ChunkEncryptor(sink, private_key.public_key())
    writer.write(b"inspection test")
    writer.finish({})
    archive_path.write_bytes(sink.getvalue())
    monkeypatch.setattr("sys.argv", ["backup.inspect", str(archive_path)])

    assert main() == 0
    assert capsys.readouterr().out == (
        f"format=FNBACKUP2 key_id={public_key_id(private_key.public_key())} "
        f"size={archive_path.stat().st_size}\n"
    )


def test_inspect_accepts_v1_archives_without_a_key_id(tmp_path, monkeypatch, capsys):
    """Legacy archives remain identifiable without supplying their symmetric key."""
    archive_path = tmp_path / "legacy.fnb"
    sink = io.BytesIO()
    writer = LegacyChunkEncryptor(sink, bytes(range(32)))
    writer.write(b"inspection test")
    writer.finish({})
    archive_path.write_bytes(sink.getvalue())
    monkeypatch.setattr("sys.argv", ["backup.inspect", str(archive_path)])

    assert main() == 0
    assert capsys.readouterr().out == (
        f"format=FNBACKUP1 key_id=none size={archive_path.stat().st_size}\n"
    )


def test_inspect_rejects_an_unknown_header(tmp_path, monkeypatch, capsys):
    """Unknown files are not reported as successfully inspected backups."""
    archive_path = tmp_path / "not-a-backup.fnb"
    archive_path.write_bytes(b"not an archive")
    monkeypatch.setattr("sys.argv", ["backup.inspect", str(archive_path)])

    assert main() == 1
    assert "cannot inspect archive:" in capsys.readouterr().err
