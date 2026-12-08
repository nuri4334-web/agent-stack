"""A fake action executor for tests (S6-15; API contract v7 C8). It never goes to any outside service."""
import threading
import time

from app.actions.registry import ActionResult, TargetError


class FakeExecutor:
    """Records every recheck and execute call.

    recheck_reason: what recheck answers (None = ok). error: raised by execute (e.g. TargetError()).
    delay: seconds execute waits before answering (for the parallel approval test).
    """

    def __init__(self, kind: str, *, recheck_reason: str | None = None, error: Exception | None = None,
                 delay: float = 0.0, ref: str = "FAKE-1", url: str | None = "https://example.invalid/FAKE-1"):
        self.kind = kind
        self.recheck_reason = recheck_reason
        self.error = error
        self.delay = delay
        self.ref = ref
        self.url = url
        self.rechecked: list[str] = []
        self.executed: list[str] = []
        self.payloads: list[dict] = []
        self._lock = threading.Lock()

    def recheck(self, conn, action, approver):
        with self._lock:
            self.rechecked.append(action.id)
        return self.recheck_reason

    def execute(self, conn, action):
        with self._lock:
            self.executed.append(action.id)
            self.payloads.append(dict(action.payload))
        if self.delay:
            time.sleep(self.delay)
        if self.error is not None:
            raise self.error
        return ActionResult(ref=self.ref, url=self.url)


__all__ = ["FakeExecutor", "TargetError"]
