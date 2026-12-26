"""Automatic sync (S5-11): Slack, then Jira, then GitHub (S6-02), every SYNC_INTERVAL_MINUTES, and the admin's "Sync now".

- One sync at a time in this process (one lock). An automatic tick that finds it busy writes "skipped" rows; an admin
  request gets SyncRunning (409). The server runs as one process (README), so one lock is enough.
- The Slack and Jira code is synchronous; it runs in a background thread with its own database connection, so
  questions are answered meanwhile. A failing step is logged with its error type only; the next step and the next
  tick still run.
- Every step is one sync_runs row: "ok", "error" (+ error kind: a type or code name, never a message or a value) or
  "skipped" (no token / no Jira site / busy).
- After an approved write (S7-03) the source it wrote to is synced at once by one follow-up thread; a request that
  finds a sync running is remembered and runs when it ends (no duplicates per source).
- Nothing here changes who may read what by itself: it runs the existing Slack sync and the Jira sync (S5-08).
"""
import logging
import sqlite3
import threading
import time
import uuid
from collections.abc import Callable
from datetime import datetime, timezone

from . import settings
from .data_selection.rules import author_name
from .database.rules import ALLOWED, blocked_list_error as slack_blocked_list_error, channel_ids
from .database.schema import connect, create_tables
from .github_connector import sync as github_sync
from .github_connector.client import GitHubClient, HttpxGitHubClient
from .jira_connector import sync as jira_sync
from .jira_connector.client import HttpxJiraClient, JiraClient
from .jira_connector.rules import blocked_list_error as jira_blocked_list_error, project_ids
from .schemas import (
    JiraSourceInfo, JiraSourceProject, SlackSourceChannel, SlackSourceInfo, SourcesResponse, SyncRunItem,
)
from .slack_connector.client import HttpxSlackClient, SlackClient
from .slack_connector.sync import DEFAULT_DAYS as SLACK_DAYS, sync_slack

log = logging.getLogger(__name__)

_lock = threading.Lock()  # one sync at a time in this process
_admin_thread: threading.Thread | None = None


class SyncRunning(Exception):
    """A sync is already running (POST /api/admin/sync answers 409 SYNC_RUNNING)."""


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


# --- clients (tests replace these; they never go to real Slack or Jira) ---------------------------------------

def make_slack_client(token: str) -> SlackClient:
    return HttpxSlackClient(token, time.sleep)


def make_jira_client() -> JiraClient:
    return HttpxJiraClient(settings.JIRA_BASE_URL, settings.JIRA_EMAIL, settings.JIRA_API_TOKEN, time.sleep)


def make_github_client() -> GitHubClient:
    return HttpxGitHubClient(settings.GITHUB_TOKEN, time.sleep)


# --- sync_runs ------------------------------------------------------------------------------------------------

def _insert_run(connection: sqlite3.Connection, source: str, trigger: str, started_at: str) -> int:
    with connection:
        return connection.execute(
            "INSERT INTO sync_runs (source, trigger, started_at) VALUES (?, ?, ?)", (source, trigger, started_at),
        ).lastrowid


def _finish_run(connection: sqlite3.Connection, run_id: int, finished_at: str, result: str,
                error_kind: str | None = None, ok_count: int = 0, failed_count: int = 0) -> None:
    with connection:
        connection.execute(
            "UPDATE sync_runs SET finished_at = ?, result = ?, error_kind = ?, ok_count = ?, failed_count = ? "
            "WHERE id = ?",
            (finished_at, result, error_kind, ok_count, failed_count, run_id),
        )


def _record(connection: sqlite3.Connection, source: str, trigger: str, now: Callable[[], datetime], result: str,
            error_kind: str | None = None) -> None:
    """A run that did not start (skipped, invalid settings): one finished row."""
    moment = now().isoformat()
    _finish_run(connection, _insert_run(connection, source, trigger, moment), moment, result, error_kind)


# --- the two steps --------------------------------------------------------------------------------------------

