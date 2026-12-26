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


def invalid_github_repo_ids(values: Iterable[str]) -> list[str]:
    """The non-empty values that are not GitHub repository ids (ASCII digits only), in order, without repeats.

    Repository ids are digits; names and full names never allow or block a repository.
    """
    result: list[str] = []
    for v in values:
        value = v.strip()
        if value and not re.fullmatch(r"[0-9]+", value, re.ASCII) and value not in result:
            result.append(value)
    return result


def parse_float_setting(
    name: str, value: str | None, default: float | None, minimum: float, maximum: float,
) -> float | None:
    """A plain decimal number from minimum to maximum. Empty gives the default; anything else invalid stops the program.

    Only digits with an optional dot are accepted (no sign, no exponent, no nan or inf). The error never has the value.
    """
    text = (value or "").strip()
    if not text:
        return default
    if not re.fullmatch(r"[0-9]+(\.[0-9]+)?|\.[0-9]+", text, re.ASCII) or not minimum <= float(text) <= maximum:
        raise ValueError(f"{name} must be a number from {minimum:g} to {maximum:g}.")
    return float(text)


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

# --- Sprint 6 (S6-01): GitHub ---
# Fine-grained token of the machine account. Empty: GitHub is off (nothing is read, no code suggestion). Never logged or shown.
GITHUB_TOKEN = os.getenv("GITHUB_TOKEN", "").strip()
# The organization whose repositories the admin may add.
GITHUB_ORG = os.getenv("GITHUB_ORG", "").strip()

# GitHub repository ids (digits) that are never read. Always wins. A value that is not digits stops the server at start.
BLOCKED_GITHUB_REPOS = _parse_list(os.getenv("BLOCKED_GITHUB_REPOS", ""))
if invalid_github_repo_ids(BLOCKED_GITHUB_REPOS):
    raise ValueError("BLOCKED_GITHUB_REPOS must contain GitHub repository ids (digits only).")

# "Connect GitHub" (OAuth App, no scope). Secrets: never logged or shown.
GITHUB_CLIENT_ID = os.getenv("GITHUB_CLIENT_ID", "").strip()
GITHUB_CLIENT_SECRET = os.getenv("GITHUB_CLIENT_SECRET", "").strip()
GITHUB_REDIRECT_URI = _text_or_default(os.getenv("GITHUB_REDIRECT_URI"), "http://localhost:8000/api/github/callback")

# Repository question and map limits, assistant limits. An invalid value stops the server at start.
REPO_FILE_MAX_BYTES = _int_or_default("REPO_FILE_MAX_BYTES", os.getenv("REPO_FILE_MAX_BYTES"), 200000, 1, 10000000)
REPO_QUESTION_MAX_FILES = _int_or_default("REPO_QUESTION_MAX_FILES", os.getenv("REPO_QUESTION_MAX_FILES"), 5, 1, 50)
REPO_QUESTION_MAX_LINES = _int_or_default("REPO_QUESTION_MAX_LINES", os.getenv("REPO_QUESTION_MAX_LINES"), 400, 1, 5000)
REPO_MAP_DAILY_UPDATES = _int_or_default("REPO_MAP_DAILY_UPDATES", os.getenv("REPO_MAP_DAILY_UPDATES"), 50, 0, 10000)
ASSISTANT_DAILY_SUGGESTIONS = _int_or_default(
    "ASSISTANT_DAILY_SUGGESTIONS", os.getenv("ASSISTANT_DAILY_SUGGESTIONS"), 5, 0, 1000)
ASSISTANT_SUGGESTION_TTL_HOURS = _int_or_default(
    "ASSISTANT_SUGGESTION_TTL_HOURS", os.getenv("ASSISTANT_SUGGESTION_TTL_HOURS"), 24, 1, 720)
ASSISTANT_GRAY_MIN = parse_float_setting("ASSISTANT_GRAY_MIN", os.getenv("ASSISTANT_GRAY_MIN"), 0.95, 0.0, 1.0)

# Jira project id (digits) for the assistant's new-task suggestions. Empty: no Jira task suggestions.
ASSISTANT_JIRA_PROJECT = os.getenv("ASSISTANT_JIRA_PROJECT", "").strip()
if ASSISTANT_JIRA_PROJECT and not re.fullmatch(r"[0-9]+", ASSISTANT_JIRA_PROJECT, re.ASCII):
    raise ValueError("ASSISTANT_JIRA_PROJECT must be a Jira project id (digits only).")


def github_configured() -> bool:
    """True only when a GitHub token is set (read at call time, so tests can change the module value)."""
    return bool(GITHUB_TOKEN)


# S7-04: masked texts and removed messages older than this many days are deleted (database/retention.py).
TEXT_RETENTION_DAYS = _int_or_default("TEXT_RETENTION_DAYS", os.getenv("TEXT_RETENTION_DAYS"), 7, 1, 365)

# --- Sprint 6 (S6-18): detector hardening ---
# A rule hit counts only with a model score of at least RULE_MIN_SCORE (0-1). Each source may have its own model
# threshold (0-1; empty: the detector's THRESHOLD). An invalid value stops the server at start. The detector gets the
# values here (filter files never read the settings); they are part of its DETECTOR_VERSION.
RULE_MIN_SCORE = parse_float_setting("RULE_MIN_SCORE", os.getenv("RULE_MIN_SCORE"), 0.16, 0.0, 1.0)
THRESHOLD_SLACK = parse_float_setting("THRESHOLD_SLACK", os.getenv("THRESHOLD_SLACK"), None, 0.0, 1.0)
THRESHOLD_JIRA = parse_float_setting("THRESHOLD_JIRA", os.getenv("THRESHOLD_JIRA"), None, 0.0, 1.0)
THRESHOLD_REPO = parse_float_setting("THRESHOLD_REPO", os.getenv("THRESHOLD_REPO"), None, 0.0, 1.0)

# S6-26: a message the detector did not remove, with a model score of at least CAUTION_MIN (0-1) and below its
# source's threshold, goes to the AI with gateway.CAUTION_NOTE in its box. Read by the gateway at every question.
CAUTION_MIN = parse_float_setting("CAUTION_MIN", os.getenv("CAUTION_MIN"), 0.95, 0.0, 1.0)

from .filters import injection as _injection  # noqa: E402

_injection.configure(RULE_MIN_SCORE, {"slack": THRESHOLD_SLACK, "jira": THRESHOLD_JIRA, "repo": THRESHOLD_REPO})
