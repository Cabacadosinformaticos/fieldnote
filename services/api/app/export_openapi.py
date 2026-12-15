"""Dump the FastAPI OpenAPI spec to ``services/api/openapi.json`` for client codegen."""

import json
from pathlib import Path

from app.main import app

OUTPUT_PATH = Path(__file__).resolve().parent.parent / "openapi.json"


def main() -> None:
    """Serialize the generated OpenAPI schema with deterministic key order."""
    schema = app.openapi()
    OUTPUT_PATH.write_text(
        json.dumps(schema, indent=2, sort_keys=True, ensure_ascii=False) + "\n",
        encoding="utf-8",
        # LF on every platform, so exporting on Windows does not rewrite the whole file.
        newline="\n",
    )


if __name__ == "__main__":
    main()