def slack_step(trigger: str, now: Callable[[], datetime], *, client: SlackClient | None = None) -> str:
    """One Slack sync with its own connection. Returns the sync_runs result."""
    connection = connect(settings.DATABASE_PATH)
    run_id = None
    try:
        create_tables(connection)
        if client is None and not settings.SLACK_BOT_TOKEN:
            _record(connection, "slack", trigger, now, "skipped", "NotConfigured")
            return "skipped"
        if slack_blocked_list_error(settings.BLOCKED_CHANNELS):
            _record(connection, "slack", trigger, now, "error", "InvalidSettings")
            return "error"
        run_id = _insert_run(connection, "slack", trigger, now().isoformat())
        own = client is None
        client = make_slack_client(settings.SLACK_BOT_TOKEN) if own else client
        try:
            summary = sync_slack(
                connection, client, settings.ALLOWED_CHANNELS, blocked_channels=settings.BLOCKED_CHANNELS,
                days=SLACK_DAYS, now=now, run_id=uuid.uuid4().hex,
            )
        finally:
            close = getattr(client, "close", None) if own else None
            if close:
                close()
        ok = sum(1 for c in summary.channels if c.status == "ok")
        failed = sum(1 for c in summary.channels if c.status == "error")
        if summary.failed_to_start:
            result, kind = "error", summary.failed_to_start
        elif summary.has_errors:
            result, kind = "error", "SOME_CHANNELS_FAILED"
        else:
            result, kind = "ok", None
        _finish_run(connection, run_id, now().isoformat(), result, kind, ok, failed)
        return result
    except Exception as error:
        log.error("Slack sync failed: %s", type(error).__name__)
        if run_id is not None:
            try:
                _finish_run(connection, run_id, now().isoformat(), "error", type(error).__name__)
            except sqlite3.Error:
                pass
        return "error"
    finally:
        connection.close()


def jira_step(trigger: str, now: Callable[[], datetime], *, client: JiraClient | None = None) -> str:
    """One Jira sync (run_jira_sync of S5-08) with its own connection. Returns the sync_runs result."""
    connection = connect(settings.DATABASE_PATH)
    try:
        create_tables(connection)
        if client is None and not jira_sync.is_configured():
            _record(connection, "jira", trigger, now, "skipped", "NotConfigured")
            return "skipped"
        if jira_blocked_list_error(settings.BLOCKED_JIRA_PROJECTS):
            _record(connection, "jira", trigger, now, "error", "InvalidSettings")
            return "error"
        own = client is None
        client = make_jira_client() if own else client
        try:
            return jira_sync.run_jira_sync(connection, now, trigger, client=client).result
        finally:
            close = getattr(client, "close", None) if own else None
            if close:
                close()
    except Exception as error:
        log.error("Jira sync failed: %s", type(error).__name__)
        try:  # a row run_jira_sync started but could not finish
            with connection:
                connection.execute(
                    "UPDATE sync_runs SET finished_at = ?, result = 'error', error_kind = ? "
                    "WHERE source = 'jira' AND result IS NULL",
                    (now().isoformat(), type(error).__name__),
                )
        except sqlite3.Error:
            pass
        return "error"
    finally:
        connection.close()


def github_step(trigger: str, now: Callable[[], datetime], *, client: GitHubClient | None = None) -> str:
    """One GitHub sync (run_github_sync of S6-02) with its own connection. Returns the sync_runs result.

    GitHub off (no token or no organization) and no client given: "skipped", and no sync_runs row at all.
    """
    if client is None and not github_sync.is_configured():
        return "skipped"
    try:
        connection = connect(settings.DATABASE_PATH)
    except Exception as error:
        log.error("GitHub sync failed: %s", type(error).__name__)
        return "error"
    try:
        create_tables(connection)
        if settings.invalid_github_repo_ids(settings.BLOCKED_GITHUB_REPOS):
            _record(connection, "github", trigger, now, "error", "InvalidSettings")
            return "error"
        own = client is None
        client = make_github_client() if own else client
        try:
            return github_sync.run_github_sync(connection, now, trigger, client=client).result
        finally:
            close = getattr(client, "close", None) if own else None
            if close:
                close()
    except Exception as error:
        log.error("GitHub sync failed: %s", type(error).__name__)
        try:  # a row run_github_sync started but could not finish
            with connection:
                connection.execute(
                    "UPDATE sync_runs SET finished_at = ?, result = 'error', error_kind = ? "
                    "WHERE source = 'github' AND result IS NULL",
                    (now().isoformat(), type(error).__name__),
                )
        except sqlite3.Error:
            pass
        return "error"
    finally:
        connection.close()


