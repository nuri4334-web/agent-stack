"""S5-16 unit tests: checked model folder and the download command. Synthetic files only; no network."""
import hashlib
import sys
import types

import httpx
import pytest

from app.filters import injection
from tools import detector_download

REAL_CLIENT = httpx.Client
CONTENT = {
    "config.json": b"synthetic config marker",
    "model.safetensors": b"synthetic weights marker" * 100,
    "tokenizer.json": b"synthetic tokenizer marker",
}


def digests(content):
    return {name: hashlib.sha256(data).hexdigest() for name, data in content.items()}


@pytest.fixture
def model_dir(tmp_path, monkeypatch):
    folder = tmp_path / "models" / "guard"
    monkeypatch.setattr(injection, "MODEL_DIR", folder)
    monkeypatch.setattr(injection, "MODEL_FILES", digests(CONTENT))
    monkeypatch.setattr(injection, "MODEL_RELEASE_URL", "https://example.test/release/")
    return folder


@pytest.fixture
def server(monkeypatch):
    """Replaces httpx.Client with a client on a fake transport; records requests and client options."""
    state = types.SimpleNamespace(requests=[], options=[], files=dict(CONTENT), status=200)

    def handler(request):
        state.requests.append(request)
        name = request.url.path.rsplit("/", 1)[-1]
        if state.status != 200 or name not in state.files:
            return httpx.Response(404 if state.status == 200 else state.status)
        return httpx.Response(200, content=state.files[name])

    def client(**options):
        state.options.append(options)
        return REAL_CLIENT(transport=httpx.MockTransport(handler), **options)

    monkeypatch.setattr(httpx, "Client", client)
    return state


def lines(capsys):
    output = capsys.readouterr()
    assert output.err == ""
    return output.out.splitlines()


# --- Loader: checked folder only -----------------------------------------------------------------------------------

def forbid_transformers(monkeypatch):
    module = types.ModuleType("transformers")

    def __getattr__(name):
        raise AssertionError("transformers used before the files were checked")

    module.__getattr__ = __getattr__
    monkeypatch.setitem(sys.modules, "transformers", module)
    monkeypatch.setitem(sys.modules, "torch", types.ModuleType("torch"))


def test_loader_fails_closed_without_the_folder(model_dir, monkeypatch):
    forbid_transformers(monkeypatch)
    with pytest.raises(injection.DetectorUnavailable):
        injection._load_default_model()


@pytest.mark.parametrize("problem", ["missing", "changed"])
def test_loader_fails_closed_on_a_missing_or_changed_file(model_dir, monkeypatch, problem):
    model_dir.mkdir(parents=True)
    for name, data in CONTENT.items():
        (model_dir / name).write_bytes(data)
    if problem == "missing":
        (model_dir / "tokenizer.json").unlink()
    else:
        (model_dir / "model.safetensors").write_bytes(b"synthetic other weights")
    forbid_transformers(monkeypatch)
    with pytest.raises(injection.DetectorUnavailable):
        injection._load_default_model()


def test_loader_fails_closed_with_an_empty_file_list(model_dir, monkeypatch):
    model_dir.mkdir(parents=True)
    monkeypatch.setattr(injection, "MODEL_FILES", {})
    forbid_transformers(monkeypatch)
    with pytest.raises(injection.DetectorUnavailable):
        injection._load_default_model()


def test_file_sha256_reads_large_files_in_chunks(tmp_path):
    data = b"x" * (3 * 1024 * 1024 + 7)
    (tmp_path / "big").write_bytes(data)
    assert injection.file_sha256(tmp_path / "big") == hashlib.sha256(data).hexdigest()


# --- Download command ----------------------------------------------------------------------------------------------

def test_download_gets_every_file_from_the_release_without_credentials(model_dir, server, capsys):
    assert detector_download.main([]) == 0
    assert lines(capsys) == [f"{name}: downloaded" for name in CONTENT]
    assert [str(r.url) for r in server.requests] == [f"https://example.test/release/{name}" for name in CONTENT]
    for request in server.requests:
        assert request.method == "GET"
        assert "authorization" not in request.headers and "cookie" not in request.headers
    assert len(server.options) == 1
    assert server.options[0]["follow_redirects"] is True and "timeout" in server.options[0]
    assert set(server.options[0]) == {"timeout", "follow_redirects"}
    assert {p.name: p.read_bytes() for p in model_dir.iterdir()} == CONTENT


def test_second_run_downloads_nothing(model_dir, server, capsys):
    assert detector_download.main([]) == 0
    capsys.readouterr()
    server.requests.clear()
    server.options.clear()
    assert detector_download.main([]) == 0
    assert lines(capsys) == [f"{name}: ok" for name in CONTENT]
    assert server.requests == [] and server.options == []


def test_wrong_file_is_not_kept(model_dir, server, capsys):
    server.files["model.safetensors"] = b"synthetic tampered weights marker"
    assert detector_download.main([]) == 1
    out = lines(capsys)
    assert "model.safetensors: checksum mismatch" in out
    assert "config.json: downloaded" in out and "tokenizer.json: downloaded" in out
    assert not (model_dir / "model.safetensors").exists()
    assert not list(model_dir.glob("*.part"))


def test_wrong_existing_file_is_downloaded_again(model_dir, server, capsys):
    model_dir.mkdir(parents=True)
    (model_dir / "config.json").write_bytes(b"synthetic stale config")
    assert detector_download.main([]) == 0
    assert "config.json: downloaded" in lines(capsys)
    assert (model_dir / "config.json").read_bytes() == CONTENT["config.json"]


@pytest.mark.parametrize("status", [404, 500])
def test_http_error_is_a_failed_download(model_dir, server, capsys, status):
    server.status = status
    assert detector_download.main([]) == 1
    assert lines(capsys) == [f"{name}: download failed" for name in CONTENT]
    assert list(model_dir.iterdir()) == []


def test_network_error_is_a_failed_download_and_prints_no_details(model_dir, monkeypatch, capsys):
    def handler(request):
        raise httpx.ConnectError("synthetic private diagnostic")

    monkeypatch.setattr(httpx, "Client", lambda **options: REAL_CLIENT(transport=httpx.MockTransport(handler), **options))
    assert detector_download.main([]) == 1
    out = lines(capsys)
    assert out == [f"{name}: download failed" for name in CONTENT]
    assert "diagnostic" not in "\n".join(out)


def test_output_never_contains_file_contents(model_dir, server, capsys):
    detector_download.main([])
    output = capsys.readouterr()
    assert "marker" not in output.out + output.err


def test_downloaded_folder_passes_the_loader_check(model_dir, server, capsys):
    assert detector_download.main([]) == 0
    injection._check_model_files(injection.MODEL_DIR, injection.MODEL_FILES)


def test_real_constants_point_to_the_release_and_the_server_models_folder():
    assert injection.MODEL_RELEASE_URL.startswith("https://github.com/nuri4334-web/agent-stack/releases/download/")
    assert injection.MODEL_DIR.parts[-2:] == ("models", "injection-guard-tur4")
    assert injection.MODEL_DIR.parent.parent == injection.Path(injection.__file__).resolve().parents[2]
