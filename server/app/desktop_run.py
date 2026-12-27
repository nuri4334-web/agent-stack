"""The server as started by the desktop app (S7-06): `python -m app.desktop_run --port 8000`.

It listens on 127.0.0.1 only and serves the built screen too. It stops when its standard input says "stop" or is
closed, so it never stays behind when the window program ends, even if that program crashes.
"""
import argparse
import logging
import os
import sys
import threading

import uvicorn

HOST = "127.0.0.1"
READY_LINE = "AGENTSTACK_READY"  # the desktop app waits for this line: it comes from its own child only
GRACEFUL_SECONDS = 7
FORCE_EXIT_SECONDS = 10.0


class HideQuery(logging.Filter):
    """The desktop app keeps the server output in a file: query strings (search words, codes) stay out of it."""

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) == 5 and isinstance(args[2], str) and "?" in args[2]:
            record.args = (*args[:2], args[2].split("?", 1)[0] + "?[hidden]", *args[3:])
        return True


class Server(uvicorn.Server):
    async def startup(self, sockets=None) -> None:
        await super().startup(sockets=sockets)
        if self.started:
            print(READY_LINE, flush=True)


def _take_stdin():
    """Moves the control pipe away from file 0 and puts an empty input there.

    On Windows a thread blocked on the standard input can hang the loading of native libraries (the detector).
    """
    control = os.fdopen(os.dup(0), "rb", buffering=0)
    empty = os.open(os.devnull, os.O_RDONLY)
    os.dup2(empty, 0)
    os.close(empty)
    return control


def watch_control(control, server: uvicorn.Server, force_after: float = FORCE_EXIT_SECONDS) -> None:
    """Waits for "stop" or the end of the input, then asks the server to stop; ends the process if that hangs."""
    try:
        while line := control.readline():
            if line.strip() == b"stop":
                break
    except OSError:
        pass
    server.should_exit = True
    timer = threading.Timer(force_after, os._exit, args=(0,))
    timer.daemon = True
    timer.start()


def run(port: int, app="app.main:app") -> None:
    server = Server(uvicorn.Config(
        app, host=HOST, port=port, use_colors=False, timeout_graceful_shutdown=GRACEFUL_SECONDS,
    ))
    logging.getLogger("uvicorn.access").addFilter(HideQuery())  # after Config: it sets up the loggers
    threading.Thread(target=watch_control, args=(_take_stdin(), server), daemon=True).start()
    server.run()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.desktop_run")
    parser.add_argument("--port", type=int, default=8000)
    options = parser.parse_args(argv)
    os.environ["SERVE_WEB"] = "true"  # before app.settings is read; .env does not override it
    run(options.port)
    return 0


if __name__ == "__main__":
    sys.exit(main())
