"""Tables (S1-03): schema, connection and table creation.

Messages have no raw text column; the audit log has no message text or free text.
Passwords are kept only as a scrypt hash, session tokens only as a SHA-256 hash (S2-02).
Each message keeps how many secrets of each kind were masked before it was written (secret_counts, S3-05); never a value.
Each audit event keeps the kinds it masked (masked_kinds) and whether the question had a secret (alarm, S3-08); never a value.
The masked text sent to the AI is kept only in masked_texts (S3-14); never a Vault mapping or a value.
Schema 9 (S5-01) adds invitations, oauth_states and the Jira tables (jira_items has no raw text column either),
sync_runs, detector_scores and detector_measurements (numbers only), and the source and author_name columns of
suspicious_messages. Invite and OAuth tokens are kept only as a SHA-256 hash.
Schema 10 (Sprint 6) adds the actions table (S6-15): an action is done only after its approver approves it; its
payload (the text that will be sent) is kept only while the decision is open. Audit rows get the step 'action'.
S6-16 adds jira_items.assignee_id (who an issue is assigned to; NULL for comments and unknown people).
S6-11 (schema 11): messages and jira_items keep the detector's verdict of sync time (is_suspicious, detector_score,
detector_rule_hit, detector_version); numbers only, never a text.
S6-01 (schema 12): the GitHub tables (github_users, github_repos, github_collaborators, github_files, repo_map,
repo_map_updates) and the assistant tables (assistant_notifications, assistant_seen); the audit steps 'github_sync',
'repo_map' and 'assistant'. File text is stored only masked (clean_text); never a raw text column.
S6-02 (schema 13): 'github' is a valid oauth_states.provider and sync_runs.source.
S6-18 (schema 14): audit_events.output_cleaned: links + images the response check removed from the answer (only on
the response_check row; a number, never a text).
S6-04 (schema 15): suspicious_messages.source and detector_scores.source may be 'github' (a removed repository file).
S6-26 (schema 16): audit_events.caution_count: messages sent to the AI with the caution note (a number, never a text).
S6-10 (schema 17): jira_items.status (the issue's status name; NULL for comments and unknown) and the action kinds
'jira_transition' and 'jira_comment'.
S7-04 (schema 18): messages.from_slack: 1 for a message a Slack sync returned (0 for seed loaded messages).
A schema 15, 16 or 17 database is moved in place (ALTER TABLE; the actions table is rebuilt once for its kind list);
any other older version must be set up again.
Details: docs/data-model.md
"""
import re
import sqlite3
from pathlib import Path

from .. import settings

# Schema version in the code (PRAGMA user_version).
SCHEMA_VERSION = 18

# Lowest SQLite version: STRICT tables (3.37) and the built-in JSON functions of the secret_counts check (3.38).
MIN_SQLITE_VERSION = (3, 38, 0)