def assistant_step(trigger: str, now: Callable[[], datetime], *, client: GitHubClient | None = None) -> str:
    """The assistant after the syncs (S6-05, S6-06), with its own connection. Returns "ok" or "error".

    First the notifications (no AI, no network; always, also without GitHub), then the code fix suggestions (S6-06),
    only if GitHub is configured or a client was given. No sync_runs row: the audit log's `assistant` rows are the
    record of the suggestions. `client` only reads (the last author of a file).
    """
    try:
        from .assistant import code_fix, notifications  # here: code_fix imports the gateway

        connection = connect(settings.DATABASE_PATH)
    except Exception as error:
        log.error("Assistant step failed: %s", type(error).__name__)
        return "error"
    try:
        create_tables(connection)
        failed = False
        try:
            notifications.generate_notifications(connection, now)
        except Exception as error:  # the code fix part still runs; the step reports "error"
            failed = True
            log.error("Assistant notifications failed: %s", type(error).__name__)
        if client is None and not settings.github_configured():
            return "error" if failed else "ok"
        own = client is None
        client = make_github_client() if own else client
        try:
            code_fix.run_code_fix_suggestions(connection, now, client=client)
        finally:
            close = getattr(client, "close", None) if own else None
            if close:
                close()
        return "error" if failed else "ok"
    except Exception as error:
        log.error("Assistant step failed: %s", type(error).__name__)
        return "error"
    finally:
        connection.close()


def _run_steps(trigger: str, now: Callable[[], datetime], slack_client, jira_client, github_client=None) -> None:
    """Slack first, then Jira, then GitHub, then the assistant. A step that fails never stops the other ones."""
    for name, step, client in (
        ("Slack", slack_step, slack_client), ("Jira", jira_step, jira_client), ("GitHub", github_step, github_client),
        ("Assistant", assistant_step, github_client),
    ):
        try:
            step(trigger, now, client=client)
        except Exception as error:  # the steps catch their own errors; this is the last line of defense
            log.error("%s sync step failed: %s", name, type(error).__name__)


def _record_busy(trigger: str, now: Callable[[], datetime]) -> None:
    connection = connect(settings.DATABASE_PATH)
    try:
        create_tables(connection)
        sources = ("slack", "jira", "github") if github_sync.is_configured() else ("slack", "jira")
        for source in sources:
            _record(connection, source, trigger, now, "skipped", "SyncRunning")
    except sqlite3.Error as error:
        log.error("Could not record a skipped sync: %s", type(error).__name__)
    finally:
        connection.close()


def tick(trigger: str = "auto", *, now: Callable[[], datetime] = _utc_now, slack_client: SlackClient | None = None,
         jira_client: JiraClient | None = None, github_client: GitHubClient | None = None) -> bool:
    """One sync of all sources now, in this thread. False if another sync was running.

    An automatic tick that finds a sync running writes a "skipped" row for each source (GitHub only when it is set up).
    """
    if not _lock.acquire(blocking=False):
        if trigger == "auto":
            _record_busy(trigger, now)
        return False
    try:
        _run_steps(trigger, now, slack_client, jira_client, github_client)
    finally:
        _lock.release()
    return True


