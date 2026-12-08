"""Settings: values are read from the .env file. No secret lives in the code."""
import os
import re
from collections.abc import Iterable
from pathlib import Path

from dotenv import load_dotenv

# Load the .env file at the repo root (server/app/settings.py -> two folders up)
ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / ".env")


def _parse_list(value: str) -> list[str]:
    return [p.strip() for p in value.split(",") if p.strip()]


def _text_or_default(value: str | None, default: str) -> str:
    """The stripped value; a missing, empty or spaces-only value gives the default."""
    return (value or "").strip() or default


def parse_bool_setting(name: str, value: str) -> bool:
    """'true' or 'false' (spaces and case ignored). Anything else, also empty, stops the program: ValueError."""
    normalized = value.strip().lower()
    if normalized == "true":
        return True
    if normalized == "false":
        return False
    raise ValueError(f"{name} must be true or false.")


def parse_int_setting(name: str, value: str, minimum: int, maximum: int) -> int:
    """A whole number from minimum to maximum, digits only (spaces around are ignored).

    Anything else stops the program: ValueError. The error never contains the value.
    """
    text = value.strip()
    if not (text.isascii() and text.isdigit()) or not minimum <= int(text) <= maximum:
        raise ValueError(f"{name} must be a whole number from {minimum} to {maximum}.")
    return int(text)


def _int_or_default(name: str, value: str | None, default: int, minimum: int, maximum: int) -> int:
    """A missing, empty or spaces-only value gives the default; any other invalid value stops the program."""
    if not (value or "").strip():
        return default
    return parse_int_setting(name, value, minimum, maximum)


def invalid_jira_project_ids(values: Iterable[str]) -> list[str]:
    """The non-empty values that are not Jira project ids (ASCII digits only), in order, without repeats.

    Project ids are digits (e.g. 10001); keys (DEV) and names never allow a project.
    """
    result: list[str] = []
    for v in values:
        value = v.strip()
        if value and not re.fullmatch(r"[0-9]+", value, re.ASCII) and value not in result:
            result.append(value)
    return result


# Slack bot token (xoxb-...). Only the sync command uses it; it is never written to any output.
SLACK_BOT_TOKEN = os.getenv("SLACK_BOT_TOKEN", "")

# Slack channel IDs (C...) the assistant reads. A channel that is not on the list is not read (default: none).
ALLOWED_CHANNELS = _parse_list(os.getenv("ALLOWED_CHANNELS", ""))

# Slack channel IDs that are never read (e.g. HR, finance). Always wins over ALLOWED_CHANNELS.
BLOCKED_CHANNELS = _parse_list(os.getenv("BLOCKED_CHANNELS", ""))

# Address(es) where the frontend runs; the browser may send requests to the server only from here.
FRONTEND_ORIGINS = _parse_list(os.getenv("FRONTEND_ORIGINS", "http://localhost:5173"))

# Secure attribute of the session cookie. false ONLY for local development over http://localhost.
SESSION_COOKIE_SECURE = parse_bool_setting("SESSION_COOKIE_SECURE", os.getenv("SESSION_COOKIE_SECURE", "true"))

# AI provider: 'gemini' or 'fake' (default: 'fake')
AI_PROVIDER = os.getenv("AI_PROVIDER", "fake").strip().lower()

# Secret Gemini API key (never written to logs, error messages or the screen)
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()

# Gemini model name (empty -> default is used) and timeout (seconds)
DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
GEMINI_MODEL = _text_or_default(os.getenv("GEMINI_MODEL"), DEFAULT_GEMINI_MODEL)
AI_TIMEOUT_SECONDS = float(os.getenv("AI_TIMEOUT_SECONDS", "30"))
# SQLite database file. A relative path is resolved from the repo root (empty -> default is used).
DATABASE_PATH = ROOT / (os.getenv("DATABASE_PATH") or "server/agentstack.db")

# --- Sprint 5 (S5-01) ---
# Address of the screen: invite links and the return after "connect" point here (no trailing "/").
PUBLIC_BASE_URL = _text_or_default(os.getenv("PUBLIC_BASE_URL"), "http://localhost:5173").rstrip("/")

# Invite link lifetime in hours (1-720). An invalid value stops the server at start.
INVITE_TTL_HOURS = _int_or_default("INVITE_TTL_HOURS", os.getenv("INVITE_TTL_HOURS"), 72, 1, 720)

# "Connect Slack" (Sign in with Slack). Secrets: never logged or shown.
SLACK_CLIENT_ID = os.getenv("SLACK_CLIENT_ID", "").strip()
SLACK_CLIENT_SECRET = os.getenv("SLACK_CLIENT_SECRET", "").strip()
SLACK_TEAM_ID = os.getenv("SLACK_TEAM_ID", "").strip()
SLACK_REDIRECT_URI = _text_or_default(os.getenv("SLACK_REDIRECT_URI"), "http://localhost:8000/api/slack/callback")

# Jira sync account (Basic auth). Empty JIRA_BASE_URL: Jira sync is off. The token is never logged or shown.
JIRA_BASE_URL = os.getenv("JIRA_BASE_URL", "").strip().rstrip("/")
JIRA_EMAIL = os.getenv("JIRA_EMAIL", "").strip()
JIRA_API_TOKEN = os.getenv("JIRA_API_TOKEN", "").strip()

# Jira project ids (digits). BLOCKED always wins over ALLOWED. Check them with invalid_jira_project_ids.
ALLOWED_JIRA_PROJECTS = _parse_list(os.getenv("ALLOWED_JIRA_PROJECTS", ""))
BLOCKED_JIRA_PROJECTS = _parse_list(os.getenv("BLOCKED_JIRA_PROJECTS", ""))

# "Connect Jira" (Atlassian OAuth 2.0, 3LO). Secrets: never logged or shown.
ATLASSIAN_CLIENT_ID = os.getenv("ATLASSIAN_CLIENT_ID", "").strip()
ATLASSIAN_CLIENT_SECRET = os.getenv("ATLASSIAN_CLIENT_SECRET", "").strip()
ATLASSIAN_REDIRECT_URI = _text_or_default(os.getenv("ATLASSIAN_REDIRECT_URI"), "http://localhost:8000/api/jira/callback")

# Automatic sync period in minutes for Slack and Jira (0-1440; 0 = off). An invalid value stops the server at start.
SYNC_INTERVAL_MINUTES = _int_or_default("SYNC_INTERVAL_MINUTES", os.getenv("SYNC_INTERVAL_MINUTES"), 5, 0, 1440)

# --- Sprint 6 ---
# S6-15: lifetime in minutes of an action created by a user command (1-1440). An invalid value stops the server at start.
ACTION_TTL_MINUTES = _int_or_default("ACTION_TTL_MINUTES", os.getenv("ACTION_TTL_MINUTES"), 30, 1, 1440)

# S6-16: the Jira issue type name of a new task; looked up by name in the project's issue types at approval time.
JIRA_TASK_ISSUE_TYPE = _text_or_default(os.getenv("JIRA_TASK_ISSUE_TYPE"), "Task")
