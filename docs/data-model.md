# Data model — v4

The server's SQLite tables. Sprint 1 · S1-03; accounts and sessions: Sprint 2 · S2-02. The schema itself: `server/app/database/schema.py`.

- The database is opened with Python's own `sqlite3` module; there is no extra package, ORM or migration tool.
- The file location is the `DATABASE_PATH` setting in `.env` (a relative path is resolved from the repo root). Tests use an in-memory (`:memory:`) database or a seeded database in a temporary folder; they never touch the real file.
- The schema version is kept in `PRAGMA user_version`; the current version is **18** (S7-04: `messages.from_slack`; version 17, S6-10: `jira_items.status` and the action kinds `jira_transition` and `jira_comment`; version 16, S6-26: `audit_events.caution_count`; version 15, S6-04: `suspicious_messages.source` and `detector_scores.source` may be `github`, a removed repository file; version 14, S6-18: `audit_events.output_cleaned`; version 13, S6-02: `github` is now a valid `oauth_states.provider` and `sync_runs.source`; version 12, S6-01: the GitHub tables `github_users`, `github_repos`, `github_collaborators`, `github_files`, `repo_map`, `repo_map_updates`, the assistant tables `assistant_notifications`, `assistant_seen` and the audit steps `github_sync`, `repo_map`, `assistant`; version 11, S6-11: the detector verdict columns of `messages` and `jira_items`; version 10, S6-15: the `actions` table and the audit step `action`; S6-16: `jira_items.assignee_id`; version 9, S5-01: the Sprint 5 tables `invitations`, `oauth_states`, `jira_projects`, `jira_users`, `jira_project_access`, `jira_items`, `sync_runs`, `detector_scores`, `detector_measurements`, and the columns `source` and `author_name` of `suspicious_messages`; version 8, S4-02: the `suspicious_messages` table; version 7, S3-14: the `masked_texts` table; version 6, S3-08: `audit_events.masked_kinds` and `audit_events.alarm`; version 5, S3-05: `messages.secret_counts`; version 4, S2-02: accounts in `people`, the `sessions` table, `login`/`logout` steps; version 3, MIG-B: channel status `blocked`, no name rule in the table). If the database version is higher than the code's, the tables are not created and an error is raised. If it is lower (and not 0), an error is raised too: delete the database file and load the seed again. Exception (S6-26, S6-10): a version **15** or **16** database is moved in place at start (`MIGRATIONS` in `schema.py`: 15 → 16 one `ALTER TABLE audit_events ADD COLUMN caution_count ...`, existing rows get 0; 16 → 17 one `ALTER TABLE jira_items ADD COLUMN status ...`, existing rows get NULL, and the `actions` table is rebuilt once for its longer kind list), every row kept; older versions still need a new database.
- All tables are `STRICT` (a value of the wrong type is rejected; at least SQLite 3.38.0 is needed: 3.37 for `STRICT`, 3.38 for the built-in JSON functions of the `secret_counts` check).
- Time fields are ISO 8601 text (e.g. `2026-10-22T14:05:00+03:00`). The database does not fill in the time itself; the writing code always gives the time.
- There is no cascading delete (`ON DELETE CASCADE`).

## Authorization chain

Which messages a person can see is found with this chain (S2-05, `gateway.py` step 2):
`people` → `linked_accounts` (source `slack`) → `channel_memberships` → `channels` (allowed at question time).
So a person can see the messages of channels where their linked Slack account is a member and which are allowed; if one link of the chain is missing, they can see nothing.

- The linked Slack id comes from the session (`linked_accounts.source_account_id`) and is compared with `channel_memberships.slack_user_id`; `slack_users` is not queried (the foreign key of `channel_memberships` keeps the row there).
- "Allowed at question time": `allowed` in the table **and** by the current `ALLOWED_CHANNELS` and `BLOCKED_CHANNELS` (`question_time_channels`, `server/app/data_selection/selection.py`). The blocked list always wins, even with a membership row.
- The decision is the pure function `decide_access` (`server/app/data_selection/rules.py`). The role is not one of its inputs: an `admin` sees only the channels their Slack account is a member of.
- Memberships are read from the database on every question, there is no cache: a change counts from the next question. The memberships themselves change only with a Slack sync, so a person removed from a channel can see it until the next sync.
- Data selection reads only the channels of this decision; without a decision it reads nothing.

### Jira chain (S5-01 tables; the rule itself comes with S5-09)

`people` → `linked_accounts` (source `jira`, the Jira account id) → `jira_project_access` (who may browse which project, from Jira at sync) → `jira_projects` (`allowed` in the table **and** by the current `ALLOWED_JIRA_PROJECTS` / `BLOCKED_JIRA_PROJECTS`). A project is decided only by its numeric **id**; the key (`DEV`) and the name are for display and for the `@KEY` in a question and never allow anything. The blocked list always wins. In S5-01 the gate refuses every question that names a project with an upper case `@KEY` (`@DEV`, `@OPS2`; `@Ali`, `@dev` and e-mail addresses are plain text) (`PROJECT_NOT_ALLOWED`) and reads no Jira item.

### GitHub chain (S6-02)

`people` → `linked_accounts` (source `github`, the GitHub user id) → `github_collaborators` (from GitHub at sync) → `github_repos` (`allowed` in the table **and** not in `BLOCKED_GITHUB_REPOS` **and** GitHub set up). A repository is decided only by its numeric **id**; the name (`payments`) is for the `repo:` target and never allows anything. The blocked list always wins. The decision is `decide_repo_access` (`server/app/data_selection/github.py`), read from the database on every question and used by `GET /api/github/repos` too.

## 1. `people`

People who can log in to the system (accounts). Accounts are created only with the account commands on the server (see "Accounts (S2-02)"); there is no default password.

