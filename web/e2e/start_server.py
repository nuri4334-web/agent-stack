#!/usr/bin/env python3
"""Isolated backend launcher for Playwright end-to-end tests (S6-23).

Safety invariants:
1. Refuses to start (non-zero exit code, zero files touched) unless `AI_PROVIDER` is explicitly `"fake"`
   and `DATABASE_PATH` points to a file inside the OS temporary directory (`tempfile.gettempdir()`)
   outside the repository tree.
2. Pre-populates every `app.settings` environment variable before importing `app.*` so `.env` on disk
   is never modified and never leaks real tokens, URLs, or settings into the test server.
3. Replaces only the in-memory detector model loader with a rule-layer-only classifier (`RULE_MIN_SCORE=0.0`),
   loads `demo-data/slack-seed.json` and `demo-data/jira-seed.json` plus temporary `ali`, `ayse`, and `admin`
   accounts into the temporary SQLite database, and removes the temporary database files on exit.
"""
from __future__ import annotations

import atexit
from datetime import datetime, timezone
import os
from pathlib import Path
import secrets
import shutil
import signal
import sys
import tempfile


REPO_ROOT = Path(__file__).resolve().parents[2]
SERVER_DIR = REPO_ROOT / "server"
SLACK_SEED_FILE = REPO_ROOT / "demo-data" / "slack-seed.json"
JIRA_SEED_FILE = REPO_ROOT / "demo-data" / "jira-seed.json"

DEFAULT_ALLOWED_CHANNELS = "C0C8ATRM073,C0C83M051QD,C0CB44VUCF2"
DEFAULT_BLOCKED_CHANNELS = "C_IK"
DEFAULT_ALLOWED_JIRA_PROJECTS = "10001,10002"
DEFAULT_BLOCKED_JIRA_PROJECTS = "10003"


def _fail_safety_lock(message: str) -> "None":
    sys.stderr.write(f"E2E safety lock refused startup: {message}\n")
    sys.stderr.flush()
    raise SystemExit(2)


def verify_safety_lock() -> Path:
    """Validates AI_PROVIDER=='fake' and DATABASE_PATH inside tempfile.gettempdir() before touching disk."""
    raw_provider = (os.environ.get("AI_PROVIDER") or "").strip().lower()
    if raw_provider != "fake":
        _fail_safety_lock("AI_PROVIDER must be explicitly set to 'fake'.")

    raw_db = (os.environ.get("DATABASE_PATH") or "").strip()
    if not raw_db:
        _fail_safety_lock("DATABASE_PATH must be set to a file inside the OS temporary directory.")

    temp_root = Path(tempfile.gettempdir()).resolve()
    try:
        db_path = Path(raw_db).resolve()
    except OSError as exc:
        _fail_safety_lock(f"DATABASE_PATH could not be resolved ({type(exc).__name__}).")

    if db_path == temp_root or not db_path.is_relative_to(temp_root):
        _fail_safety_lock("DATABASE_PATH must reside strictly inside tempfile.gettempdir().")

    if db_path.is_relative_to(REPO_ROOT):
        _fail_safety_lock("DATABASE_PATH must never reside inside the repository directory.")

    return db_path


