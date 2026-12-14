"""Refresh limit (S6-09): one accepted refresh per person every REFRESH_SECONDS. In memory, thread-safe."""
import threading
import time
from collections.abc import Callable

REFRESH_SECONDS = 30


class RefreshLimiter:
    def __init__(self, clock: Callable[[], float] | None = None, seconds: int = REFRESH_SECONDS) -> None:
        self._clock = clock
        self._seconds = seconds
        self._last: dict[object, float] = {}
        self._lock = threading.Lock()

    def take(self, person_key) -> int | None:
        """None: the slot was taken now. Otherwise the whole seconds left (at least 1)."""
        with self._lock:
            now = self._clock() if self._clock is not None else time.monotonic()
            last = self._last.get(person_key)
            if last is not None and now - last < self._seconds:
                left = self._seconds - (now - last)
                return max(1, int(left) + (0 if left == int(left) else 1))
            self._last[person_key] = now
            # forget old entries so the dict does not grow
            for pid in [p for p, t in self._last.items() if now - t >= self._seconds]:
                if pid != person_key:
                    del self._last[pid]
            return None

    def reset(self) -> None:
        with self._lock:
            self._last.clear()
