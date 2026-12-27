"""S7-06: the server serves the built screen (SERVE_WEB) and the desktop runner stops cleanly."""
import os
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import desktop_run, serve_web, settings
from app.main import app

SERVER_DIR = Path(__file__).resolve().parents[1]
INDEX = "<!doctype html><title>Agent Stack</title>"
FAKE_TOKEN = "EXAMPLE-invite-token-000000000000"


@pytest.fixture
def dist(tmp_path, monkeypatch):
    folder = tmp_path / "web" / "dist"
    (folder / "assets").mkdir(parents=True)
    (folder / "index.html").write_text(INDEX, encoding="utf-8")
    (folder / "assets" / "index-abc123.js").write_text("console.log(1)", encoding="utf-8")
    (folder / "assets" / "index-abc123.js.map").write_text("SOURCE-MAP", encoding="utf-8")
    (folder / "theme-init.js").write_text("// theme", encoding="utf-8")
    (folder / ".env").write_text("SECRET-EXAMPLE", encoding="utf-8")
    (folder.parent / "outside.js").write_text("OUTSIDE", encoding="utf-8")
    (tmp_path / ".env").write_text("SECRET-EXAMPLE", encoding="utf-8")
    monkeypatch.setattr(serve_web, "DIST", folder)
    monkeypatch.setattr(serve_web, "_index", {})
    return folder


@pytest.fixture
def client(dist, monkeypatch):
    monkeypatch.setattr(settings, "SERVE_WEB", True)
    return TestClient(app)


def test_off_by_default_nothing_is_served(dist):
    plain = TestClient(app)
    for path in ("/", "/invite/x", "/assets/index-abc123.js"):
        response = plain.get(path)
        assert response.status_code == 404
        assert response.json() == {"detail": "Not Found"}
        assert "content-security-policy" not in response.headers


@pytest.mark.parametrize("path", ["/", "/index.html", "/security", "/invite/abc", "/a/b/c", "/nothing.png"])
def test_screen_paths_answer_with_index(client, path):
    response = client.get(path)
    assert (response.status_code, response.text) == (200, INDEX)
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["cache-control"] == "no-cache"


def test_files_and_headers(client):
    script = client.get("/assets/index-abc123.js")
    assert script.text == "console.log(1)"
    assert script.headers["content-type"].startswith("text/javascript")
    assert "immutable" in script.headers["cache-control"]
    assert client.get("/theme-init.js").headers["cache-control"] == "no-cache"
    for response in (script, client.get("/"), client.head("/")):
        assert response.status_code == 200
        assert response.headers["x-content-type-options"] == "nosniff"
        assert response.headers["x-frame-options"] == "DENY"
        assert response.headers["referrer-policy"] == "same-origin"
        policy = response.headers["content-security-policy"]
        for rule in ("default-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'"):
            assert rule in policy
        assert "unsafe" not in policy


@pytest.mark.parametrize("path", [
    "/..%2foutside.js", "/%2e%2e/outside.js", "/assets/%2e%2e/%2e%2e/outside.js", "/..%5coutside.js",
    "/%2e%2e/%2e%2e/.env", "/.env", "/assets/index-abc123.js.map", "//etc/passwd",
])
def test_nothing_outside_dist_and_no_maps(client, path):
    response = client.get(path)
    for forbidden in ("OUTSIDE", "SECRET-EXAMPLE", "SOURCE-MAP", "root:"):
        assert forbidden not in response.text


def test_api_and_server_paths_stay_as_they_are(client):
    for path in ("/api", "/api/nothing", "/api/assistant/nothing", "/health/x"):
        response = client.get(path)
        assert response.status_code == 404
        assert response.json() == {"detail": "Not Found"}
    assert client.get("/health").json() == {"status": "up"}
    assert client.get("/openapi.json").json()["info"]["title"] == "Agent Stack"
    assert client.get("/api/auth/me").status_code == 401
    assert client.get("/api/ask").status_code == 405
    assert client.post("/nothing").status_code == 404


