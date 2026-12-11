"""S6-01: the GitHub and assistant settings (implementer's own tests; a new process per case, .env not loaded)."""
import os
import subprocess
import sys

import pytest

from app import settings

NAMES = [
    "GITHUB_TOKEN", "GITHUB_ORG", "BLOCKED_GITHUB_REPOS", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET",
    "GITHUB_REDIRECT_URI", "REPO_FILE_MAX_BYTES", "REPO_QUESTION_MAX_FILES", "REPO_QUESTION_MAX_LINES",
    "REPO_MAP_DAILY_UPDATES", "ASSISTANT_DAILY_SUGGESTIONS", "ASSISTANT_SUGGESTION_TTL_HOURS", "ASSISTANT_GRAY_MIN",
    "ASSISTANT_JIRA_PROJECT",
]


def _run(env_values: dict[str, str]):
    env = {k: v for k, v in os.environ.items() if k not in NAMES} | env_values
    code = (
        "import dotenv; dotenv.load_dotenv = lambda *a, **k: False; "
        "from app import settings; "
        f"print(repr([getattr(settings, n) for n in {NAMES!r}] + [settings.github_configured()]))"
    )
    return subprocess.run([sys.executable, "-B", "-c", code], cwd=settings.ROOT / "server", env=env,
                          capture_output=True, text=True)


def test_defaults():
    done = _run({})
    assert done.returncode == 0, done.stderr
    assert eval(done.stdout) == [
        "", "", [], "", "", "http://localhost:8000/api/github/callback", 200000, 5, 400, 50, 5, 24, 0.95, "", False,
    ]


def test_values_are_read():
    done = _run({
        "GITHUB_TOKEN": " ghx-EXAMPLE ", "BLOCKED_GITHUB_REPOS": "5003, ,5004", "ASSISTANT_GRAY_MIN": " 0.9 ",
        "ASSISTANT_JIRA_PROJECT": "10001", "REPO_MAP_DAILY_UPDATES": "0", "GITHUB_REDIRECT_URI": "  ",
    })
    assert done.returncode == 0, done.stderr
    values = dict(zip(NAMES + ["configured"], eval(done.stdout)))
    assert values["GITHUB_TOKEN"] == "ghx-EXAMPLE" and values["configured"] is True
    assert values["BLOCKED_GITHUB_REPOS"] == ["5003", "5004"] and values["ASSISTANT_GRAY_MIN"] == 0.9
    assert values["REPO_MAP_DAILY_UPDATES"] == 0 and values["GITHUB_REDIRECT_URI"].endswith("/api/github/callback")
    assert values["ASSISTANT_JIRA_PROJECT"] == "10001"


@pytest.mark.parametrize("name,value,message", [
    ("BLOCKED_GITHUB_REPOS", "5003,acme-hr", "BLOCKED_GITHUB_REPOS must contain GitHub repository ids (digits only)."),
    ("BLOCKED_GITHUB_REPOS", "5003,٥", "BLOCKED_GITHUB_REPOS must contain GitHub repository ids (digits only)."),
    ("REPO_FILE_MAX_BYTES", "0", "REPO_FILE_MAX_BYTES must be a whole number from 1 to 10000000."),
    ("REPO_QUESTION_MAX_FILES", "51", "REPO_QUESTION_MAX_FILES must be a whole number from 1 to 50."),
    ("REPO_QUESTION_MAX_LINES", "x", "REPO_QUESTION_MAX_LINES must be a whole number from 1 to 5000."),
    ("REPO_MAP_DAILY_UPDATES", "-1", "REPO_MAP_DAILY_UPDATES must be a whole number from 0 to 10000."),
    ("ASSISTANT_DAILY_SUGGESTIONS", "1001", "ASSISTANT_DAILY_SUGGESTIONS must be a whole number from 0 to 1000."),
    ("ASSISTANT_SUGGESTION_TTL_HOURS", "0", "ASSISTANT_SUGGESTION_TTL_HOURS must be a whole number from 1 to 720."),
    ("ASSISTANT_GRAY_MIN", "nan", "ASSISTANT_GRAY_MIN must be a number from 0 to 1."),
    ("ASSISTANT_GRAY_MIN", "inf", "ASSISTANT_GRAY_MIN must be a number from 0 to 1."),
    ("ASSISTANT_GRAY_MIN", "-0.1", "ASSISTANT_GRAY_MIN must be a number from 0 to 1."),
    ("ASSISTANT_GRAY_MIN", "1.5", "ASSISTANT_GRAY_MIN must be a number from 0 to 1."),
    ("ASSISTANT_GRAY_MIN", "abc", "ASSISTANT_GRAY_MIN must be a number from 0 to 1."),
    ("ASSISTANT_GRAY_MIN", "1e-1", "ASSISTANT_GRAY_MIN must be a number from 0 to 1."),
    ("ASSISTANT_JIRA_PROJECT", "DEV", "ASSISTANT_JIRA_PROJECT must be a Jira project id (digits only)."),
])
def test_invalid_values_stop_the_server_and_the_message_has_no_value(name, value, message):
    done = _run({name: value})
    assert done.returncode != 0
    last_line = done.stderr.strip().splitlines()[-1]
    assert last_line == f"ValueError: {message}"
    assert value not in last_line or value in message


@pytest.mark.parametrize("value", ["0", "1", "0.5", "1.0", ".5", " 0 "])
def test_gray_min_accepts_plain_decimals(value):
    done = _run({"ASSISTANT_GRAY_MIN": value})
    assert done.returncode == 0, done.stderr


def test_github_configured_reads_the_module_value(monkeypatch):
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "")
    assert settings.github_configured() is False
    monkeypatch.setattr(settings, "GITHUB_TOKEN", "x-EXAMPLE")
    assert settings.github_configured() is True
