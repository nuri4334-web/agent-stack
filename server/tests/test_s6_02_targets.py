"""S6-02 own tests: the `repo:` target parser and the pure repository access rule."""
import pytest

from app.data_selection.github import (
    RepoTarget, decide_repo_access, repo_names_in_question, repo_targets_in_question,
)

ROWS = [("5001", "payments", "allowed"), ("5002", "infra", "excluded"), ("5003", "hr-tools", "blocked")]


@pytest.mark.parametrize("question, expected", [
    ("repo:payments what changed?", ["payments"]),
    ("REPO:Payments", ["payments"]),
    ("(repo:payments)", ["payments"]),
    ('"repo:payments"', ["payments"]),
    ("repo:payments, and repo:infra", ["payments", "infra"]),
    ("repo:payments. ok", ["payments"]),
    ("repo:payments repo:PAYMENTS", ["payments"]),
    ("myrepo:payments", []),
    ("2repo:payments", []),
    ("repo: payments", []),
    ("repo:...", []),
    ("no target here", []),
])
def test_names(question, expected):
    assert repo_names_in_question(question) == expected


@pytest.mark.parametrize("question, folder", [
    ("repo:payments /src/refunds", "src/refunds/"),
    ("repo:payments /src/refunds/ more", "src/refunds/"),
    ("repo:payments\t/src", "src/"),
    ("repo:payments /", None),
    ("repo:payments", None),
    ("repo:payments\n/src", None),
    ("repo:payments src", None),
    ("repo:payments /a/../b", "a/../b/"),
])
def test_folder(question, folder):
    assert repo_targets_in_question(question) == [RepoTarget("payments", folder)]


def test_first_folder_wins():
    targets = repo_targets_in_question("repo:payments /a repo:payments /b")
    assert targets == [RepoTarget("payments", "a/")]


def test_no_names_passes():
    assert decide_repo_access([], ROWS, set(), None).reason_code is None


def test_no_account_first():
    assert decide_repo_access(["nope"], ROWS, set(), None).reason_code == "NO_GITHUB_ACCOUNT"


@pytest.mark.parametrize("name", ["nope", "infra", "hr-tools"])
def test_not_allowed(name):
    assert decide_repo_access([name], ROWS, {"5001", "5002", "5003"}, "7001").reason_code == "REPO_NOT_ALLOWED"


def test_empty_table_refuses():
    assert decide_repo_access(["payments"], [], {"5001"}, "7001").reason_code == "REPO_NOT_ALLOWED"


def test_duplicate_names_refuse():
    rows = ROWS + [("5009", "payments", "allowed")]
    assert decide_repo_access(["payments"], rows, {"5001", "5009"}, "7001").reason_code == "REPO_NOT_ALLOWED"


def test_not_collaborator():
    assert decide_repo_access(["payments"], ROWS, set(), "7001").reason_code == "NOT_REPO_COLLABORATOR"


def test_passes_with_ids():
    decision = decide_repo_access(["payments"], ROWS, {"5001"}, "7001")
    assert decision.reason_code is None and decision.channel_ids == ("5001",)


def test_first_refused_name_refuses_all():
    assert decide_repo_access(["payments", "infra"], ROWS, {"5001", "5002"}, "7001").reason_code == "REPO_NOT_ALLOWED"
