"""S5-01: the Sprint 5 settings. Read when the module loads, so real settings are tested in a new process that does
not load .env and sets the variables itself."""
import os
import subprocess
import sys

import pytest

from app import settings

NAMES = [
    "PUBLIC_BASE_URL", "INVITE_TTL_HOURS", "SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET", "SLACK_TEAM_ID",
    "SLACK_REDIRECT_URI", "JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN", "ALLOWED_JIRA_PROJECTS",
    "BLOCKED_JIRA_PROJECTS", "ATLASSIAN_CLIENT_ID", "ATLASSIAN_CLIENT_SECRET", "ATLASSIAN_REDIRECT_URI",
    "SYNC_INTERVAL_MINUTES",
]
EXAMPLE_SECRET = "EXAMPLE-secret-value-0000"


def _run(env_values: dict[str, str]):
    env = {k: v for k, v in os.environ.items() if k not in NAMES}
    env |= env_values
    code = (
        "import dotenv; dotenv.load_dotenv = lambda *a, **k: False; "
        "from app import settings; "
        f"print(repr([getattr(settings, n) for n in {NAMES!r}]))"
    )
    return subprocess.run(
        [sys.executable, "-B", "-c", code], cwd=settings.ROOT / "server", env=env, capture_output=True, text=True,
    )


def test_defaults_are_the_documented_ones():
    done = _run({})
    assert done.returncode == 0, done.stderr
    assert eval(done.stdout) == [
        "http://localhost:5173", 72, "", "", "", "http://localhost:8000/api/slack/callback", "", "", "", [], [],
        "", "", "http://localhost:8000/api/jira/callback", 5,
    ]


def test_values_are_read():
    done = _run({
        "PUBLIC_BASE_URL": "https://app.example.com/", "INVITE_TTL_HOURS": "720", "SYNC_INTERVAL_MINUTES": "0",
        "ALLOWED_JIRA_PROJECTS": "10001, 10002", "BLOCKED_JIRA_PROJECTS": "10003",
        "JIRA_BASE_URL": "https://example.atlassian.net/",
    })
    assert done.returncode == 0, done.stderr
    values = dict(zip(NAMES, eval(done.stdout)))
    assert values["PUBLIC_BASE_URL"] == "https://app.example.com"
    assert values["INVITE_TTL_HOURS"] == 720
    assert values["SYNC_INTERVAL_MINUTES"] == 0
    assert values["ALLOWED_JIRA_PROJECTS"] == ["10001", "10002"]
    assert values["BLOCKED_JIRA_PROJECTS"] == ["10003"]
    assert values["JIRA_BASE_URL"] == "https://example.atlassian.net"


@pytest.mark.parametrize("value", ["", "  "])
@pytest.mark.parametrize("name, default", [("INVITE_TTL_HOURS", 72), ("SYNC_INTERVAL_MINUTES", 5)])
def test_an_empty_number_gives_the_default(name, default, value):
    done = _run({name: value})
    assert done.returncode == 0, done.stderr
    assert dict(zip(NAMES, eval(done.stdout)))[name] == default


@pytest.mark.parametrize("name, bad", [
    ("INVITE_TTL_HOURS", "0"), ("INVITE_TTL_HOURS", "721"), ("INVITE_TTL_HOURS", "-1"), ("INVITE_TTL_HOURS", "abc"),
    ("INVITE_TTL_HOURS", "1.5"), ("INVITE_TTL_HOURS", "+5"), ("INVITE_TTL_HOURS", "٥"),
    ("SYNC_INTERVAL_MINUTES", "-1"), ("SYNC_INTERVAL_MINUTES", "1441"), ("SYNC_INTERVAL_MINUTES", "five"),
    ("SYNC_INTERVAL_MINUTES", "5.0"),
])
def test_an_invalid_number_stops_the_server_and_the_error_has_no_value(name, bad):
    done = _run({name: bad, "JIRA_API_TOKEN": EXAMPLE_SECRET})
    assert done.returncode != 0
    last = done.stderr.strip().splitlines()[-1]
    bounds = "1 to 720" if name == "INVITE_TTL_HOURS" else "0 to 1440"
    # The error names the setting and the allowed range, never the wrong value.
    assert last == f"ValueError: {name} must be a whole number from {bounds}."
    assert EXAMPLE_SECRET not in done.stdout + done.stderr


@pytest.mark.parametrize("name, value", [("INVITE_TTL_HOURS", "1"), ("INVITE_TTL_HOURS", " 720 "),
                                         ("SYNC_INTERVAL_MINUTES", "0"), ("SYNC_INTERVAL_MINUTES", "1440")])
def test_the_edges_are_valid(name, value):
    assert _run({name: value}).returncode == 0


def test_parse_int_setting_message_never_holds_the_value():
    with pytest.raises(ValueError) as error:
        settings.parse_int_setting("X", "999999", 1, 10)
    assert str(error.value) == "X must be a whole number from 1 to 10."


def test_invalid_jira_project_ids():
    assert settings.invalid_jira_project_ids(["10001", "DEV", " 10002 ", "", "10x", "DEV", "١٢٣"]) == ["DEV", "10x", "١٢٣"]
    assert settings.invalid_jira_project_ids([]) == []
    assert settings.invalid_jira_project_ids(["10001", "10002"]) == []


def test_env_example_lists_every_setting_without_a_real_value():
    lines = (settings.ROOT / ".env.example").read_text(encoding="utf-8").splitlines()
    assigned = {line.split("=", 1)[0]: line.split("=", 1)[1] for line in lines if "=" in line and not line.startswith("#")}
    for name in NAMES:
        assert name in assigned, name
    for secret in ("SLACK_CLIENT_SECRET", "JIRA_API_TOKEN", "ATLASSIAN_CLIENT_SECRET", "JIRA_EMAIL", "JIRA_BASE_URL"):
        assert assigned[secret] == ""
    assert assigned["INVITE_TTL_HOURS"] == "72" and assigned["SYNC_INTERVAL_MINUTES"] == "5"


def test_the_tests_use_test_values_not_the_developers_env():
    assert settings.JIRA_BASE_URL == "" and settings.JIRA_API_TOKEN == ""
    assert settings.ALLOWED_JIRA_PROJECTS == ["10001", "10002"] and settings.BLOCKED_JIRA_PROJECTS == ["10003"]
