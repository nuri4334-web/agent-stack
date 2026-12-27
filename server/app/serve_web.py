"""The built screen (web/dist) served by the API server itself, so that one address is enough (S7-06).

Only with SERVE_WEB=true. It answers only where no route matched: the API and its 404 / 405 answers stay as they are.
A request path is only ever looked up in a list of the files found in web/dist, so it can never name anything else.
"""
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse

from . import settings

DIST = settings.ROOT / "web" / "dist"

# Fixed here: the types Windows reports come from the registry and can be wrong (and "nosniff" is on).
MEDIA_TYPES = {
    ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
    ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".jpg": "image/jpeg",
    ".woff2": "font/woff2", ".txt": "text/plain",
}

# Paths that belong to the server: they are never answered with the screen.
SERVER_PATHS = ("/api", "/health", "/docs", "/openapi.json", "/redoc")

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",  # an invite link carries its token in the path
    "Content-Security-Policy": (
        "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    ),
}

_index: dict[Path, dict[str, Path]] = {}


def _files(dist: Path) -> dict[str, Path]:
    """URL path -> file, for every file the screen may hand out: known types only, so no source map and no dot file."""
    if dist not in _index:
        root = dist.resolve()
        found = {}
        for path in dist.rglob("*"):
            relative = path.relative_to(dist)
            if (
                path.is_file()
                and path.suffix.lower() in MEDIA_TYPES
                and not any(part.startswith(".") for part in relative.parts)
                and path.resolve().is_relative_to(root)
            ):
                found["/" + relative.as_posix()] = path
        _index[dist] = found
    return _index[dist]


def check_build() -> None:
    """Stops the start with a clear sentence when SERVE_WEB is on and the screen was never built."""
    if settings.SERVE_WEB and not (DIST / "index.html").is_file():
        raise RuntimeError(
            "SERVE_WEB is true but the screen is not built: web/dist/index.html is missing. "
            "Run 'npm run build' in the web folder."
        )


def _is_server_path(path: str) -> bool:
    return any(path == prefix or path.startswith(prefix + "/") for prefix in SERVER_PATHS)


def install(app: FastAPI) -> None:
    check_build()
    not_found = app.router.default

    async def serve(scope, receive, send):
        path = scope.get("path", "")
        if (
            not settings.SERVE_WEB
            or scope["type"] != "http"
            or scope["method"] not in ("GET", "HEAD")
            or _is_server_path(path)
        ):
            await not_found(scope, receive, send)
            return
        files = _files(DIST)
        file = files.get(path) or files.get("/index.html")
        if file is None:
            await not_found(scope, receive, send)
            return
        hashed = path.startswith("/assets/") and path in files
        cache = "public, max-age=31536000, immutable" if hashed else "no-cache"
        response = FileResponse(
            file, media_type=MEDIA_TYPES[file.suffix.lower()], headers={**SECURITY_HEADERS, "Cache-Control": cache},
        )
        await response(scope, receive, send)

    app.router.default = serve
