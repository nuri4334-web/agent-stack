#!/usr/bin/env python3
"""Server command for the desktop end-to-end run: the real desktop runner on a temporary database with fakes.

It reuses the isolation of web/e2e/start_server.py (fake AI, no detector model, no real service, never .env).
"""
import argparse
import os
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "web" / "e2e"))
import start_server  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    port = parser.parse_args().port
    db_path = start_server.verify_safety_lock()
    start_server.configure_isolated_env(db_path, "127.0.0.1", port, f"http://localhost:{port}")
    sys.path.insert(0, str(REPO / "server"))
    # Keep the database when it is already there, so that "Try again" and a second start find the same accounts.
    if db_path.exists():
        from app.filters import injection

        class _Quiet:
            def predict(self, text):
                return [0.0]

        injection._loader = _Quiet
        from app.main import app
    else:
        app = start_server.bootstrap_application(db_path, os.environ["E2E_TEST_LOGIN_CODE"])
    from app import desktop_run

    desktop_run.run(port, app=app)


if __name__ == "__main__":
    main()