def configure_isolated_env(db_path: Path, host: str, api_port: int, web_origin: str) -> None:
    """Locks every app.settings variable in os.environ so load_dotenv(override=False) cannot read .env values."""
    origins = f"{web_origin},http://127.0.0.1:{web_origin.rsplit(':', 1)[-1]}" if ":" in web_origin else web_origin
    locked_defaults = {
        "DATABASE_PATH": str(db_path),
        "AI_PROVIDER": "fake",
        "GEMINI_API_KEY": "",
        "GEMINI_MODEL": "gemini-3.5-flash-lite",
        "AI_TIMEOUT_SECONDS": "15",
        "SESSION_COOKIE_SECURE": "false",
        "FRONTEND_ORIGINS": os.environ.get("FRONTEND_ORIGINS") or origins,
        "PUBLIC_BASE_URL": os.environ.get("PUBLIC_BASE_URL") or web_origin,
        "INVITE_TTL_HOURS": "72",
        "ALLOWED_CHANNELS": os.environ.get("ALLOWED_CHANNELS") or DEFAULT_ALLOWED_CHANNELS,
        "BLOCKED_CHANNELS": os.environ.get("BLOCKED_CHANNELS") or DEFAULT_BLOCKED_CHANNELS,
        "SLACK_BOT_TOKEN": "",
        "SLACK_CLIENT_ID": "",
        "SLACK_CLIENT_SECRET": "",
        "SLACK_TEAM_ID": "",
        "SLACK_REDIRECT_URI": f"http://{host}:{api_port}/api/slack/callback",
        "JIRA_BASE_URL": "",
        "JIRA_EMAIL": "",
        "JIRA_API_TOKEN": "",
        "ALLOWED_JIRA_PROJECTS": os.environ.get("ALLOWED_JIRA_PROJECTS") or DEFAULT_ALLOWED_JIRA_PROJECTS,
        "BLOCKED_JIRA_PROJECTS": os.environ.get("BLOCKED_JIRA_PROJECTS") or DEFAULT_BLOCKED_JIRA_PROJECTS,
        "ATLASSIAN_CLIENT_ID": "",
        "ATLASSIAN_CLIENT_SECRET": "",
        "ATLASSIAN_REDIRECT_URI": f"http://{host}:{api_port}/api/jira/callback",
        "SYNC_INTERVAL_MINUTES": "0",
        "ACTION_TTL_MINUTES": "30",
        "JIRA_TASK_ISSUE_TYPE": "Task",
        "GITHUB_TOKEN": "",
        "GITHUB_ORG": "",
        "BLOCKED_GITHUB_REPOS": "",
        "GITHUB_CLIENT_ID": "",
        "GITHUB_CLIENT_SECRET": "",
        "GITHUB_REDIRECT_URI": f"http://{host}:{api_port}/api/github/callback",
        "ASSISTANT_JIRA_PROJECT": "",
        "RULE_MIN_SCORE": "0.0",
        "THRESHOLD_SLACK": "",
        "THRESHOLD_JIRA": "",
        "THRESHOLD_REPO": "",
        "CAUTION_MIN": "0.95",
        "SERVE_WEB": os.environ.get("SERVE_WEB") or "false",
    }
    for key, value in locked_defaults.items():
        os.environ[key] = value


def cleanup_temp_database(db_path: Path) -> None:
    """Removes the temporary SQLite files and optional E2E_TEMP_DIR container inside tempfile.gettempdir()."""
    temp_root = Path(tempfile.gettempdir()).resolve()
    for suffix in ("", "-wal", "-shm", "-journal"):
        candidate = Path(f"{db_path}{suffix}")
        try:
            if candidate.is_file() and candidate.resolve().is_relative_to(temp_root):
                candidate.unlink(missing_ok=True)
        except OSError:
            pass

    raw_temp_dir = (os.environ.get("E2E_TEMP_DIR") or "").strip()
    if raw_temp_dir:
        try:
            cleanup_dir = Path(raw_temp_dir).resolve()
            if (
                cleanup_dir != temp_root
                and cleanup_dir.is_relative_to(temp_root)
                and not cleanup_dir.is_relative_to(REPO_ROOT)
                and cleanup_dir.is_dir()
            ):
                shutil.rmtree(cleanup_dir, ignore_errors=True)
        except OSError:
            pass