# Time columns have no default: the caller always gives the time (ISO 8601 text).
SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS people (
    id             INTEGER PRIMARY KEY,
    username       TEXT NOT NULL UNIQUE CHECK (
                       length(username) BETWEEN 3 AND 32
                       AND username GLOB '[a-z0-9]*'
                       AND username NOT GLOB '*[^a-z0-9._-]*'
                   ),
    display_name   TEXT NOT NULL CHECK (length(trim(display_name)) > 0),
    role           TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    password_hash  TEXT CHECK (
                       password_hash IS NULL OR (
                           password_hash GLOB 'scrypt$*'
                           AND length(password_hash) BETWEEN 20 AND 300)
                   ),
    is_active      INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at     TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS sessions (
    id            INTEGER PRIMARY KEY,
    person_id     INTEGER NOT NULL REFERENCES people (id),
    token_hash    TEXT NOT NULL UNIQUE CHECK (
                      length(token_hash) = 64
                      AND token_hash NOT GLOB '*[^0-9a-f]*'
                  ),
    created_at    TEXT NOT NULL,
    expires_at    TEXT NOT NULL,
    last_seen_at  TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS sessions_person ON sessions (person_id);

CREATE TABLE IF NOT EXISTS linked_accounts (
    id                 INTEGER PRIMARY KEY,
    person_id          INTEGER NOT NULL REFERENCES people (id),
    source             TEXT NOT NULL CHECK (source IN ('slack', 'jira', 'github')),
    source_account_id  TEXT NOT NULL CHECK (length(source_account_id) > 0),
    link_method        TEXT NOT NULL CHECK (link_method IN ('admin', 'self')),
    linked_at          TEXT NOT NULL,
    UNIQUE (source, source_account_id),
    UNIQUE (person_id, source)
) STRICT;

CREATE TABLE IF NOT EXISTS slack_users (
    slack_id      TEXT PRIMARY KEY CHECK (length(slack_id) > 0),
    display_name  TEXT,
    real_name     TEXT,
    is_bot        INTEGER NOT NULL DEFAULT 0 CHECK (is_bot IN (0, 1))
) STRICT;

CREATE TABLE IF NOT EXISTS channels (
    slack_id    TEXT PRIMARY KEY CHECK (length(slack_id) > 0),
    name        TEXT NOT NULL CHECK (length(name) > 0),
    is_private  INTEGER NOT NULL CHECK (is_private IN (0, 1)),
    status      TEXT NOT NULL DEFAULT 'excluded' CHECK (status IN ('allowed', 'excluded', 'blocked'))
) STRICT;

CREATE TABLE IF NOT EXISTS channel_memberships (
    channel_id     TEXT NOT NULL REFERENCES channels (slack_id),
    slack_user_id  TEXT NOT NULL REFERENCES slack_users (slack_id),
    updated_at     TEXT NOT NULL,
    PRIMARY KEY (channel_id, slack_user_id)
) STRICT;
CREATE INDEX IF NOT EXISTS channel_memberships_user
    ON channel_memberships (slack_user_id);

CREATE TABLE IF NOT EXISTS messages (
    id             INTEGER PRIMARY KEY,
    channel_id     TEXT NOT NULL REFERENCES channels (slack_id),
    ts             TEXT NOT NULL CHECK (
                       length(ts) = 17
                       AND ts GLOB '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9]'
                   ),
    author_id      TEXT NOT NULL REFERENCES slack_users (slack_id),
    sent_at        TEXT NOT NULL,
    clean_text     TEXT NOT NULL,
    is_suspicious  INTEGER CHECK (is_suspicious IS NULL OR is_suspicious IN (0, 1)),
    secret_counts  TEXT NOT NULL DEFAULT '{}' CHECK (
                       json_valid(secret_counts) AND json_type(secret_counts) = 'object'
                   ),
    detector_score    REAL CHECK (detector_score IS NULL OR (detector_score >= 0 AND detector_score <= 1)),
    detector_rule_hit INTEGER CHECK (detector_rule_hit IS NULL OR detector_rule_hit IN (0, 1)),
    detector_version  TEXT CHECK (detector_version IS NULL OR length(detector_version) BETWEEN 1 AND 100),
    from_slack     INTEGER NOT NULL DEFAULT 0 CHECK (from_slack IN (0, 1)),
    UNIQUE (channel_id, ts)
) STRICT;
CREATE INDEX IF NOT EXISTS messages_channel_sent_at ON messages (channel_id, sent_at);

CREATE TABLE IF NOT EXISTS audit_events (
    id                INTEGER PRIMARY KEY,
    created_at        TEXT NOT NULL,
    request_id        TEXT NOT NULL CHECK (
                          length(request_id) BETWEEN 1 AND 64
                          AND request_id NOT GLOB '*[^0-9a-f]*'
                      ),
    person_id         INTEGER REFERENCES people (id),
    step              TEXT NOT NULL CHECK (step IN (
                          'identity', 'authorization', 'data_selection', 'sanitization',
                          'ask_ai', 'response_check', 'presentation',
                          'slack_sync', 'login', 'logout', 'action',
                          'github_sync', 'repo_map', 'assistant')),
    decision          TEXT NOT NULL CHECK (decision IN ('passed', 'stopped', 'ok', 'error')),
    reason_code       TEXT CHECK (
                          reason_code IS NULL OR (
                              length(reason_code) BETWEEN 1 AND 40
                              AND reason_code NOT GLOB '*[^A-Z0-9_]*')
                      ),
    channel_id        TEXT REFERENCES channels (slack_id),
    message_count     INTEGER NOT NULL DEFAULT 0 CHECK (message_count >= 0),
    channel_count     INTEGER NOT NULL DEFAULT 0 CHECK (channel_count >= 0),
    user_count        INTEGER NOT NULL DEFAULT 0 CHECK (user_count >= 0),
    membership_count  INTEGER NOT NULL DEFAULT 0 CHECK (membership_count >= 0),
    blocked_count     INTEGER NOT NULL DEFAULT 0 CHECK (blocked_count >= 0),
    masked_count      INTEGER NOT NULL DEFAULT 0 CHECK (masked_count >= 0),
    suspicious_count  INTEGER NOT NULL DEFAULT 0 CHECK (suspicious_count >= 0),
    masked_kinds      TEXT NOT NULL DEFAULT '{}' CHECK (
                          json_valid(masked_kinds) AND json_type(masked_kinds) = 'object'
                      ),
    alarm             INTEGER NOT NULL DEFAULT 0 CHECK (
                          alarm IN (0, 1) AND (alarm = 0 OR step = 'sanitization')
                      ),
    duration_ms       REAL NOT NULL CHECK (duration_ms >= 0),
    output_cleaned    INTEGER NOT NULL DEFAULT 0 CHECK (
                          output_cleaned >= 0 AND (output_cleaned = 0 OR step = 'response_check')
                      ),
    caution_count     INTEGER NOT NULL DEFAULT 0 CHECK (caution_count >= 0)
) STRICT;
CREATE INDEX IF NOT EXISTS audit_events_request ON audit_events (request_id);

CREATE TABLE IF NOT EXISTS ai_calls (
    id             INTEGER PRIMARY KEY,
    created_at     TEXT NOT NULL,
    request_id     TEXT NOT NULL CHECK (
                       length(request_id) BETWEEN 1 AND 64
                       AND request_id NOT GLOB '*[^0-9a-f]*'
                   ),
    model          TEXT NOT NULL CHECK (
                       length(model) BETWEEN 1 AND 100
                       AND model NOT GLOB '*[^A-Za-z0-9._-]*'
                   ),
    result         TEXT NOT NULL CHECK (
                       result IN ('ok', 'provider_error', 'timeout')
                   ),
    messages_sent  INTEGER NOT NULL CHECK (messages_sent >= 0),
    duration_ms    REAL NOT NULL CHECK (duration_ms >= 0),
    input_tokens   INTEGER CHECK (input_tokens IS NULL OR input_tokens >= 0),
    output_tokens  INTEGER CHECK (output_tokens IS NULL OR output_tokens >= 0)
) STRICT;
CREATE INDEX IF NOT EXISTS ai_calls_request ON ai_calls (request_id);

CREATE TABLE IF NOT EXISTS masked_texts (
    id           INTEGER PRIMARY KEY,
    request_id   TEXT NOT NULL UNIQUE CHECK (
                     length(request_id) BETWEEN 1 AND 64
                     AND request_id NOT GLOB '*[^0-9a-f]*'
                 ),
    created_at   TEXT NOT NULL,
    masked_text  TEXT NOT NULL CHECK (length(masked_text) > 0)
) STRICT;
CREATE INDEX IF NOT EXISTS masked_texts_created_at ON masked_texts (created_at);

CREATE TABLE IF NOT EXISTS suspicious_messages (
    id            INTEGER PRIMARY KEY,
    request_id    TEXT NOT NULL CHECK (
                      length(request_id) BETWEEN 1 AND 64
                      AND request_id NOT GLOB '*[^0-9a-f]*'
                  ),
    created_at    TEXT NOT NULL,
    channel_name  TEXT NOT NULL CHECK (length(channel_name) > 0),
    masked_text   TEXT NOT NULL,
    source        TEXT NOT NULL DEFAULT 'slack' CHECK (source IN ('slack', 'jira', 'github')),
    author_name   TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX IF NOT EXISTS suspicious_messages_created_at ON suspicious_messages (created_at);

CREATE TABLE IF NOT EXISTS invitations (
    id          INTEGER PRIMARY KEY,
    person_id   INTEGER NOT NULL REFERENCES people (id),
    token_hash  TEXT NOT NULL UNIQUE,
    created_by  INTEGER NOT NULL REFERENCES people (id),
    created_at  TEXT NOT NULL,
    expires_at  TEXT NOT NULL,
    used_at     TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS invitations_person ON invitations (person_id);

CREATE TABLE IF NOT EXISTS oauth_states (
    id          INTEGER PRIMARY KEY,
    person_id   INTEGER NOT NULL REFERENCES people (id),
    provider    TEXT NOT NULL CHECK (provider IN ('slack', 'jira', 'github')),
    state_hash  TEXT NOT NULL UNIQUE,
    created_at  TEXT NOT NULL,
    expires_at  TEXT NOT NULL,
    used_at     TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS jira_projects (
    jira_id      TEXT PRIMARY KEY CHECK (jira_id GLOB '[0-9]*' AND jira_id NOT GLOB '*[^0-9]*'),
    project_key  TEXT NOT NULL,
    name         TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'excluded' CHECK (status IN ('allowed', 'excluded', 'blocked'))
) STRICT;

CREATE TABLE IF NOT EXISTS jira_users (
    account_id    TEXT PRIMARY KEY CHECK (length(account_id) > 0),
    display_name  TEXT NOT NULL,
    is_active     INTEGER NOT NULL CHECK (is_active IN (0, 1))
) STRICT;

CREATE TABLE IF NOT EXISTS jira_project_access (
    project_id  TEXT NOT NULL REFERENCES jira_projects (jira_id),
    account_id  TEXT NOT NULL REFERENCES jira_users (account_id),
    updated_at  TEXT NOT NULL,
    PRIMARY KEY (project_id, account_id)
) STRICT;
CREATE INDEX IF NOT EXISTS jira_project_access_account ON jira_project_access (account_id);

CREATE TABLE IF NOT EXISTS jira_items (
    id             INTEGER PRIMARY KEY,
    project_id     TEXT NOT NULL REFERENCES jira_projects (jira_id),
    item_key       TEXT NOT NULL,
    kind           TEXT NOT NULL CHECK (kind IN ('issue', 'comment')),
    author_id      TEXT NOT NULL REFERENCES jira_users (account_id),
    sent_at        TEXT NOT NULL,
    clean_text     TEXT NOT NULL,
    is_suspicious  INTEGER CHECK (is_suspicious IS NULL OR is_suspicious IN (0, 1)),
    secret_counts  TEXT NOT NULL DEFAULT '{}' CHECK (
                       json_valid(secret_counts) AND json_type(secret_counts) = 'object'
                   ),
    assignee_id    TEXT REFERENCES jira_users (account_id) CHECK (assignee_id IS NULL OR kind = 'issue'),
    detector_score    REAL CHECK (detector_score IS NULL OR (detector_score >= 0 AND detector_score <= 1)),
    detector_rule_hit INTEGER CHECK (detector_rule_hit IS NULL OR detector_rule_hit IN (0, 1)),
    detector_version  TEXT CHECK (detector_version IS NULL OR length(detector_version) BETWEEN 1 AND 100),
    status         TEXT CHECK (status IS NULL OR (kind = 'issue' AND length(status) BETWEEN 1 AND 100)),
    UNIQUE (project_id, item_key)
) STRICT;
CREATE INDEX IF NOT EXISTS jira_items_project_sent_at ON jira_items (project_id, sent_at);

CREATE TABLE IF NOT EXISTS sync_runs (
    id            INTEGER PRIMARY KEY,
    source        TEXT NOT NULL CHECK (source IN ('slack', 'jira', 'github')),
    trigger       TEXT NOT NULL CHECK (trigger IN ('auto', 'admin', 'command')),
    started_at    TEXT NOT NULL,
    finished_at   TEXT,
    result        TEXT CHECK (result IS NULL OR result IN ('ok', 'error', 'skipped')),
    error_kind    TEXT,
    ok_count      INTEGER NOT NULL DEFAULT 0,
    failed_count  INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE IF NOT EXISTS detector_scores (
    id            INTEGER PRIMARY KEY,
    request_id    TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    source        TEXT NOT NULL CHECK (source IN ('slack', 'jira', 'github')),
    channel_name  TEXT NOT NULL,
    score         REAL CHECK (score IS NULL OR (score >= 0 AND score <= 1)),
    rule_hit      INTEGER NOT NULL CHECK (rule_hit IN (0, 1)),
    removed       INTEGER NOT NULL CHECK (removed IN (0, 1))
) STRICT;
CREATE INDEX IF NOT EXISTS detector_scores_request ON detector_scores (request_id);

CREATE TABLE IF NOT EXISTS detector_measurements (
    id            INTEGER PRIMARY KEY,
    measured_at   TEXT NOT NULL,
    threshold     REAL NOT NULL,
    total         INTEGER NOT NULL,
    injections    INTEGER NOT NULL,
    caught        INTEGER NOT NULL,
    normal_count  INTEGER NOT NULL,
    false_alarms  INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS actions (
    id            TEXT PRIMARY KEY CHECK (length(id) = 32 AND id NOT GLOB '*[^0-9a-f]*'),
    created_at    TEXT NOT NULL,
    expires_at    TEXT NOT NULL,
    kind          TEXT NOT NULL CHECK (kind IN (
                      'jira_task', 'slack_dm', 'github_pr', 'slack_post', 'jira_transition', 'jira_comment')),
    origin        TEXT NOT NULL CHECK (origin IN ('command', 'assistant')),
    requested_by  INTEGER REFERENCES people (id),
    approver_id   INTEGER NOT NULL REFERENCES people (id),
    request_id    TEXT,
    status        TEXT NOT NULL CHECK (status IN (
                      'pending', 'running', 'done', 'failed', 'cancelled', 'dismissed', 'snoozed', 'expired')),
    payload       TEXT NOT NULL CHECK (json_valid(payload) AND json_type(payload) = 'object'),
    decided_at    TEXT,
    result_ref    TEXT CHECK (result_ref IS NULL OR length(result_ref) BETWEEN 1 AND 200),
    result_url    TEXT CHECK (result_url IS NULL OR length(result_url) BETWEEN 1 AND 500),
    error_code    TEXT CHECK (error_code IS NULL OR (length(error_code) BETWEEN 1 AND 40
                                                      AND error_code NOT GLOB '*[^A-Z0-9_]*'))
) STRICT;
CREATE INDEX IF NOT EXISTS actions_approver_status ON actions (approver_id, status);

CREATE TABLE IF NOT EXISTS github_users (
    github_id  TEXT PRIMARY KEY CHECK (github_id <> '' AND github_id NOT GLOB '*[^0-9]*'),
    login      TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS github_repos (
    repo_id         TEXT PRIMARY KEY CHECK (repo_id <> '' AND repo_id NOT GLOB '*[^0-9]*'),
    full_name       TEXT NOT NULL,
    name            TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('allowed', 'excluded', 'blocked')),
    default_branch  TEXT,
    head_sha        TEXT,
    map_status      TEXT NOT NULL DEFAULT 'none' CHECK (map_status IN ('none', 'building', 'ready', 'error')),
    map_updated_at  TEXT,
    added_by        INTEGER REFERENCES people (id)
) STRICT;

CREATE TABLE IF NOT EXISTS github_collaborators (
    repo_id     TEXT NOT NULL REFERENCES github_repos (repo_id),
    github_id   TEXT NOT NULL REFERENCES github_users (github_id),
    permission  TEXT NOT NULL CHECK (permission IN ('read', 'triage', 'write', 'maintain', 'admin')),
    PRIMARY KEY (repo_id, github_id)
) STRICT;

CREATE TABLE IF NOT EXISTS github_files (
    repo_id         TEXT NOT NULL REFERENCES github_repos (repo_id),
    path            TEXT NOT NULL,
    blob_sha        TEXT NOT NULL,
    size            INTEGER NOT NULL,
    skipped         TEXT CHECK (skipped IS NULL OR skipped IN ('secret_file', 'binary', 'too_large')),
    clean_text      TEXT,
    secret_counts   TEXT NOT NULL DEFAULT '{}',
    is_suspicious   INTEGER CHECK (is_suspicious IS NULL OR is_suspicious IN (0, 1)),
    last_author_id  TEXT,
    PRIMARY KEY (repo_id, path)
) STRICT;

CREATE TABLE IF NOT EXISTS repo_map (
    repo_id         TEXT NOT NULL REFERENCES github_repos (repo_id),
    path            TEXT NOT NULL,
    line            TEXT NOT NULL CHECK (length(line) BETWEEN 1 AND 300),
    edited_by       INTEGER REFERENCES people (id),
    file_changed    INTEGER NOT NULL DEFAULT 0 CHECK (file_changed IN (0, 1)),
    updated_at      TEXT NOT NULL,
    PRIMARY KEY (repo_id, path)
) STRICT;

CREATE TABLE IF NOT EXISTS repo_map_updates (
    id          INTEGER PRIMARY KEY,
    repo_id     TEXT NOT NULL REFERENCES github_repos (repo_id),
    created_at  TEXT NOT NULL,
    trigger     TEXT NOT NULL CHECK (trigger IN ('added', 'auto', 'rebuild')),
    files_new   INTEGER NOT NULL, files_changed INTEGER NOT NULL, files_deleted INTEGER NOT NULL,
    result      TEXT NOT NULL CHECK (result IN ('ok', 'error', 'limit')),
    ai_calls    INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS assistant_notifications (
    id          INTEGER PRIMARY KEY,
    person_id   INTEGER NOT NULL REFERENCES people (id),
    kind        TEXT NOT NULL CHECK (kind IN ('task_assigned', 'mentioned')),
    source      TEXT NOT NULL CHECK (source IN ('slack', 'jira')),
    ref         TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    dismissed   INTEGER NOT NULL DEFAULT 0 CHECK (dismissed IN (0, 1)),
    UNIQUE (person_id, kind, ref)
) STRICT;

CREATE TABLE IF NOT EXISTS assistant_seen (
    ref         TEXT NOT NULL,
    person_id   INTEGER NOT NULL REFERENCES people (id),
    created_at  TEXT NOT NULL,
    PRIMARY KEY (ref, person_id)
) STRICT;
"""


# S6-10: the actions table as SCHEMA_SQL defines it (used by the 16 -> 17 move, which rebuilds it once).
_ACTIONS_TABLE_SQL = SCHEMA_SQL[
    SCHEMA_SQL.index("CREATE TABLE IF NOT EXISTS actions ("):
    SCHEMA_SQL.index(") STRICT;", SCHEMA_SQL.index("CREATE TABLE IF NOT EXISTS actions (")) + len(") STRICT;")
]


def connect(path: str | Path = settings.DATABASE_PATH) -> sqlite3.Connection:
    """Opens a connection and turns on foreign key checks. Tests pass ":memory:"."""
    if sqlite3.sqlite_version_info < MIN_SQLITE_VERSION:
        raise RuntimeError(
            f"SQLite version is too old ({sqlite3.sqlite_version}); at least 3.38.0 is needed."
        )
    connection = sqlite3.connect(path)
    connection.execute("PRAGMA foreign_keys = ON")
    if connection.execute("PRAGMA foreign_keys").fetchone()[0] != 1:
        connection.close()
        raise RuntimeError("Could not turn on foreign key checks.")
    return connection


# S6-26: the in-place moves to the current version: old version -> the SQL that makes it the next one. ALTER TABLE ADD
# COLUMN keeps every row; the new column goes last, as in SCHEMA_SQL, so a moved and a new database look the same.
MIGRATIONS = {
    15: "ALTER TABLE audit_events ADD COLUMN caution_count INTEGER NOT NULL DEFAULT 0 CHECK (caution_count >= 0);",
    # S6-10: the new column goes last. The actions table is rebuilt once because its kind CHECK gets two values (SQLite
    # cannot change a CHECK in place); rows are copied as they are and nothing refers to the table.
    16: """
ALTER TABLE jira_items ADD COLUMN status TEXT CHECK (status IS NULL OR (kind = 'issue' AND length(status) BETWEEN 1 AND 100));
ALTER TABLE actions RENAME TO actions_old;
DROP INDEX IF EXISTS actions_approver_status;
""" + _ACTIONS_TABLE_SQL + """
INSERT INTO actions SELECT * FROM actions_old;
DROP TABLE actions_old;
CREATE INDEX IF NOT EXISTS actions_approver_status ON actions (approver_id, status);
""",
    # S7-04: which messages a Slack sync returned (only those are deleted when Slack no longer returns them).
    17: "ALTER TABLE messages ADD COLUMN from_slack INTEGER NOT NULL DEFAULT 0 CHECK (from_slack IN (0, 1));",
}


_ADD_COLUMN = re.compile(r"\s*ALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+(\w+)\b", re.IGNORECASE)


def _without_existing_columns(connection: sqlite3.Connection, script: str) -> str:
    """The migration script without an ADD COLUMN whose column is already there (a database whose tables are newer
    than its version number), so a move never stops on "duplicate column name"."""
    kept = []
    for statement in script.split(";"):
        found = _ADD_COLUMN.match(statement)
        if found and found.group(2) in [row[1] for row in connection.execute(f"PRAGMA table_info({found.group(1)})")]:
            continue
        if statement.strip():
            kept.append(statement)
    return ";\n".join(kept) + ";"


def _migrate(connection: sqlite3.Connection, version: int) -> int:
    """Moves a database of a version in MIGRATIONS up to SCHEMA_VERSION, each step in one transaction."""
    while version in MIGRATIONS and version < SCHEMA_VERSION:
        try:
            connection.executescript(
                f"BEGIN IMMEDIATE;\n{_without_existing_columns(connection, MIGRATIONS[version])}\n"
                f"PRAGMA user_version = {version + 1};\nCOMMIT;"
            )
        except sqlite3.Error:
            if connection.in_transaction:
                connection.rollback()
            raise
        version = connection.execute("PRAGMA user_version").fetchone()[0]
    return version


def create_tables(connection: sqlite3.Connection) -> None:
    """Creates the tables in one transaction. Safe to run twice; existing rows are not touched.

    S6-26: a database of a version in MIGRATIONS is first moved to SCHEMA_VERSION in place.
    """
    version = connection.execute("PRAGMA user_version").fetchone()[0]
    if 0 < version < SCHEMA_VERSION:
        version = _migrate(connection, version)
    if version > SCHEMA_VERSION:
        raise RuntimeError(
            f"Database schema version ({version}) is newer than the code ({SCHEMA_VERSION})."
        )
    if 0 < version < SCHEMA_VERSION:
        raise RuntimeError(
            f"Database schema version ({version}) is older than the code ({SCHEMA_VERSION}). "
            "Delete the database file and load the seed again: python -m app.slack_connector.seed load"
        )
    if version == SCHEMA_VERSION:
        # Already set up: write nothing, so parallel requests never wait for (or fail on) the write lock (S5-02).
        return
    try:
        # BEGIN IMMEDIATE takes the write lock at once; a parallel first set-up waits (busy timeout) and then finds
        # every table already there (IF NOT EXISTS).
        connection.executescript(
            f"BEGIN IMMEDIATE;\n{SCHEMA_SQL}\nPRAGMA user_version = {SCHEMA_VERSION};\nCOMMIT;"
        )
    except sqlite3.Error:
        if connection.in_transaction:
            connection.rollback()
        raise