def start_admin_sync(*, now: Callable[[], datetime] = _utc_now) -> None:
    """The admin's "Sync now": takes the lock at once (SyncRunning if busy) and syncs in a background thread."""
    global _admin_thread
    if not _lock.acquire(blocking=False):
        raise SyncRunning()

    def work() -> None:
        try:
            _run_steps("admin", now, None, None)
        finally:
            _lock.release()

    _admin_thread = threading.Thread(target=work, name="agentstack-admin-sync", daemon=True)
    try:
        _admin_thread.start()
    except Exception:
        _lock.release()
        raise


def start_github_sync(*, now: Callable[[], datetime] = _utc_now) -> bool:
    """A GitHub sync in a background thread (an admin added a repository). False when another sync holds the lock:
    the running or the next sync covers the new repository. Never waits."""
    global _admin_thread
    if not _lock.acquire(blocking=False):
        return False

    def work() -> None:
        try:
            github_step("admin", now)
        finally:
            _lock.release()

    _admin_thread = threading.Thread(target=work, name="agentstack-github-sync", daemon=True)
    try:
        _admin_thread.start()
    except Exception:
        _lock.release()
        raise
    return True


def start_source_sync(source: str, *, now: Callable[[], datetime] = _utc_now) -> bool:
    """One source (slack or jira) synced with trigger "command" in a background thread (S6-09 refresh). False when
    another sync holds the lock: the running sync covers it. Never waits."""
    global _admin_thread
    if source not in ("slack", "jira"):
        raise ValueError("Unknown source.")
    if not _lock.acquire(blocking=False):
        return False

    def work() -> None:
        try:
            (slack_step if source == "slack" else jira_step)("command", now)
        except Exception as error:
            log.error("Source sync failed: %s", type(error).__name__)
        finally:
            _lock.release()

    _admin_thread = threading.Thread(target=work, name=f"agentstack-{source}-sync", daemon=True)
    try:
        _admin_thread.start()
    except Exception:
        _lock.release()
        raise
    return True


def start_repo_rebuild(repo_id: str, person_id: int | None, *, now: Callable[[], datetime] = _utc_now) -> bool:
    """The admin's "Rebuild" of one repository map (S6-03), in a background thread with its own connection. False when
    another sync holds the lock (nothing else happens). Uses only stored files, never GitHub. Never raises from the
    thread."""
    global _admin_thread
    if not _lock.acquire(blocking=False):
        return False

    def work() -> None:
        try:
            from .repo_map import builder  # here: the builder imports the gateway

            connection = connect(settings.DATABASE_PATH)
            try:
                create_tables(connection)
                builder.rebuild_repo(connection, repo_id, now, person_id)
            finally:
                connection.close()
        except Exception as error:
            log.error("Repo map rebuild failed: %s", type(error).__name__)
        finally:
            _lock.release()

    _admin_thread = threading.Thread(target=work, name="agentstack-repo-rebuild", daemon=True)
    try:
        _admin_thread.start()
    except Exception:
        _lock.release()
        raise
    return True


def wait_idle(timeout: float = 30.0) -> bool:
    """Waits until the admin's sync thread has finished (for tests and shutdown). True if idle."""
    thread = _admin_thread
    if thread is not None:
        thread.join(timeout)
        return not thread.is_alive()
    return True


# --- S7-03 follow-up sync after an approved action -------------------------------------------------------------

_SOURCE_OF_KIND = {"jira_task": "jira", "jira_transition": "jira", "jira_comment": "jira", "slack_post": "slack"}
FOLLOW_UPS_ENABLED = True  # the tests switch it off, except the ones of the follow-up itself
FOLLOW_UP_RETRY_DELAYS = (3.0, 10.0, 25.0)  # seconds between the Jira retries for a new issue that search misses


class _FollowUps:
    """What still has to be synced, and the single daemon thread that does it (it ends when nothing is left)."""

    def __init__(self) -> None:
        self.condition = threading.Condition()
        self.sources: set[str] = set()  # asked for now
        self.issues: dict[str, tuple[int, float]] = {}  # new issue key -> (retries used, monotonic time it is due)
        self.stopped = threading.Event()
        self.thread: threading.Thread | None = None