def bootstrap_application(db_path: Path, login_code: str):
    """Imports server modules after env lock, installs rule-only fake detector, and seeds temporary SQLite DB."""
    if str(SERVER_DIR) not in sys.path:
        sys.path.insert(0, str(SERVER_DIR))

    from app import settings
    from app.accounts import store as account_store
    from app.accounts.rules import hash_password
    from app.database.detector_scan import scan_pending
    from app.database.schema import connect, create_tables
    from app.filters import injection
    from app.jira_connector import seed as jira_seed
    from app.slack_connector import seed as slack_seed

    class _RuleOnlyClassifier:
        """Scores every text 0.0 so injection.detect/check decides strictly by the rule layer without loading torch."""

        def predict(self, text: str) -> list[float]:
            return [0.0]

    injection._reset_for_tests()
    injection._loader = _RuleOnlyClassifier
    injection.configure(0.0, {"slack": None, "jira": None, "repo": None})

    db_path.parent.mkdir(parents=True, exist_ok=True)
    for suffix in ("", "-wal", "-shm", "-journal"):
        stale = Path(f"{db_path}{suffix}")
        if stale.exists():
            stale.unlink()

    seeded_at = datetime(2026, 11, 28, 9, 0, tzinfo=timezone.utc)
    seeded_iso = seeded_at.isoformat()
    slack_data = slack_seed.read_seed(SLACK_SEED_FILE)
    jira_data = jira_seed.read_seed(JIRA_SEED_FILE)
    pw_digest = hash_password(login_code)

    connection = connect(db_path)
    try:
        create_tables(connection)
        slack_seed.load_seed(
            connection,
            slack_data,
            settings.ALLOWED_CHANNELS,
            lambda: seeded_at,
            blocked_channels=settings.BLOCKED_CHANNELS,
        )
        jira_seed.load_seed(
            connection,
            jira_data,
            settings.ALLOWED_JIRA_PROJECTS,
            lambda: seeded_at,
            blocked_projects=settings.BLOCKED_JIRA_PROJECTS,
        )
        scan_pending(connection, "messages")
        scan_pending(connection, "jira_items")

        accounts = [
            ("ali", "Ali Kaya", "user", "U0CA5HH3M1V", "acc-ali"),
            ("ayse", "Ayşe Demir", "user", "U0CAQKKLXTN", "acc-ayse"),
            ("admin", "Demo Admin", "admin", None, None),
        ]
        for username, display_name, role, slack_uid, jira_aid in accounts:
            person_id = account_store.create_account(
                connection,
                username=username,
                name=display_name,
                role=role,
                password_hash=pw_digest,
                created_at=seeded_iso,
            )
            if slack_uid:
                account_store.link_slack_account(
                    connection, person_id, slack_uid, linked_at=seeded_iso
                )
            if jira_aid:
                with connection:
                    connection.execute(
                        "INSERT INTO linked_accounts (person_id, source, source_account_id, link_method, linked_at) "
                        "VALUES (?, 'jira', ?, 'admin', ?)",
                        (person_id, jira_aid, seeded_iso),
                    )
    finally:
        connection.close()

    from app.main import app

    return app


def main() -> int:
    db_path = verify_safety_lock()
    host = (os.environ.get("E2E_API_HOST") or "127.0.0.1").strip()
    api_port = int((os.environ.get("E2E_API_PORT") or "18000").strip())
    web_port = int((os.environ.get("E2E_WEB_PORT") or "15173").strip())
    web_origin = (os.environ.get("E2E_WEB_ORIGIN") or f"http://localhost:{web_port}").strip().rstrip("/")
    login_code = (os.environ.get("E2E_TEST_LOGIN_CODE") or "").strip()
    if len(login_code) < 12:
        login_code = f"e2e-{secrets.token_hex(12)}-EXAMPLE"

    configure_isolated_env(db_path, host, api_port, web_origin)
    atexit.register(cleanup_temp_database, db_path)

    def _handle_termination(_signum: int, _frame: object) -> None:
        cleanup_temp_database(db_path)
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, _handle_termination)
    signal.signal(signal.SIGINT, _handle_termination)

    try:
        app = bootstrap_application(db_path, login_code)
        import uvicorn

        uvicorn.run(app, host=host, port=api_port, log_level="warning")
    finally:
        cleanup_temp_database(db_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