def test_missing_build_stops_the_start_with_a_clear_sentence(tmp_path, monkeypatch):
    monkeypatch.setattr(serve_web, "DIST", tmp_path / "none")
    monkeypatch.setattr(settings, "SERVE_WEB", True)
    with pytest.raises(RuntimeError, match="web/dist/index.html is missing"):
        serve_web.install(FastAPI())
    monkeypatch.setattr(settings, "SERVE_WEB", False)
    serve_web.install(FastAPI())  # off: a missing build does not matter


@pytest.mark.parametrize("value", ["yes", "1", ""])
def test_serve_web_accepts_only_true_or_false(value):
    with pytest.raises(ValueError, match="SERVE_WEB must be true or false"):
        settings.parse_bool_setting("SERVE_WEB", value)


class _Flag:
    should_exit = False


@pytest.mark.parametrize("sent", [b"stop\n", b"", b"hello\n"])
def test_stop_line_or_end_of_input_stops(sent):
    read, write = os.pipe()
    os.write(write, sent)
    os.close(write)
    server = _Flag()
    with os.fdopen(read, "rb", buffering=0) as control:
        desktop_run.watch_control(control, server, force_after=3600)
    assert server.should_exit is True


def test_other_lines_do_not_stop():
    read, write = os.pipe()
    server = _Flag()
    control = os.fdopen(read, "rb", buffering=0)
    watcher = threading.Thread(
        target=desktop_run.watch_control, args=(control, server), kwargs={"force_after": 3600}, daemon=True)
    watcher.start()
    os.write(write, b"status\n")
    time.sleep(0.2)
    assert server.should_exit is False
    os.close(write)
    watcher.join(5)
    assert server.should_exit is True
    control.close()


# A real child process: the server of this repository with a temporary database and no detector model.
RUNNER = """
import sys
from app.filters import injection
class Quiet:
    def predict(self, text):
        return [0.0]
injection._loader = Quiet
from app import desktop_run, serve_web
from pathlib import Path
serve_web.DIST = Path(sys.argv[2])
from app.main import app
desktop_run.run(int(sys.argv[1]), app=app)
"""


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def _start(dist, tmp_path):
    port = _free_port()
    environment = dict(
        os.environ, SERVE_WEB="true", AI_PROVIDER="fake", SYNC_INTERVAL_MINUTES="0",
        DATABASE_PATH=str(tmp_path / "runner.db"), SLACK_BOT_TOKEN="", JIRA_BASE_URL="", GITHUB_TOKEN="",
    )
    child = subprocess.Popen(
        [sys.executable, "-c", RUNNER, str(port), str(dist)], cwd=SERVER_DIR, env=environment,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    )
    lines = []
    ready = threading.Event()

    def read():
        for line in child.stdout:
            lines.append(line.decode("utf-8", "replace"))
            if lines[-1].strip() == desktop_run.READY_LINE:
                ready.set()

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    if not ready.wait(60):
        child.kill()
        pytest.fail("the server did not start: " + "".join(lines)[-2000:])
    return child, port, lines, reader


@pytest.mark.parametrize("how", ["stop line", "closed input"])
def test_runner_serves_and_stops_cleanly_without_logging_tokens(dist, tmp_path, how):
    child, port, lines, reader = _start(dist, tmp_path)
    try:
        with httpx.Client(base_url=f"http://127.0.0.1:{port}", trust_env=False) as web:
            assert web.get("/health").json() == {"status": "up"}
            assert web.get(f"/invite/{FAKE_TOKEN}").text == INDEX
            web.get(f"/api/invites/{FAKE_TOKEN}")
            web.get("/api/github/callback?code=EXAMPLEcode&state=EXAMPLEstate")
            web.get("/api/channels?q=EXAMPLEsearchword")
        if how == "stop line":
            child.stdin.write(b"stop\n")
            child.stdin.flush()
        else:
            child.stdin.close()
        assert child.wait(20) == 0
        reader.join(5)
    finally:
        if child.poll() is None:
            child.kill()
    output = "".join(lines)
    assert "/invite/[hidden]" in output and "/api/invites/[hidden]" in output
    assert "Application shutdown complete" in output  # graceful, not forced
    for secret in (FAKE_TOKEN, "EXAMPLEcode", "EXAMPLEstate", "EXAMPLEsearchword"):
        assert secret not in output
    with socket.socket() as probe:
        probe.settimeout(1)
        assert probe.connect_ex(("127.0.0.1", port)) != 0