_follow_ups = _FollowUps()


def follow_up_action(body: dict | None) -> None:
    """Called with the body of a successful approval. Never waits and never raises: the answer stays as it is."""
    try:
        action = body["action"]
        kind = action["kind"]
        source = _SOURCE_OF_KIND.get(kind)
        if source is None or not FOLLOW_UPS_ENABLED:
            return
        new_issue = (action.get("result") or {}).get("ref") if kind == "jira_task" else None
        state = _follow_ups
        with state.condition:
            if new_issue:
                state.issues[new_issue] = (0, time.monotonic())
            else:
                state.sources.add(source)
            if state.thread is None:
                state.stopped.clear()
                thread = threading.Thread(
                    target=_follow_up_loop, args=(state,), name="agentstack-follow-up", daemon=True)
                thread.start()
                state.thread = thread
            state.condition.notify_all()
    except Exception as error:
        log.error("Follow-up sync was not started: %s", type(error).__name__)


def _wait_for_work(state: _FollowUps) -> bool:
    """Waits (without the sync lock) until something is due. False: stopped, or nothing left (the thread ends)."""
    with state.condition:
        while not state.stopped.is_set() and (state.sources or state.issues):
            wait = 0.0 if state.sources else min(due for _, due in state.issues.values()) - time.monotonic()
            if wait <= 0:
                return True
            state.condition.wait(wait)
        state.thread = None
        return False


def _missing_issues(keys: list[str]) -> set[str]:
    connection = connect(settings.DATABASE_PATH)
    try:
        return {
            key for key in keys
            if connection.execute(
                "SELECT 1 FROM jira_items WHERE item_key = ? AND kind = 'issue'", (key,),
            ).fetchone() is None
        }
    finally:
        connection.close()


def _follow_up_run(state: _FollowUps, now: Callable[[], datetime]) -> None:
    """One round, with the sync lock held: Slack, then Jira, then the assistant."""
    with state.condition:
        sources, state.sources = state.sources, set()
        due = {key: retries for key, (retries, at) in state.issues.items() if at <= time.monotonic()}
    result = None
    if "slack" in sources:
        slack_step("command", now)
    if "jira" in sources or due:
        result = jira_step("command", now)
    missing = _missing_issues(list(due)) if due and result != "skipped" else set()
    with state.condition:
        for key, retries in due.items():
            if key not in state.issues:  # dropped by stop_follow_ups
                continue
            if key in missing and retries < len(FOLLOW_UP_RETRY_DELAYS):
                state.issues[key] = (retries + 1, time.monotonic() + FOLLOW_UP_RETRY_DELAYS[retries])
            else:
                del state.issues[key]  # found, or given up: the automatic sync remains
    # A retry that still does not find the issue has brought nothing new for the assistant.
    if sources or 0 in due.values() or set(due) - missing:
        assistant_step("command", now)


def _follow_up_loop(state: _FollowUps) -> None:
    try:
        while _wait_for_work(state):
            # Blocks until the running sync (tick, "Sync now", refresh, rebuild) releases the lock.
            while not _lock.acquire(timeout=0.2):
                if state.stopped.is_set():
                    return
            try:
                if not state.stopped.is_set():
                    _follow_up_run(state, _utc_now)
            finally:
                _lock.release()
    except Exception as error:
        log.error("Follow-up sync failed: %s", type(error).__name__)
    finally:
        with state.condition:
            if state.thread is threading.current_thread():  # stopped or failed: forget what was left
                state.thread = None
                state.sources.clear()
                state.issues.clear()


def wait_follow_ups(timeout: float = 30.0) -> bool:
    """Waits until the follow-up thread has nothing left to do (for tests). True if idle."""
    thread = _follow_ups.thread
    if thread is not None:
        thread.join(timeout)
        return not thread.is_alive()
    return True


