from fastapi.testclient import TestClient

from app import gateway
from app.main import app
from tests.auth_clients import TEST_PERSON

client = TestClient(app)


def test_health():
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json() == {"status": "up"}


def test_ask_returns_contract_compliant_answer(client_as):
    r = client_as("ali").post("/api/ask", json={"question": "#dev'i özetle"})
    assert r.status_code == 200
    body = r.json()
    # removed_messages: new field (UI branch, 29 Nov, needs Nuri's approval; see tests/test_removed_messages.py)
    assert set(body) == {"request_id", "status", "answer", "sources", "removed_messages", "security"}
    assert body["status"] == "ok"
    assert len(body["sources"]) == 25
    assert set(body["sources"][0]) == {"id", "source", "channel", "author", "time", "text"}
    assert body["security"] == {"blocked": 0, "masked": 7, "suspicious": 2, "alarm": False}


def test_invalid_request_returns_clear_error(client_as):
    r = client_as("ali").post("/api/ask", json={"question": ""})
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "INVALID_REQUEST"


def test_gateway_seven_steps_in_order():
    assert [name for name, _ in gateway.STEPS] == [
        "identity", "authorization", "data_selection", "sanitization",
        "ask_ai", "response_check", "presentation",
    ]


def test_stopped_request_does_not_reach_ai(monkeypatch, fixture_accounts):
    called = []

    def deny(c):
        c.status = "no_access"
        c.stopped = True

    monkeypatch.setattr(gateway, "STEPS", [
        ("authorization", deny),
        ("ask_ai", lambda c: called.append(1)),
    ])
    answer = gateway.handle_question("yonetim ne konuştu?", TEST_PERSON)
    assert answer.status == "no_access"
    assert called == []
