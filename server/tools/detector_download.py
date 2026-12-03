"""Downloads the injection detector model files once, at setup time (S5-16). Developer/setup tool only.

Run (inside server/):
  .venv/Scripts/python -m tools.detector_download

- The files are the assets of the public repository's `detector-tur4` release (injection.MODEL_RELEASE_URL): no
  GitHub or Hugging Face account is needed, and no credential or extra header is ever sent.
- They go to injection.MODEL_DIR (server/models/injection-guard-tur4, git-ignored). A file that is already there with
  the expected SHA-256 (injection.MODEL_FILES) is not downloaded again.
- A file is streamed to `<name>.part` first; only when its SHA-256 matches is it moved into place (os.replace).
  Otherwise the `.part` file is deleted, so a wrong file is never kept.
- Output: one line per file, `<name>: ok | downloaded | checksum mismatch | download failed`. File contents and
  error details are never printed. Exit 0 when every file is in place, otherwise 1.
The server never downloads anything; it only loads the checked folder (app/filters/injection.py).
"""
import argparse
import hashlib
import os
import sys
from collections.abc import Sequence
from contextlib import ExitStack
from pathlib import Path

import httpx

from app.filters import injection

TIMEOUT_SECONDS = 60.0  # per connect/read step, not for the whole ~1.27 GB file

OK = "ok"
DOWNLOADED = "downloaded"
MISMATCH = "checksum mismatch"
FAILED = "download failed"


def _is_in_place(path: Path, expected: str) -> bool:
    try:
        return path.is_file() and injection.file_sha256(path) == expected.lower()
    except OSError:
        return False


def _remove(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass


def _download(client: httpx.Client, url: str, target: Path, expected: str) -> str:
    """Stream url to target.part, then move it into place if its SHA-256 matches. Returns the result word."""
    part = target.with_name(target.name + ".part")
    digest = hashlib.sha256()
    try:
        with client.stream("GET", url) as response:
            response.raise_for_status()
            with open(part, "wb") as handle:
                for chunk in response.iter_bytes():
                    digest.update(chunk)
                    handle.write(chunk)
    except (httpx.HTTPError, OSError):
        _remove(part)
        return FAILED
    if digest.hexdigest() != expected.lower():
        _remove(part)
        return MISMATCH
    try:
        os.replace(part, target)
    except OSError:
        _remove(part)
        return FAILED
    return DOWNLOADED


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m tools.detector_download",
        description="Download the injection detector model files from the detector-tur4 release and check them.",
    )
    parser.parse_args(list(argv) if argv is not None else None)

    # Read at call time: the folder, the file list and the address are the current module values.
    model_dir = Path(injection.MODEL_DIR)
    files = dict(injection.MODEL_FILES)
    base_url = injection.MODEL_RELEASE_URL
    try:
        model_dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        print("model folder: download failed")
        return 1

    all_ok = bool(files)
    with ExitStack() as stack:
        client = None  # opened only when a file has to be downloaded
        for name, expected in files.items():
            if _is_in_place(model_dir / name, expected):
                result = OK
            else:
                if client is None:
                    client = stack.enter_context(httpx.Client(timeout=TIMEOUT_SECONDS, follow_redirects=True))
                result = _download(client, base_url + name, model_dir / name, expected)
            print(f"{name}: {result}")
            all_ok = all_ok and result in (OK, DOWNLOADED)
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