def stop_follow_ups(timeout: float = 30.0) -> bool:
    """Drops what is waiting and ends the follow-up thread (shutdown and tests). True if it has ended."""
    state = _follow_ups
    with state.condition:
        state.stopped.set()
        state.sources.clear()
        state.issues.clear()
        state.condition.notify_all()
    return wait_follow_ups(timeout)


class Scheduler:
    """The automatic sync loop: the first tick after one interval, then every interval, until stop()."""

    def __init__(self, interval_minutes: int, *, tick_fn: Callable[[], object] | None = None):
        self.interval_seconds = max(0, int(interval_minutes)) * 60
        self._tick = tick_fn or (lambda: tick("auto"))
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    @property
    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def start(self) -> None:
        """Starts the loop; an interval of 0 starts nothing."""
        if self.interval_seconds <= 0 or self.running:
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="agentstack-sync", daemon=True)
        self._thread.start()

    def _loop(self) -> None:
        while not self._stop.wait(self.interval_seconds):
            try:
                self._tick()
            except Exception as error:
                log.error("Automatic sync failed: %s", type(error).__name__)

    def stop(self, timeout: float = 30.0) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout)


# --- GET /api/admin/sources -----------------------------------------------------------------------------------

def _last_run(connection: sqlite3.Connection, source: str) -> SyncRunItem | None:
    row = connection.execute(
        "SELECT trigger, started_at, finished_at, result, ok_count, failed_count FROM sync_runs "
        "WHERE source = ? ORDER BY id DESC LIMIT 1", (source,),
    ).fetchone()
    if row is None:
        return None
    trigger, started_at, finished_at, result, ok_count, failed_count = row
    return SyncRunItem(trigger=trigger, started_at=started_at, finished_at=finished_at, result=result,
                       ok_count=ok_count, failed_count=failed_count)


def read_sources(connection: sqlite3.Connection) -> SourcesResponse:
    """Channels and projects with counts, for admins. No id and no setting value is returned; member names only for
    allowed channels and projects (excluded and blocked ones keep no memberships)."""
    channels = []
    for slack_id, name, is_private, status in connection.execute(
        "SELECT slack_id, name, is_private, status FROM channels ORDER BY name"
    ).fetchall():
        members = connection.execute(
            "SELECT u.real_name, u.display_name, u.slack_id FROM channel_memberships m "
            "JOIN slack_users u ON u.slack_id = m.slack_user_id WHERE m.channel_id = ? AND u.is_bot = 0",
            (slack_id,),
        ).fetchall()
        messages = connection.execute("SELECT count(*) FROM messages WHERE channel_id = ?", (slack_id,)).fetchone()[0]
        names = sorted(author_name(real, display, user_id) for real, display, user_id in members)
        channels.append(SlackSourceChannel(
            name=name, status=status, members=len(members), messages=messages, private=bool(is_private),
            member_names=names if status == ALLOWED else [],
        ))
    projects = []
    for jira_id, key, name, status in connection.execute(
        "SELECT jira_id, project_key, name, status FROM jira_projects ORDER BY project_key"
    ).fetchall():
        people = [r[0] for r in connection.execute(
            "SELECT u.display_name FROM jira_project_access a JOIN jira_users u ON u.account_id = a.account_id "
            "WHERE a.project_id = ? ORDER BY u.display_name", (jira_id,),
        ).fetchall()]
        items = connection.execute("SELECT count(*) FROM jira_items WHERE project_id = ?", (jira_id,)).fetchone()[0]
        projects.append(JiraSourceProject(
            key=key, name=name, status=status, people=len(people), items=items,
            member_names=people if status == ALLOWED else [],
        ))
    return SourcesResponse(
        slack=SlackSourceInfo(
            last_sync=_last_run(connection, "slack"), channels=channels,
            blocked_count=len(channel_ids(settings.BLOCKED_CHANNELS)),
        ),
        jira=JiraSourceInfo(
            configured=jira_sync.is_configured(), last_sync=_last_run(connection, "jira"), projects=projects,
            blocked_count=len(project_ids(settings.BLOCKED_JIRA_PROJECTS)),
        ),
    )
