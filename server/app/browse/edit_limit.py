"""Proposal limit of the GitHub tab (S6-28): at most MAX_PROPOSALS change proposals per person per hour. In memory,
thread-safe; a restart forgets it (like the refresh limit)."""
import threading
import time
from collections import deque
from collections.abc import Callable

MAX_PROPOSALS = 20
WINDOW_SECONDS = 3600


class EditLimiter:
    def __init__(
        self, clock: Callable[[], float] | None = None, maximum: int = MAX_PROPOSALS, seconds: int = WINDOW_SECONDS,
    ) -> None:
        self._clock = clock
        self._maximum = maximum
        self._seconds = seconds
        self._taken: dict[object, deque[float]] = {}
        self._lock = threading.Lock()

    def take(self, person_key) -> int | None:
        """None: a slot was taken now. Otherwise the whole seconds until the oldest slot of the hour is free (at least 1)."""
        with self._lock:
            now = self._clock() if self._clock is not None else time.monotonic()
            for key in [k for k, times in self._taken.items() if not times or now - times[-1] >= self._seconds]:
                del self._taken[key]  # forget people with nothing left in the window
            times = self._taken.setdefault(person_key, deque())
            while times and now - times[0] >= self._seconds:
                times.popleft()
            if len(times) >= self._maximum:
                return max(1, int(self._seconds - (now - times[0])) + 1)
            times.append(now)
            return None

    def reset(self) -> None:
        with self._lock:
            self._taken.clear()