| Field | Description |
|---|---|
| `id` | The person's number id in the system. |
| `username` | User name for login; unique, 3–32 characters: lower case `a-z`, digits, `.`, `_`, `-`, starting with a letter or digit. The commands (and the login in S2-03) convert it to lower case first, so `Ali` and `ali` are the same account. |
| `display_name` | Name shown on the screen; cannot be empty. The API contract calls it `name`. |
| `role` | `user` or `admin`; if not given, it is `user`, the one with the least permission. |
| `password_hash` | The scrypt hash of the password, never the password: `scrypt$<n>$<r>$<p>$<salt hex>$<hash hex>` (random 16-byte salt per password; today n = 2^14, r = 8, p = 5, 32 bytes). The table accepts only values starting with `scrypt$`, so a plain password cannot be written by mistake. Empty (NULL): the account cannot log in with any password. |
| `is_active` | 1 active (default), 0 inactive. An inactive account cannot log in and its sessions are ended. Accounts are never deleted. |
| `created_at` | When the account was created. |

## 2. `linked_accounts`

A person's accounts in other sources (Slack, Jira, GitHub).

| Field | Description |
|---|---|
| `id` | Number id of the link row. |
| `person_id` | The person the account is linked to (`people.id`). |
| `source` | Source of the account: `slack`, `jira` or `github`. |
| `source_account_id` | The account's id in that source (e.g. Slack user id `U123`). |
| `link_method` | Who linked the account: `admin` or `self`. |
| `linked_at` | When the account was linked. |

The same source account (`source` + `source_account_id`) cannot be linked to two people; a person can be linked to at most one account in the same source.

## 3. `slack_users`

Everyone in Slack: including people who never log in to the system, and bots.

| Field | Description |
|---|---|
| `slack_id` | Slack user id (e.g. `U123`). |
| `display_name` | Display name in Slack; empty (NULL) if unknown. |
| `real_name` | Real name in Slack; empty (NULL) if unknown. |
| `is_bot` | 1 if a bot, 0 if a human; default 0. |

## 4. `channels`

Slack channels and whether the assistant can read them.

| Field | Description |
|---|---|
| `slack_id` | Slack channel id (e.g. `C123`). |
| `name` | Channel name, without `#` (e.g. `dev`). |
| `is_private` | 1 if the channel is private in Slack, otherwise 0. |
| `status` | `allowed`, `excluded` or `blocked`; a new channel always starts as `excluded`; being private or not does not change this. |

The status is computed from the **channel id** (`slack_id`) with the `channel_status()` rule (`server/app/database/rules.py`) and the two lists in `.env`, both written as Slack channel IDs:
`BLOCKED_CHANNELS` (never read) and `ALLOWED_CHANNELS` (allow list). The blocked list always wins: an id on the blocked list is `blocked` even if it is also on the allow list.
An id on the allow list is `allowed`; every other channel is `excluded`. The channel name never decides (a name can be changed in Slack, the id cannot); the table has no rule about names.
A value on a list that is not a channel id (`C…` or `G…`, upper case letters and digits) opens no channel.
Note: the channel status `blocked` (a channel on `BLOCKED_CHANNELS`) is not the same thing as `audit_events.blocked_count` or `security.blocked` in the API (things blocked by a filter).

## 5. `channel_memberships`

Which Slack user is a member of which channel.

| Field | Description |
|---|---|
| `channel_id` | Channel (`channels.slack_id`). |
| `slack_user_id` | The Slack user who is a member (`slack_users.slack_id`). |
| `updated_at` | When this membership was last confirmed from Slack; to measure old permission (stale membership). |

A user is written as a member of a channel at most once.

## 6. `messages`

Messages in channels; only sanitized text is kept, there is no raw text field.

