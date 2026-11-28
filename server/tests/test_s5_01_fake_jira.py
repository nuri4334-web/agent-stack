"""S5-01: the fake Jira (HTTP level): paging, ADF, permissions, errors; it never reaches a real network."""
import base64

import httpx
import pytest

from tests import fake_jira
from tests.fake_jira import FakeJira

BASIC = "Basic " + base64.b64encode(f"{fake_jira.EMAIL}:{fake_jira.API_TOKEN}".encode()).decode()


def _client(fake):
    return httpx.Client(transport=fake.transport(), base_url=fake_jira.BASE_URL, headers={"Authorization": BASIC})


def test_project_list_pages_with_start_at():
    fake = FakeJira(page_size=3)
    client = _client(fake)
    first = client.get("/rest/api/3/project/search").json()
    assert [p["key"] for p in first["values"]] == ["DEV", "OPS", "HR"] and first["isLast"] is False
    second = client.get("/rest/api/3/project/search", params={"startAt": 3}).json()
    assert [p["key"] for p in second["values"]] == ["OLD"] and second["isLast"] is True


def test_users():
    users = _client(FakeJira()).get("/rest/api/3/users/search").json()
    assert [u["accountId"] for u in users] == ["acc-ali", "acc-ayse", "acc-mert"]


def test_permissions_check_answers_the_browse_projects_of_the_account():
    client = _client(FakeJira())
    body = {"accountId": "acc-ali", "projectPermissions": [{"permissions": ["BROWSE_PROJECTS"], "projects": [10001, 10002, 10003]}]}
    result = client.post("/rest/api/3/permissions/check", json=body).json()
    assert result["projectPermissions"] == [{"permission": "BROWSE_PROJECTS", "projects": [10001], "issues": []}]
    body["accountId"] = "acc-ayse"
    assert client.post("/rest/api/3/permissions/check", json=body).json()["projectPermissions"][0]["projects"] == [10001, 10002, 10003]
    body["accountId"] = "acc-nobody"
    assert client.post("/rest/api/3/permissions/check", json=body).json()["projectPermissions"][0]["projects"] == []


def test_search_jql_pages_with_next_page_token_and_filters_by_project():
    fake = FakeJira(page_size=2)
    client = _client(fake)
    keys, token = [], None
    while True:
        body = {"jql": "project in (10001, 10002)"} | ({"nextPageToken": token} if token else {})
        answer = client.post("/rest/api/3/search/jql", json=body).json()
        keys += [i["key"] for i in answer["issues"]]
        token = answer.get("nextPageToken")
        if not token:
            assert answer["isLast"] is True
            break
    assert keys == ["DEV-1", "DEV-2", "DEV-3", "OPS-1", "OPS-2", "OPS-3"]


def test_issue_and_comment_bodies_are_adf():
    client = _client(FakeJira())
    issue = client.post("/rest/api/3/search/jql", json={"jql": "project = 10001"}).json()["issues"][0]
    assert issue["fields"]["project"] == {"id": "10001", "key": "DEV"}
    assert issue["fields"]["description"]["type"] == "doc"
    assert issue["fields"]["description"]["content"][0]["content"][0]["type"] == "text"
    comments = client.get("/rest/api/3/issue/DEV-1/comment").json()
    assert comments["total"] == 1 and comments["comments"][0]["body"]["type"] == "doc"
    assert fake_jira.HIDDEN_INSTRUCTION in str(comments["comments"][0]["body"])


def test_a_missing_or_wrong_login_is_401():
    fake = FakeJira()
    plain = httpx.Client(transport=fake.transport(), base_url=fake_jira.BASE_URL)
    assert plain.get("/rest/api/3/users/search").status_code == 401
    wrong = httpx.Client(transport=fake.transport(), base_url=fake_jira.BASE_URL, headers={"Authorization": "Basic eDp5"})
    assert wrong.get("/rest/api/3/users/search").status_code == 401


def test_error_injection_and_call_log():
    fake = FakeJira()
    fake.errors["/rest/api/3/search"] = 503
    client = _client(fake)
    assert client.post("/rest/api/3/search/jql", json={}).status_code == 503
    assert client.get("/rest/api/3/users/search").status_code == 200
    assert [(m, p) for m, p, _ in fake.calls] == [("POST", "/rest/api/3/search/jql"), ("GET", "/rest/api/3/users/search")]


def test_another_host_is_a_test_error():
    client = httpx.Client(transport=FakeJira().transport(), headers={"Authorization": BASIC})
    with pytest.raises(AssertionError):
        client.get("https://real.atlassian.net/rest/api/3/users/search")