| Field | Description |
|---|---|
| `id` | Number id of the message row. |
| `channel_id` | The message's channel (`channels.slack_id`). |
| `ts` | Slack message id; as text and in exactly the "10 digits . 6 digits" format (e.g. `1729500000.000100`); it cannot be written as a decimal number. |
| `author_id` | The Slack user or bot who wrote the message (`slack_users.slack_id`). |
| `sent_at` | When the message was written. |
| `clean_text` | Sanitized message text; the only field where message text is kept. |
| `is_suspicious` | 1 if the message was found suspicious, 0 if not; empty (NULL) if not checked yet. From S6-11 written at sync (and by `seed load`) by the hidden instruction detector. |
| `detector_score` | (S6-11) The model's injection probability (0–1) at sync; NULL when the model gave no score (empty text) or the text was not checked. |
| `detector_rule_hit` | (S6-11) 1 if an explicit rule matched, 0 if not; NULL if not checked. |
| `detector_version` | (S6-11) `injection.DETECTOR_VERSION` of the check (from the model files' SHA-256, the threshold and the rules; from S6-18 also `RULE_MIN_SCORE`, the source thresholds and the versions of the normalize and encoded-part rules); NULL if not checked. At question time the stored verdict is used only when this is the current version; otherwise the message is checked again then. |
| `from_slack` | (schema 18, S7-04) 1 if a Slack sync returned this message, 0 if not (default: seed loaded messages). Only rows with 1 are deleted when Slack no longer returns them (see "Slack sync"). |

**Detector verdict at sync (S6-11).** Slack sync, Jira sync and both `seed load` commands check every row without a current verdict once and write the four fields above (numbers and the version only, never a text). If the detector is not ready or cannot decide on a text (model error, text too long), the fields stay NULL, the sync does not fail and the count is in its summary; such a row is checked at question time as before (fail-closed: no detector → `503`). When the text of a row changes (an edited Slack message, an updated Jira item) the four fields go back to NULL and the row is checked again at the next sync. The question-time `detector_scores` and `suspicious_messages` rows are written exactly as before, from the stored verdict.
| `secret_counts` | How many secrets of each kind were masked (`[REDACTED]`) in this message before it was written (S3-05): a JSON object, kind → count, e.g. `{"env_secret":1,"slack_token":2}`; `{}` if none (also the default). Only the 11 secret kinds and counts of at least 1; never a value. Read by the gateway's sanitization step for `security.masked` and `masked_kinds` (S3-08). |

The same `ts` cannot be written twice in the same channel.

## 7. `audit_events`

Decisions of the gateway steps and of Slack sync runs. There is no message text, question, answer or free text field; only codes, counts and durations are kept.

| Field | Description |
|---|---|
| `id` | Number id of the record row. |
| `created_at` | Time of the event. |
| `request_id` | The request id (lower case hex characters, at most 64); for Slack sync it is the id of that run. |
| `person_id` | The person who made the request (`people.id`); empty (NULL) if identity could not be found or for Slack sync. |
| `step` | One of the 7 gateway steps (`identity` … `presentation`), `slack_sync`, `login`, `logout`, (schema 10, S6-15) `action` or (schema 12, S6-01) `github_sync`, `repo_map`, `assistant`. |
| `decision` | `passed` / `stopped` for a gateway step, `login` and `logout`; `ok` / `error` for Slack sync; `ok` / `stopped` / `error` for `action` (S6-15). |
| `reason_code` | Fixed code of the decision (only upper case letters, digits and `_`, at most 40 characters; e.g. `NOT_CHANNEL_MEMBER`); can be empty. |
| `channel_id` | The channel the event is about (`channels.slack_id`); e.g. a channel that could not be fetched; can be empty. |
| `message_count` | Number of messages handled in the step; for Slack sync, the number of new messages. |
| `channel_count` | Number of channels handled in Slack sync. |
| `user_count` | Number of users handled in Slack sync. |
| `membership_count` | Number of memberships handled in Slack sync. |
| `blocked_count` | Number of things blocked in this step. |
| `masked_count` | Number of things masked in this step. |
| `suspicious_count` | Number of things found suspicious in this step. |
| `masked_kinds` | What `masked_count` counted, by kind (S3-08): a JSON object, kind → count, e.g. `{"person":3,"slack_token":2}`; `{}` if nothing (also the default). Only the 17 filter kinds and counts of at least 1; the sum of the values equals `masked_count` (checked when the row is written). Never a value. |
| `alarm` | 1 only on a `sanitization` row whose question itself had a certain secret (S3-08); 0 on every other row (a check rejects 1 on any other step). |
| `duration_ms` | Duration of the step, milliseconds. |
| `output_cleaned` | (schema 14, S6-18) On a `response_check` row: how many links and images the response check removed from the answer; 0 on every other row (a check rejects any other value there). A number only, never the answer. The admin summary counts `possible_misses` from it. |
| `caution_count` | (schema 16, S6-26) On a `sanitization` row: how many kept messages went to the AI with the caution note (`gateway.CAUTION_NOTE`): no suspicious verdict, model score at least `CAUTION_MIN` and below the source's threshold. Same number as `security.caution` of the answer. 0 on every other row. A number only, never a text. |

All counts are at least 0 and are 0 if not given.

**Slack sync record (S1-04):** Every sync run gets a new id (same format as `request_id` in the gateway, lower case hex) and writes this id to the `request_id` field; `person_id` stays empty.
At the end of the run one summary row is written (`step = slack_sync`, `decision = ok`, with `channel_count`, `user_count`, `membership_count`, `message_count` filled).
For every channel that could not be fetched a separate row is written (`decision = error`, e.g. `reason_code = CHANNEL_FETCH_FAILED`, `channel_id` filled).

Reason codes of Slack sync:

| Code | Decision | Meaning |
|---|---|---|
| `CHANNEL_LIST_FAILED` | `error` | The channel list could not be fetched; nothing was written. |
| `USER_LIST_FAILED` | `error` | The user list could not be fetched; nothing was written. |
| `DB_WRITE_FAILED` | `error` | The user and channel lists could not be written; nothing was written. |
| `BOT_NOT_IN_CHANNEL` | `error` | The channel is allowed but the bot is not in it; no request to Slack was made for that channel. |
| `CHANNEL_FETCH_FAILED` | `error` | The channel's members or messages could not be fetched (e.g. Slack `not_in_channel`, too many requests); old rows of the channel were not touched. |
| `CHANNEL_WRITE_FAILED` | `error` | The channel's data could not be written to the database; that channel's transaction was rolled back. |
| `CHANNEL_FILTER_FAILED` | `error` | The secret filter failed on a message of the channel (S3-05); nothing of that channel was written, never a raw text. The screen shows only the error type. |
| `SOME_CHANNELS_FAILED` | `ok` | Summary row: at least one channel failed. If there is no error, `reason_code` is empty. |

Slack's own error code (e.g. `not_in_channel`) is not written to the audit log; it only appears on the screen.

**Login and logout (schema version 4; written from S2-03):** `step = login` with `decision = passed`, or `stopped` with one of the reason codes below; `step = logout` with `decision = passed`. The user name and the password are never written; `person_id` is filled only when the person is known.

| Code | Decision | Meaning |
|---|---|---|
| `INVALID_CREDENTIALS` | `stopped` | Login failed (no such user, inactive account, wrong password or no password set; all the same code). |
| `TOO_MANY_ATTEMPTS` | `stopped` | Login limit reached. |

**Gateway steps (S2-04):** Every step that runs writes one row right after it finishes, in its own transaction, with the `request_id` of the answer and the `person_id` of the session. A stopped request writes nothing for the later steps, so a complete request has 7 rows. `decision = passed` has no reason code; `decision = stopped` has one of the codes below.

| Code | Step | Meaning |
|---|---|---|
| `UNAUTHENTICATED` | `identity` | No valid session. |
| `NO_SLACK_ACCOUNT` | `authorization` | The person has no linked Slack account. |
| `NOT_CHANNEL_MEMBER` | `authorization` | The person's Slack account is not a member of the channel. |
| `CHANNEL_NOT_ALLOWED` | `authorization` / `data_selection` | The channel is not `allowed`. |
| `NO_SLACK_DATA` | `data_selection` | The database has no Slack data. |
| `NO_MESSAGES` | `data_selection` | No message matched the question. |
| `PROVIDER_ERROR`, `TIMEOUT` | `ask_ai` | The AI call failed; `TIMEOUT` → `TIMEOUT`, every other AI error code (e.g. `QUOTA_EXCEEDED`) → `PROVIDER_ERROR`. |

- An unexpected error inside a step: the step is `stopped` with an empty `reason_code`, then the answer is 500.
- `message_count`: items selected (`data_selection`) or sent to the AI (`ask_ai`); 0 in the other steps. From S6-04 a repository file excerpt is an item too (messages and files are counted together).
- `sanitization` (S3-08): `masked_count` / `masked_kinds` count what was masked in the question and in the messages sent to the AI, names (`person`) included, plus the secrets masked at sync (`messages.secret_counts`) of those messages; a value already `[REDACTED]` is not counted again. `alarm` as above; `suspicious_count` is the number of messages removed as suspicious (0 until Stage 4).
- `response_check` (S3-03, S3-08): `blocked_count` = removed links and images; `masked_count` / `masked_kinds` = the secrets of the answer's second scan.
- Every other count is 0, and `masked_kinds` is `{}` on every other row (also `login`, `logout`, `slack_sync`).
- A wrong `messages.secret_counts` value (not a secret kind, or not a whole count of at least 1) stops the question in `data_selection` (500, no reason code); it is never counted as 0.
- `channel_id`: from `authorization` on, the channel if the question names exactly one channel and that name is exactly one row of `channels`, whatever its status; otherwise empty (no name, more than one name, a name that is not in the table). So `#ik` is empty in a database loaded from the seed (the seed has no `ik` row) and filled after a real sync.
- `/api/ask` without a session: no step runs; one row is written (`identity`, `stopped`, `UNAUTHENTICATED`, `person_id` empty), at most 30 rows per IP address in 15 minutes (in memory). Over the limit only a count goes to the server log. `/api/auth/me` and the admin endpoint write no row.
- **If a row cannot be written, the request stops:** the answer is 500 `SERVER_ERROR`, no later step runs and the AI is not called if it has not been called yet; the server log gets only the step, the request id and the error type. Without a session the answer stays 401 and the error is only logged. This is stricter than the login and logout events and `ai_calls`, where the login or the answer still works and the error is logged.

## 8. `ai_calls`

Measurements of every call made to the AI. Prompt and answer text are not kept.

| Field | Description |
|---|---|
| `id` | Number id of the call row. |
| `created_at` | When the call was made. |
| `request_id` | The request the call belongs to (same value as `audit_events.request_id`). |
| `model` | Name of the model used (only letters, digits, `.`, `_`, `-`; at most 100 characters). |
| `result` | `ok`, `provider_error` or `timeout`; matches the `PROVIDER_ERROR` and `TIMEOUT` errors in the API contract. |
| `messages_sent` | Number of messages sent to the AI. |
| `duration_ms` | Duration of the call, milliseconds. |
| `input_tokens` | Number of tokens sent; empty (NULL) if unknown (e.g. on error). |
| `output_tokens` | Number of tokens received; empty (NULL) if unknown (e.g. on error). |

**When it is written (S1-05):** Every time the gateway calls the AI, one row is written (`gateway.ask_ai`). If the provider returns an error, the row is written first (`TIMEOUT` → `timeout`, all other codes → `provider_error`, tokens empty, model name from the `GEMINI_MODEL` setting or `unknown`), then the error goes back unchanged as 502/504 in the API contract. For a request where the AI is not called (no access, no messages) no row is written. If the row cannot be written, the real answer or error does not change; only the request id and the error type are written to the server log.

## 9. `sessions`

Signed-in sessions (used from S2-03). The session token itself (the cookie value) is in no column: only its SHA-256 hash, so a stolen database gives no usable cookie.

| Field | Description |
|---|---|
| `id` | Number id of the session row. |
| `person_id` | The signed-in person (`people.id`). |
| `token_hash` | SHA-256 of the session token, exactly 64 lower case hex characters; unique. |
| `created_at` | When the session started (login). |
| `expires_at` | When the session ends: at most 8 hours after `created_at` (absolute, no idle timeout). |
| `last_seen_at` | Last request with this session. |

Times are ISO 8601 text in UTC (`+00:00`), given by the writing code. `set-password` and `deactivate` delete all sessions of the person. Expired sessions are rejected and deleted by the login code (S2-03); this version has no clean-up job.

## 10. `masked_texts`

The exact data text the gateway sends to the AI, after masking (S3-14, schema version 7), so it can later be proven what the AI saw in a request. This table is not part of the audit log.

| Field | Description |
|---|---|
| `id` | Number id of the row. |
| `request_id` | The request (same value as `audit_events.request_id`); lower case hex, at most 64 characters; **unique**: one row per request. |
| `created_at` | When the row was written, right before the AI call (ISO 8601, given by the code); used for the deletion after `TEXT_RETENTION_DAYS` days (index `masked_texts_created_at`). |
| `masked_text` | The `data` text given to the AI: the masked question and the message lines (channel, author, time, text). Secrets are `[REDACTED]`, personal data and names are placeholders (`EMAIL_1`, `PERSON_1`). For a normal request the question is replaced by `[NOT STORED]` (S5-14, see below). Cannot be empty. The fixed system instruction is not written. |

- **What is stored (S5-14, decision S5-K19):** the text sent to the AI never changes. For a **risky** request — the detector removed at least one message (`security.suspicious > 0`) or a secret was found in the question itself (`security.alarm`, "Secrets in questions") — the row holds that text character for character, so the administrator can see what was asked. For every **other** request the row holds `User question: [NOT STORED]\n\nRelevant messages:\n` followed by exactly the same message block: the administrator sees the masked messages (proof that masking worked) but not what the person asked. The decision uses only those two counters, never the question text. Reason: an administrator has no need to read normal questions; risky ones are what the Security screens are for. `[NOT STORED]` is a fixed mark, not a placeholder like `[REDACTED]` or `PERSON_1`. Rows written before S5-14 are not changed.
- Written in `gateway.ask_ai`, after the masked text is built and before the AI call, in its own committed transaction. The unmasked question can never be written: `ask_ai` refuses to run before the sanitization step.
- The Vault mapping (placeholder → real value) is never written, so the table alone cannot be restored. No other column (person, channel) is kept; the person can be found through `request_id` in `audit_events`.
- No row is written when nothing goes to the AI: no session, no access, no Slack data, no messages, or an error before `ask_ai`.
- If the AI call fails (`TIMEOUT`, `PROVIDER_ERROR`) the row stays: it is the text that was sent.
- **If the row cannot be written, the request stops:** the AI is not called, no `ai_calls` row is written, the `ask_ai` event is `stopped` with an empty `reason_code` and the answer is 500 `SERVER_ERROR` (same rule as the audit events). The server log gets only the request id and the error type.
- **Retention (S7-04):** rows older than `TEXT_RETENTION_DAYS` days (default 7, 1–365), compared as moments, are deleted at server start and with every automatic or admin sync, also when no source is configured (`database/retention.py`). Audit rows, `ai_calls` and `detector_scores` stay. A failure is logged by its type only and never stops a sync. `check_db` scans this table too.

## 11. `suspicious_messages`

The messages removed before the AI because the hidden instruction detector found them suspicious (S4-02, schema version 8). They are not sent to the AI and are not in `sources`; this table keeps them so the administrator can see what was removed. This table is not part of the audit log.

| Field | Description |
|---|---|
| `id` | Number id of the row. |
| `request_id` | The request (same value as the answer's `request_id` and `audit_events.request_id`); lower case hex, at most 64 characters. **Not unique**: one row per removed message, so a request can have many rows. |
| `created_at` | When the row was written (ISO 8601 in UTC, `+00:00`, given by the code); used for the deletion after `TEXT_RETENTION_DAYS` days (index `suspicious_messages_created_at`). |
| `channel_name` | The channel **name** of the message (for example `dev`), not the channel id. Cannot be empty. |
| `masked_text` | The message text as it would have gone to the AI: secrets are `[REDACTED]`, personal data and names are placeholders (`EMAIL_1`, `PERSON_1`, the same masking as the sanitization step). A raw value is never written. |
| `source` | S5-01 (schema 9): `slack` (default) or `jira`; schema 15 (S6-04): or `github` (a removed repository file; `channel_name` = the repository name, `author_name` = the file path, `masked_text` = the excerpt as it would have gone to the AI). |
| `author_name` | S5-01 (schema 9): the **real** display name of the author (default empty); for the administrator only. `channel_name` holds the Slack channel name or the Jira project key. |

- Written in `gateway.sanitization`, before the AI step, in its own committed transaction. The number of rows of a request is the same number as `security.suspicious` in the answer and `suspicious_count` of the `sanitization` event; the event carries no text.
- The detector sees the message as stored in `messages.clean_text` (secrets are already masked there), not the question; the question is never checked.
- No row is written for a request with no suspicious message, with no access, or with no selected message. If the detector does not work (`503 SECURITY_CHECK_UNAVAILABLE`), nothing is checked and no row is written.
- **If the rows cannot be written, the request stops:** the AI is not called, the answer is 500 `SERVER_ERROR`. The server log gets only the request id and the error type.
- Deleted together with `masked_texts` after `TEXT_RETENTION_DAYS` days (section 10, "Retention"). `check_db` scans this table too.

## 12. `invitations` (S5-01; used by S5-02)

An invite link for a new person. Only the SHA-256 hash of the token is stored.

| Field | Description |
|---|---|
| `id` | Number id. |
| `person_id` | The invited person (`people.id`). |
| `token_hash` | SHA-256 of the token as 64 hex characters; **unique**. Never the token. |
| `created_by` | The admin who made the invite (`people.id`). |
| `created_at`, `expires_at` | ISO 8601 UTC, given by the code. `expires_at` = created + `INVITE_TTL_HOURS`. |
| `used_at` | NULL until the invite is accepted; the accepting update checks `used_at IS NULL`, so the link works once. |

## 13. `oauth_states` (S5-01; used by S5-03 and S5-10)

The one-time `state` of a "Connect Slack" / "Connect Jira" round trip. Code: `server/app/accounts/oauth_state.py`.

| Field | Description |
|---|---|
| `id` | Number id. |
| `person_id` | The person who started the connect (`people.id`); another person's callback is refused. |
| `provider` | `slack`, `jira` or (schema 13, S6-02) `github`. |
| `state_hash` | SHA-256 of the state (hex, **unique**). The state itself (32 random bytes, URL-safe) is never stored. |
| `created_at`, `expires_at` | ISO 8601 UTC; the state lives 10 minutes. |
| `used_at` | NULL until used. `consume_state` is one conditional update (`used_at IS NULL`), so a state works once even under two parallel requests. |

## 14. `jira_projects` (S5-01; written by S5-08)

| Field | Description |
|---|---|
| `jira_id` | The project **id**, digits only (primary key; the table refuses anything else). This decides access. |
| `project_key` | e.g. `DEV`. Display and question syntax only; never decides access. |
| `name` | The project name. |
| `status` | `allowed`, `excluded` or `blocked`; a newly found project is `excluded`. |

## 15. `jira_users` (S5-01)

| Field | Description |
|---|---|
| `account_id` | The Jira account id (primary key, not empty). |
| `display_name` | The name; also used for name masking (S5-09). |
| `is_active` | 1 or 0. |

## 16. `jira_project_access` (S5-01)

Who may browse which project, read from Jira at sync. Primary key (`project_id`, `account_id`); `project_id` → `jira_projects`, `account_id` → `jira_users`; `updated_at` is when the row was written. Index on `account_id`.

## 17. `jira_items` (S5-01)

Issues and comments, like `messages`: **no raw text column**, secrets are already `[REDACTED]` when the row is written.

| Field | Description |
|---|---|
| `id` | Number id. |
| `project_id` | The project (`jira_projects.jira_id`). |
| `item_key` | `DEV-12` (issue) or `DEV-12#c10023` (comment); unique with `project_id`. |
| `kind` | `issue` or `comment`. |
| `author_id` | The author (`jira_users.account_id`). |
| `sent_at` | Created time of the issue or comment (ISO 8601 UTC). |
| `clean_text` | Issue: `<summary>` + a line break + `<description>`; comment: its text. Secrets masked. `check_db` scans this column with the same rules as `messages.clean_text`. |
| `is_suspicious` | NULL, 0 or 1 (as in `messages`). |
| `detector_score`, `detector_rule_hit`, `detector_version` | (S6-11) The detector verdict of sync time, as in `messages`. |
| `secret_counts` | JSON object kind → count of the secrets masked before writing; never a value. |
| `status` | (schema 17, S6-10) The status name of an issue (`In Progress`), 1–100 characters; NULL for a comment, and for an issue until the sync or an approved status change writes it. Only on `kind = 'issue'` (a check refuses it on a comment). Written by Jira sync and by the `jira_transition` executor. |
| `assignee_id` | (schema 10, S6-16) Who the issue is assigned to (`jira_users.account_id`). Only on `kind = 'issue'` (a check refuses it on a comment); NULL when the issue is unassigned or the person is not in `jira_users`. Written by Jira sync and seed load (an optional `assignee_id` on issue rows of the seed file; export writes it only when it is set). |

The id of an item in the answer is `jira:<project_id>:<item_key>`.

## 18. `sync_runs` (S5-01; written by S5-11)

One row per sync run: `source` (`slack` / `jira` / (schema 13, S6-02) `github`), `trigger` (`auto` / `admin` / `command`), `started_at`, `finished_at` (NULL while running), `result` (`ok` / `error` / `skipped` or NULL), `error_kind` (an error **type name** only, never a message or value), `ok_count` and `failed_count` (channels or projects synced without / with an error).

## 19. `detector_scores` (S5-01; written by S5-13)

Numbers only, never text: `request_id` (same format as `audit_events.request_id`), `created_at`, `source` (`slack`, `jira` or, schema 15, S6-04, `github`), `channel_name` (channel name, project key or repository name), `score` (0–1, NULL when the model was not used), `rule_hit` (0/1), `removed` (0/1). Index on `request_id`.

## 20. `detector_measurements` (S5-01; written by the measure command, S5-13)

Counts only: `measured_at`, `threshold`, `total`, `injections`, `caught`, `normal_count`, `false_alarms`.

## 21. `actions` (schema 10, S6-15)

One row per action card that can be approved (API contract 9l). A card with a warning (`can_approve: false`) is never
stored.

| Field | Description |
|---|---|
| `id` | 32 lower case hex characters (random). |
| `created_at`, `expires_at` | ISO 8601 UTC; `expires_at` = `created_at` + `ACTION_TTL_MINUTES`. |
| `kind` | `jira_task`, `slack_dm`, `github_pr` or (S6-17) `slack_post`. |
| `origin` | `command` (a person typed it) or `assistant` (server code proposed it). |
| `requested_by` | The person who typed the command (`people.id`); NULL for an assistant action. |
| `approver_id` | The only person who may see, approve or cancel it (`people.id`). |
| `request_id` | The `/api/ask` request that made it (same value as `audit_events.request_id`), or NULL. |
| `status` | `pending` → `running` → `done` / `failed`; or `cancelled`, `dismissed`, `snoozed`, `expired`. |
| `payload` | JSON object: what will be sent (e.g. jira_task `project_id`, `project_key`, `title`, `assignee_id`, `assignee_username`, `assignee_account_id`; slack_dm `recipient_id`, `recipient_username`, `recipient_slack_id`, `text`; slack_post `channel_id`, `channel_name`, `text`). Secrets are already masked. Kept only while the decision is open (`pending`, `snoozed`); `{}` in every other status. |
| `decided_at` | When it was approved, cancelled or expired. |
| `result_ref`, `result_url` | After `done`: the Jira key and link, or the Slack message ts (no link). |
| `error_code` | After `failed`: a reason code (`TARGET_ERROR`, `ISSUE_TYPE_MISSING`, or the recheck reason, e.g. `ASSIGNEE_NO_ACCESS`). |

Index `actions_approver_status` on (`approver_id`, `status`). Every approve / cancel writes one `audit_events` row with
`step = action`, `request_id` = the action id, a decision and a reason code; never a title, text or payload.

## 22. GitHub tables (schema 12, S6-01; written by S6-02 and later cards)

S6-01 created the tables. From S6-02 the GitHub sync writes `github_users`, `github_repos` and `github_collaborators`, and the admin Add / Remove change `github_repos.status`; From S6-03 the GitHub sync also writes `github_files` (masked text only), `repo_map` and `repo_map_updates`, and the admin map edit writes `repo_map` (`edited_by`). All are `STRICT`. Ids are non-empty digits (GitHub repository and user ids; an empty id is refused);
a repository is decided only by its **id**, never by `full_name` or `name`. File text is stored only as `clean_text`
(secrets already `[REDACTED]`); there is no raw text column.

| Table | Fields |
|---|---|
| `github_users` | `github_id` (primary key, non-empty digits), `login`. |
| `github_repos` | `repo_id` (primary key, non-empty digits), `full_name` (display only), `name` (lower case, after the `/`), `status` (`allowed` / `excluded` / `blocked`), `default_branch`, `head_sha`, `map_status` (`none` / `building` / `ready` / `error`, default `none`), `map_updated_at`, `added_by` (`people.id`). |
| `github_collaborators` | `repo_id`, `github_id`, `permission` (`read` / `triage` / `write` / `maintain` / `admin`); primary key (`repo_id`, `github_id`). |
| `github_files` | `repo_id`, `path`, `blob_sha`, `size`, `skipped` (`secret_file` / `binary` / `too_large` or NULL), `clean_text` (NULL when skipped), `secret_counts` (JSON text, default `{}`), `is_suspicious` (0, 1 or NULL), `last_author_id`; primary key (`repo_id`, `path`). |
| `repo_map` | `repo_id`, `path` (`''` = overview line, `dir/` = folder, else a file), `line` (1-300 characters), `edited_by` (`people.id`; not NULL = written by the admin), `file_changed` (0/1), `updated_at`; primary key (`repo_id`, `path`). |
| `repo_map_updates` | `id`, `repo_id`, `created_at`, `trigger` (`added` / `auto` / `rebuild`), `files_new`, `files_changed`, `files_deleted`, `result` (`ok` / `error` / `limit`), `ai_calls`. |
| `assistant_notifications` | `id`, `person_id`, `kind` (`task_assigned` / `mentioned`), `source` (`slack` / `jira`), `ref`, `created_at`, `dismissed` (0/1); unique (`person_id`, `kind`, `ref`). |
| `assistant_seen` | `ref`, `person_id`, `created_at`; primary key (`ref`, `person_id`): a suggestion for a trigger message is made once per person. |

`linked_accounts.source` already allows `github`. The `audit_events.step` check also allows `github_sync`, `repo_map` and
`assistant` (the old values are kept).

## Accounts (S2-02)

Code: `server/app/accounts/` (`rules.py` pure rules, `store.py` database, `commands.py` command line). Commands run inside `server/`, only on the server:

```powershell
.venv/Scripts/python -m app.accounts create --username ali --name "Ali Kaya" [--role admin]
.venv/Scripts/python -m app.accounts set-password --username ali
.venv/Scripts/python -m app.accounts link-slack --username ali --slack-id U0CA5HH3M1V
.venv/Scripts/python -m app.accounts deactivate --username ali
.venv/Scripts/python -m app.accounts activate --username ali
.venv/Scripts/python -m app.accounts list
```

- The password is never a command line argument (it would stay in the shell history). `create` and `set-password` ask for it twice with hidden input. A password must be at least 12 and at most 128 characters (checked only when it is set, never at login). If it is too short or too long, or the two entries do not match, the command asks again; after 3 failed attempts it stops with exit code 2 and changes nothing.
- `--role` is `user` (default) or `admin`.
- `link-slack` links a Slack user id (`U…` or `W…`) with link method `admin`. The id must be in `slack_users` (load the seed or sync first) and must not be a bot. A Slack account linked to another person, or a person who already has a Slack account, gives an error (exit code 2); the table also blocks the first case.
- `set-password` and `deactivate` end all sessions of the person. `deactivate` never deletes the account; `activate` makes it active again (opens no session).
- `list` shows user name, name, role, active, whether a password is set and the Slack id; never the password hash.
- Exit codes: 0 ok, 1 system error (the database cannot be opened, old schema version), 2 user error or wrong usage. No output ever contains a password, a password hash or a session token.

## Slack sync and seed data (S1-04)

Code: `server/app/slack_connector/`. Commands run inside `server/`:

```powershell
.venv/Scripts/python -m app.slack_connector.sync [--days 30] [--from-scratch]
.venv/Scripts/python -m app.slack_connector.seed export [--file PATH] [--overwrite]
.venv/Scripts/python -m app.slack_connector.seed load [--file PATH]
```

Sync rules:

- The token is read only from `SLACK_BOT_TOKEN` in `.env`; it is never written to the screen, the audit log, an error message or the seed file.
- The status of channels is computed again on every run from the channel id with `ALLOWED_CHANNELS` and `BLOCKED_CHANNELS`. Right before a member or message request for a channel, the status is computed once more from the id; no request at all is made to Slack for an `excluded` or `blocked` channel.
- A renamed channel keeps its id, so it keeps its status; a new channel opened with an old name has a new id and starts as `excluded`.
- A channel no longer seen in the Slack channel list (archived, deleted, bot removed from a private channel) becomes `excluded` (or `blocked` if its id is on `BLOCKED_CHANNELS`); never `allowed`.
- The messages and memberships of every channel with status `excluded` or `blocked` are deleted; the channel row stays (the audit log may point to it).
- Before starting, the command checks the lists: a value in `BLOCKED_CHANNELS` that is not a channel id stops it (`ERROR: BLOCKED_CHANNELS takes channel IDs; invalid values: …`, exit code 2, nothing is fetched or written). A value in `ALLOWED_CHANNELS` that is not a channel id, an empty `ALLOWED_CHANNELS` and an id on both lists give a `WARNING:` line; the command goes on.
- If the bot is not in an allowed channel, no request is made for that channel and a `BOT_NOT_IN_CHANNEL` record is written.
- The member list of every allowed channel is renewed in one transaction: a membership row no longer in Slack is deleted, the `updated_at` of the others is renewed.
- **Deleted in Slack (S7-04):** after all pages of a channel were fetched and the secret filter succeeded, a stored message of that channel with `from_slack = 1`, a `ts` newer than the fetch's `oldest` and no longer returned as a plain message (deleted, a `tombstone`, emptied) is deleted; an empty history deletes all of them. A failed or incomplete fetch deletes nothing, and seed loaded messages (`from_slack = 0`) are never deleted. The summary line of the channel ends with `· N deleted`. A notification about a deleted message is no longer shown, and no "tell the reporter" message is suggested for it.
- Only people's plain messages are written: every message with a subtype (`subtype`) (joined the channel, bot message, channel renamed, reply sent from a thread to the channel, etc.), a message with no author or an empty text is skipped. The screen shows the number skipped per channel and the breakdown of reasons (e.g. `3 skipped: channel_join 3`); this breakdown is not written to the audit log.
- `sanitize.sanitize()` is called right before a message is written to the database (S3-05): it masks secrets with `mask_secrets` (`[REDACTED]`) and the per-kind counts go to `secret_counts`. Personal data and names are not masked here (only per request, in the gateway). If the filter fails on a message, nothing of that channel is written (`CHANNEL_FILTER_FAILED`). The sync summary and the audit row do not show these counts (`masked_count` of `slack_sync` stays 0, API contract 9).
- The same message (`channel_id` + `ts`) is not written twice; running the command again does not duplicate messages.
- If Slack says "too many requests" (HTTP 429), it waits for `Retry-After` (one wait is at most 120 seconds) and tries at most 5 times.
- `--days` default is 30 (minimum 1, maximum 365). The demo messages were written on 22 October 2026; to get them in a real sync after about 21 November, increase `--days` or use the seed.
- `--from-scratch`: before syncing, all `messages` and `channel_memberships` rows are deleted; the audit log and other tables stay. If the database file is deleted, the command also works on an empty file.

Seed data, default file `demo-data/slack-seed.json`:

- JSON, UTF-8, LF. Fields: `format` (`agentstack-slack-seed`), `version` (2), `channels` (`slack_id`, `name`, `is_private`), `slack_users` (`slack_id`, `display_name`, `real_name`, `is_bot`), `channel_memberships` (`channel_id`, `slack_user_id`), `messages` (`channel_id`, `ts`, `author_id`, `sent_at`, `clean_text`). The loader accepts only version 2.
- Only allowed channels, their memberships and messages, and the users these rows mention go in. The audit log, AI calls, people, linked accounts, `status`, `updated_at` and `is_suspicious` do not.
- Secret check (when writing and reading): the token used for syncing cannot appear in the file; every text matching the `xox?-`, `ghp_`, `AIza`, `AKIA` patterns must contain `EXAMPLE`. A file that fails the check is not written or loaded; the error message shows only the name of the pattern.
- `load` masks secrets the same way as sync (S3-05): the file may contain fake keys (the `.env` message of `#dev`), the database never keeps them; `secret_counts` is computed while loading (the file has no counts). If the filter fails, nothing is loaded (exit code 1). `export` writes the text as stored, so an export of a masked database has `[REDACTED]` and loses the counts when loaded again.
- `load` loads only into a database whose Slack tables are empty. The channel status is computed again from the channel id with the loader's `ALLOWED_CHANNELS` and `BLOCKED_CHANNELS` lists (the seed file has no status); memberships and messages of a channel that comes out `excluded` or `blocked` are not loaded. The same list checks as in sync apply (an invalid `BLOCKED_CHANNELS` value stops `load`, exit code 2, nothing is loaded).

Raw secret check (S3-05), the proof that the database keeps no secret:

```powershell
.venv/Scripts/python -m app.database.check_db [--db PATH]
```

- Scans every `messages.clean_text` (the only column with message text), every `masked_texts.masked_text` (S3-14) and every `suspicious_messages.masked_text` (S4-02) with the same secret rules as sync and load (`find_secrets` on the normalized text). Every finding counts, certain or suspicious.
- Opens the database read only; it never creates, changes or fixes anything. To fix a finding, delete the database and run `seed load` or sync again.
- Prints a first line (`Checked 25 messages, 1 masked text and 2 suspicious messages.`), `message <id>: <kind>`, `masked text <id>: <kind>` or `suspicious message <id>: <kind>` per finding and a last line (`0 raw secrets.`, or e.g. `2 raw secrets in 1 message.`, `2 raw secrets in 1 message and 1 masked text.`); never a value or any text.
- Exit codes: 0 no raw secret, 1 at least one, 2 the check could not run (no database file, schema version not the code's, a failing rule: `The secret check failed (<error type>).`, wrong usage). It never prints `0 raw secrets.` when the check did not run.

## Data selection (S1-05)

Code: `server/app/data_selection/`. The gateway's step 3 (`gateway.data_selection`) selects the messages that go to the AI like this:

- A channel name is recognized in the `#name` form and (S5-04) in the word form "`name` kanal / kanalı / kanalın / kanalını / kanalında / channel" (`dev kanalını özetle`). In `#name` the name goes on with letters, digits, `_` and `-` and stops at an apostrophe (`#dev'i`, `#yonetim'de` → `dev`, `yonetim`). Upper/lower case and Turkish letters do not matter (`#İK` = `ik`, `Yönetim kanalı` = `yonetim`). If more than one name appears, all are selected (first the `#` names, then the word-form ones).
- The word form knows only channels that are `allowed` at question time; an excluded, blocked or unknown name with "kanalı" is no target. Bare names without `#` or the word ("genel olarak…", "dev bir sorun", "yonetim hakkında") are not recognized either.
- A question with no target at all (no `#name`, no word form, no `@KEY`) reads nothing: the answer is `needs_target` (reason code `NO_TARGET`, step `data_selection`), the AI is not called. It used to go to all allowed channels.
- `#` expressions made only of digits ("PR #17", "#1 öncelik") are not channel names; they are ignored.
- The name in the question is turned into a channel row by the `name` in the table; the permission is checked from that row's id and status.
- If at least one of the names in the question is not in the database, belongs to more than one row (e.g. a stale old name), or is not `allowed` (e.g. `#ik`, `#bugs`), the request stops: the AI is not called, the answer status is `no_access`. Authorization (step 2) decides this first; data selection applies the same channel rule again as a second layer.
- At question time a channel is read only if it is `allowed` in the table **and** by the current `.env` lists (`ALLOWED_CHANNELS`, `BLOCKED_CHANNELS`); so a channel blocked or removed from the allow list in `.env` is not read even before the next sync or seed load. List warnings are written to the server log once per process.
- Only the channels of the authorization decision are read (see "Authorization chain"). If the question has no target, no channel is read (S5-04: `needs_target`).
- The query also always applies the `channels.status = 'allowed'` condition; a message of an `excluded` or `blocked` channel is never selected by any path.
- At most 50 messages (in total, not per channel) are selected: the newest 50 messages (by `ts`), sent to the AI from oldest to newest.
- Author name: `real_name`, otherwise `display_name`, otherwise `slack_id`. The `<@U…>` and `<#C…>` mentions in the text are turned into readable names only in the data sent to the AI (`@Ali Kaya`, `#yonetim`); `clean_text` does not change, other `<…>` forms stay as they are.
- If there are no messages in the selected channels, the AI is not called and the answer is "No messages were found for this question." If the `channels` table is completely empty, the server log says to run `seed load` or `sync` first.
- `sources` in the answer is the list of messages really sent to the AI, in the same order; its `id` is `<channel_id>:<ts>`, which is not sent to the AI (S2-05).

## Known limitations

- A message deleted in Slack is removed only inside the sync window (`--days`, automatic sync 30): an older one stays until `--from-scratch`. A message stored before schema 18 and already deleted in Slack before the first sync after the move was never marked `from_slack` and also stays until `--from-scratch`.
- If a channel's member list cannot be fetched, the channel's old memberships stay; how old they are can be seen from `updated_at`.
- `sanitize()` masks only what the secret rules (S3-09) find; until they are merged, `clean_text` is the text in Slack and `secret_counts` is `{}`.
- The seed file (version 2) has no `secret_counts`: a seed exported from a masked database loses the counts when loaded.
- The foreign key check works only on a connection opened with `connect()`; code that opens the database another way (`sqlite3.connect`) loses this check.
- The value list of `audit_events.step` (without `slack_sync`, `login`, `logout`) matches `gateway.STEPS` by hand; if a step is added to the gateway, the schema must be updated too (a test catches the difference).
- Thread replies, attachments and files are out of scope.
