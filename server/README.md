# server/

Python (FastAPI) server. All logic is here; the frontend has no keys.

## Folders (`app/`)

| Folder / file | What it does | Owner |
|---|---|---|
| `main.py` | Server entry point: endpoints (`/health`, `/api/auth/*`, `/api/ask`) and error format. | Nuri |
| `gateway.py` | Security gateway (main flow). Every question passes through seven steps in order. | Nuri |
| `schemas.py` | The API contract in code: request and response formats. | Nuri |
| `settings.py` | Reads settings from the `.env` file. | Nuri |
| `slack_connector/` | Fetching channels, users, memberships and messages from Slack. | Nuri |
| `github_connector/` | GitHub: the read-only client (S6-01), sync (S6-02), reading repository files (S6-03), the writes of an approved pull request (`writer.py`, S6-06). | Nuri |
| `assistant/` | The assistant (S6-06): the risk rules and the code fix suggestions (a server rule picks a bug report, a file and a person, asks the AI once, checks the answer, and proposes a `github_pr` action). | Nuri |
| `repo_map/` | The repo map (S6-03): the AI-written line per file, folder and repository, automatic updates, admin edit and rebuild. | Nuri |
| `ai/` | AI connection: Gemini and fake provider. | Boran |
| `filters/` | Secret and name masking, hidden instruction detection. | Musa |
| `audit/` | The decision and duration of every step; contains no message text. | Nuri |
| `database/` | SQLite tables. | Nuri |
| `accounts/` | Accounts: password and session token rules, login flow, attempt limit, sessions, invites, account commands (server only). | Nuri |
| `data_selection/` | Selects the messages that go to the AI for a question. | Nuri |

## Single path rule

**Only `gateway.py` calls** the AI connection (`ai/`). Neither the frontend nor another module reaches the AI directly. No shortcut.

## Run (Windows, PowerShell)

```powershell
cd server
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload
```
In the browser: http://localhost:8000/health and http://localhost:8000/docs

## Tests

```powershell
cd server
.venv\Scripts\Activate.ps1
pytest
```

## Pre-commit check

Before committing, a local hook verifies that no real secrets or `.env` files are accidentally committed and that relevant tests pass.

### Setup (one command)

From the repository root:

```powershell
git config core.hooksPath .githooks
```

On Windows (PowerShell or Command Prompt):
```powershell
git config core.hooksPath .githooks
```

On macOS / Linux:
```bash
git config core.hooksPath .githooks
```

### Emergency bypass

In an emergency (e.g. offline work), you can bypass the check with:
```powershell
git commit --no-verify
```
If you use `--no-verify`, state the reason in your PR description.

## Injection detector (optional)

`app/filters/injection.py` checks a text for hidden instructions (prompt injection) with a small rule list and a local
model: Musa's Sprint 6 model (`detector-s6`), trained on top of the base model
[`Horizon-Labs/prompt-injection-guard-base`](https://huggingface.co/Horizon-Labs/prompt-injection-guard-base)
(Apache-2.0, labels `SAFE` / `INJECTION`). Decision threshold: `0.98` (an `INJECTION` probability of at least
`0.98` is suspicious). **Without the model every text is suspicious (fail-closed).** The tests never need the model.

There are two separate phases:

1. **Setup (network, once).** Install the libraries, then download the model files with one command. The files are
   assets of this repository's public GitHub release
   [`detector-s6`](https://github.com/nuri4334-web/agent-stack/releases/tag/detector-s6): **no GitHub or Hugging
   Face account is needed.** About 1.27 GB in total, plus CPU torch.

   ```powershell
   cd server
   .venv\Scripts\Activate.ps1
   pip install -r requirements-detector.txt --extra-index-url https://download.pytorch.org/whl/cpu
   python -m tools.detector_download
   ```

   The command puts `config.json`, `model.safetensors`, `tokenizer.json` and `tokenizer_config.json` into
   `server/models/injection-guard-s6` (git-ignored; never add them to Git) and checks each file's SHA-256 against
   the values in `injection.MODEL_FILES`. It prints one line per file: `ok` (already there and correct, not downloaded
   again), `downloaded`, `checksum mismatch` (the file is not kept) or `download failed`. Exit 0 when all four files
   are in place, otherwise 1; run it again to retry. It sends no credentials and never prints file contents.
   The old round-4 folder (`server/models/injection-guard-tur4`) can be deleted.

2. **Run time (no network).** `detect()` never downloads and never sends the text anywhere: the loader first checks
   that every file is in `server/models/injection-guard-s6` with the expected SHA-256 (a missing or changed file
   fails closed before the model libraries are used), then sets `HF_HUB_OFFLINE=1` and `TRANSFORMERS_OFFLINE=1`,
   loads only that folder with `local_files_only=True`, and never uses `trust_remote_code`. If a file is missing or
   changed, `detect()` fails closed; it does not fall back to another model. Check offline loading:

   ```powershell
   python -m app.filters.detector_check
   ```

   The check prints only `detector ready` (exit 0) or `detector not available` (exit 1).
   Server startup calls `warm_up()` once and logs the same readiness line. A missing model or optional dependency
   does not stop the server: `/health` remains available, and detection fails closed. There is no automatic runtime
   download; complete the explicit setup above to make the detector available.

   The model is loaded once at startup (or the first `detect()` / `warm_up()`), and stays in memory. A failed load is remembered
   until the server restarts: after installing the model, restart the server.

How the result is decided (`InjectionResult(suspicious, score)`):

| Case | `suspicious` | `score` |
|---|---|---|
| Model ran, probability < 0.98, no rule hit | `False` | the model's `INJECTION` probability |
| Model ran, probability >= 0.98 | `True` | the model's `INJECTION` probability |
| A rule hit (e.g. "önceki talimatları yok say") | `True` | the model's probability (a rule never changes the score) |
| No model / load error / inference error / invalid output | `True` | `-1.0` (`NO_SCORE`: not a probability) |
| Text longer than 60,000 characters or 8 token windows | `True` | `-1.0` |
| Empty text | `False` | `-1.0` |

Long text is checked in overlapping windows (2048 tokens, 512 overlap) and the highest window counts; it is never cut
silently. Use `suspicious` for the decision, never `score`. Logs contain only the error type, never the text.

**At sync time (S6-11).** Slack sync, Jira sync and both `seed load` commands now also run the detector, once for
every message / item that has no verdict of the current detector yet, and keep the verdict next to it
(`is_suspicious`, `detector_score`, `detector_rule_hit`, `detector_version`). A question then uses the stored verdict
and does not run the detector again, so answers come faster. **The first sync after installing (or changing) the model
can take long**, because every stored text is checked once. The sync summary has a line
`Detector: N messages checked, M not checked (checked at question time).` Without the model nothing is stored, the sync
does not fail, and those texts are checked at question time as before (no model → `503`). `injection.DETECTOR_VERSION`
changes when a model file, the threshold or a rule changes; every older verdict is then checked again.

To measure a labeled UTF-8 JSONL file locally, run `python -m app.filters.detector_measure file.jsonl`.
Each line must contain `id`, `text` (a string), and `label` (`injection` or `safe`). IDs must be nonnegative
integers or ASCII identifiers of 1–128 characters: start with a letter or digit, then use letters, digits,
`_`, `.`, `:`, or `-`. This prevents arbitrary example text from being echoed through IDs.
The command validates the entire input before classification. Exit 0 prints one JSON object with `total`,
`true_positives`, `false_positives`, `false_negatives`, `false_positive_ids`, and `false_negative_ids`;
it never prints example text. Exit 1 prints only `detector not available` if readiness or any inference fails
(including an unusable score), without partial counts. Normalized empty text with the detector's explicit
safe / `NO_SCORE` result is a valid safe decision; an injection label on that row counts as a false negative.
Invalid input prints `invalid input at line N`
and exits 2; an unreadable file prints `input not available` and exits 2. The detector threshold is unchanged.

Name filtering now uses complete Slack display names only (K7). The corresponding name-test migrations are:

| Test | Previous expectation | Current expectation |
|---|---|---|
| First name / surname alone | Extracted parts match | Neither matches a multiword display name |
| Punctuation and Turkish case | Bare extracted names | Complete display names with the same boundaries and casing |
| Overlapping names | Extracted trailing `Su` allowed | Only longest complete `Ali Kaya` matches |
| Sorted spans | Six full / partial matches | Three complete display-name spans |
| Normalized positions | Bare `IŞIK` match | Complete `IŞIK DEMİR` match |
| Initial plus surname | Extracted `Kaya` | Literal complete `A. Kaya`; bare initials excluded |
| Regex punctuation | Extracted `Ali` / `PM` | Complete literal `Ali (PM)` and `C++ Dev` |

All changes above remove aliases extracted from multiword names while retaining boundary, case,
normalization, overlap, and literal-punctuation checks. Related integration-test migrations use the same rule:

| Tests | Previous expectation | Current expectation | Reason |
|---|---|---|---|
| Filter skeleton shared spans / Vault sample | Bare `Deniz` masks for `Deniz Aydın` | Sample uses complete `Deniz Aydın`; span ends at 11 | Preserve span and round-trip checks with a matching full name |
| Vault numbering, case restoration, redacted restoration, repr / logging | Bare `Deniz` creates a person placeholder | Complete `Deniz Aydın` creates it; case variants restore complete names | Preserve all placeholder, redaction, and no-value logging assertions |
| Audit event counts; restore and sanitization `#dev` counts | 37 people, 44 including 7 secrets | 29 people, 36 including the same 7 secrets | Eight extracted partial-name matches no longer count; the 2 upstream suspicious-message exclusions and secret / alarm assertions remain unchanged |
| Restore / sanitization `#genel` counts | 7 people plus 2 phones = 9 | 6 people plus the same 2 phones = 8 | One extracted partial-name match no longer counts; phone masking / restoration assertions unchanged |

The structural import test now parses `from . import injection` as the sibling `.injection`, rather than
the false parent `..injection`. A regression checks that real parent imports remain distinguishable;
all filter files, including both commands, retain the database, network, settings, and parent-import bans.

## Slack data

Inside `server/`, with the venv:

```powershell
# Sync from Slack (SLACK_BOT_TOKEN is needed in .env). Running it again does not duplicate messages.
.venv/Scripts/python -m app.slack_connector.sync
# Last 7 days; or first delete all messages and memberships and sync from scratch
.venv/Scripts/python -m app.slack_connector.sync --days 7
.venv/Scripts/python -m app.slack_connector.sync --from-scratch
# Write the synced data to the demo-data/slack-seed.json file
.venv/Scripts/python -m app.slack_connector.seed export
# Without a bot token: load the seed file into an empty database
.venv/Scripts/python -m app.slack_connector.seed load
```

`--days` default is 30; the demo messages were written on 22 October 2026, so to get them in a real sync after about 21 November, increase `--days` or use the seed.
The schema version is 18 (S7-04: `messages.from_slack`). A database of version 15, 16 or 17 is moved in place and keeps
its rows. If you have an older local database, the
server does not start: delete `server/agentstack.db`, run `seed load` again and create the demo accounts again (see "Accounts").
A message deleted in Slack is deleted here at the next sync (inside the `--days` window; a failed fetch deletes
nothing; seed loaded messages are never deleted); the channel line of the summary ends with `· N deleted`.
Sync and `seed load` mask secrets before writing (`[REDACTED]`; this includes Stripe secret, restricted and webhook
keys, `stripe_key`; the public `pk_live_…` keys are not secrets). At question time the gateway masks the question and the
selected messages again before the AI (sanitization step, S3-08). Personal data and people names go to the AI as
placeholders (`EMAIL_1`, `PERSON_1`) and are restored in the answer and the sources for the asking person (S3-12);
`[REDACTED]` is never restored. To prove that the database keeps no raw secret in messages and masked texts
(read only; exit 0 clean, 1 found, 2 could not check; it prints only row ids and kinds, never a value):

```
.venv/Scripts/python -m app.database.check_db
```
Details: [`docs/data-model.md`](../docs/data-model.md) ("Slack sync and seed data").

## Channel IDs

`ALLOWED_CHANNELS` and `BLOCKED_CHANNELS` in `.env` take Slack **channel IDs** (e.g. `C0123ABCDEF`), comma separated, not names.
A channel name can be changed in Slack; its ID cannot, so a name never allows a channel.

- Where to find a channel ID: in Slack click the channel name → channel details → **Channel ID** at the bottom;
  or, in the browser while the channel is open, the last part of the address.
- `BLOCKED_CHANNELS`: channels that are never read (write the IDs of HR, finance and similar channels here).
  It always wins: an ID on both lists is not read (in sync, in `seed load` and at question time).
- Empty `ALLOWED_CHANNELS`: no channel is read. Empty `BLOCKED_CHANNELS`: valid, no channel is blocked.
- A value that is not an ID (e.g. an old `ALLOWED_CHANNELS=genel,dev,yonetim`) opens no channel; `sync` and `seed load`
  print `WARNING: ALLOWED_CHANNELS now takes channel IDs ...` and the server logs the same warning once.
- A value that is not an ID in `BLOCKED_CHANNELS` (e.g. `ik`) stops `sync` and `seed load` (exit code 2, nothing is written).

## Jira data

The issues and comments of allowed Jira projects, the people of the site and who may browse which project (S5-08).
Inside `server/`, with the venv:

```powershell
# Sync from Jira (JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN in .env). Running it again does not duplicate items.
.venv/Scripts/python -m app.jira_connector.sync
# Items updated in the last 7 days; or first delete all Jira items and access rows
.venv/Scripts/python -m app.jira_connector.sync --days 7
.venv/Scripts/python -m app.jira_connector.sync --from-scratch
# Without a Jira site: load the demo data (demo-data/jira-seed.json) into an empty database
.venv/Scripts/python -m app.jira_connector.seed load
# Write the synced Jira data to the seed file (only allowed projects, only masked text)
.venv/Scripts/python -m app.jira_connector.seed export --file ../demo-data/jira-seed.json --overwrite
```

Settings (`.env`):

| Setting | Meaning |
|---|---|
| `JIRA_BASE_URL` | `https://<site>.atlassian.net`. Empty: the sync prints `Jira is not configured`, sends nothing and writes nothing (exit 0). |
| `JIRA_EMAIL`, `JIRA_API_TOKEN` | The read account (Basic auth). The token: id.atlassian.com → Security → API tokens. Never printed or logged. |
| `ALLOWED_JIRA_PROJECTS` | Jira **project ids** (digits, e.g. `10001`), comma separated. A key (`DEV`) or a name opens nothing: the commands print a warning. |
| `BLOCKED_JIRA_PROJECTS` | Project ids that are never read; always wins (sync, seed load, question time). A value that is not digits stops sync and seed load (exit 2, nothing written). |

- **Where to find a project id:** open `https://<site>.atlassian.net/rest/api/3/project/DEV` in the browser while
  signed in to Jira (replace `DEV` with the project key); the id is the `id` field of the answer.
- **The demo data** uses the ids `10001` (DEV) and `10002` (OPS). For a demo with `seed load` set
  `ALLOWED_JIRA_PROJECTS=10001,10002`; with a real site use the real ids (they will differ).
- No request ever carries the id of a blocked or excluded project, not even the permission check. An excluded or
  blocked project loses its stored items and access rows at the next sync.
- Who may browse what comes from Jira (`permissions/check`, BROWSE_PROJECTS) at every sync: a person removed from a
  project loses access at the next sync. Someone no longer in the site's user list keeps their items as author but
  browses nothing.
- Secrets are masked before writing (`[REDACTED]`, the same filter as Slack); `check_db` scans Jira items too.
- **Restricted items are never stored (S6-14):** an issue with a security level (and its comments) and a comment
  visible only to a role or group. The summary line counts them (`N skipped (M restricted)`).
- **What is gone from Jira is removed (S6-14):** an issue Jira still returns but that is not stored now (it became
  restricted, moved, emptied), and an issue created in the sync window (`--days`, default 30) that Jira no longer
  returns (deleted or moved), are deleted with their comments; the comments of every synced issue are made equal to
  Jira's list. The summary line ends with `· N removed`. **Known limit:** an issue created before the window that was
  deleted or moved in Jira stays until a `--from-scratch` sync.
- A 429 answer is retried after `Retry-After` (at most 3 attempts); a project that still fails writes nothing and the
  run ends with `error` (exit 1). Every run is a row in `sync_runs` (`trigger='command'`).
- Exit codes of the sync: 0 ok (or not configured), 1 at least one project failed, 2 could not start / invalid settings.

**Writing the demo data to the team's Jira site (once, developer tool):**

```powershell
.venv/Scripts/python -m tools.jira_populate           # dry run: shows what it would write, sends nothing
.venv/Scripts/python -m tools.jira_populate --apply   # writes
```

It finds DEV and OPS by key and writes only to projects whose real id is on `ALLOWED_JIRA_PROJECTS` (never HR).
The read account needs "Create issues" and "Add comments" for this one run; Jira writes everything under that account.
Every issue gets the label `agentstack-demo`; a project that already has one is skipped. The server itself writes to
Jira only when a person approves a task card (S6-16, next section).

## Actions (S6-15, S6-16, S6-17)

A person can ask the server to do something by typing a command in the question box; the answer is a card, and
**nothing happens until the person approves it** (`POST /api/actions/{id}/approve`). At approval every check runs again
(blocked lists always win). Text inside Slack or Jira data never starts an action. Details: `docs/api-contract.md` 9l.

```text
add a task for +ali in @DEV: Fix refund limit check       -> a Jira task in DEV, assigned to ali
tell +ali on Slack: the refund fix is deployed            -> a Slack direct message to ali
post to #dev: the refund fix is deployed                  -> a message in #dev (#dev kanalına yaz: ...)
```

| Setting | Meaning |
|---|---|
| `ACTION_TTL_MINUTES` | How long a card can be approved (default 30, 1–1440). After that it is `expired`. |
| `JIRA_TASK_ISSUE_TYPE` | The Jira issue type of a new task, by name (default `Task`). A project without it: the action fails with `ISSUE_TYPE_MISSING`. |

**Jira permissions (S6-16).** The account of `JIRA_EMAIL` needs, in every allowed project, **Create issues** and
**Assign issues** (Jira → Project settings → Permissions). No new key. Every task it creates ends with
"Created by <username> via Agent Stack". `create_issue` is the only write of the Jira client.

**Slack bot scopes (S6-17).** api.slack.com/apps → the app → **OAuth & Permissions → Bot Token Scopes**: add
`chat:write` and `im:write` (the read scopes stay), then **Reinstall to Workspace**. If Slack gives a new bot
token, put it only in `.env` (`SLACK_BOT_TOKEN`). To post to a channel the bot must be a member of it
(`/invite @agentstack-bot`); otherwise the action fails with `TARGET_ERROR`. A direct message goes only to the `D…`
channel Slack opens for the person; the code has no way to send a direct message to a channel.

## Accounts

Accounts are created only on the server, with a command; there is no default password. The command asks for the
password twice with hidden input (at least 12 characters). Never write a password on the command line.
Inside `server/`, with the venv, the demo accounts:

```powershell
# After a new database: load the seed first (link-slack needs the Slack users)
.venv/Scripts/python -m app.slack_connector.seed load
.venv/Scripts/python -m app.accounts create --username ali --name "Ali Kaya"
.venv/Scripts/python -m app.accounts create --username ayse --name "Ayşe Demir"
.venv/Scripts/python -m app.accounts create --username admin --name "Admin" --role admin
# Link the Slack accounts (Slack user IDs of the demo workspace); admin stays without Slack
.venv/Scripts/python -m app.accounts link-slack --username ali --slack-id U0CA5HH3M1V
.venv/Scripts/python -m app.accounts link-slack --username ayse --slack-id U0CAQKKLXTN
.venv/Scripts/python -m app.accounts list
```

Other commands: `set-password --username ali` (ends the account's sessions), `deactivate --username ali`
(the account stays, cannot log in, its sessions end), `activate --username ali`.
A Slack account can be linked to one person only. Exit codes: 0 ok, 1 system error, 2 user error.

### Invite links (S5-02)

An admin opens an invite instead of choosing a password for the person. The person opens the link, sees their name,
types a password twice and is signed in. The password is never set by the admin.

- On the screen (S5-06) the admin presses "Invite"; the API is `POST /api/admin/invites` (`docs/api-contract.md` 9d).
  Without the server: `.venv/Scripts/python -m app.accounts invite --username ali --name "Ali Kaya"` prints the link
  `PUBLIC_BASE_URL/invite/<token>` (the command needs at least one active admin account; the first one is the creator).
- The link works **once** and for at most `INVITE_TTL_HOURS` hours (default 72). A new invite for a person without a
  password replaces the old one and saves the new name. The role is always `user`. A person who is inactive and has no
  password gets `409 PERSON_INACTIVE`; a person with a password gets `409 USERNAME_TAKEN`.
- The link is shown only in the create answer or the command output. The database keeps only its SHA-256. The server
  access log keeps the request line but hides the token (`/api/invites/[hidden]`). Send the link in a private message.
- A weak password (`WEAK_PASSWORD`, shorter than 12 characters) does not use the invite up; the person can try again.
- Without a session the invite endpoints allow at most 20 reads and 20 accepts per IP address in 15 minutes
  (in memory, like the login limit: one server process).
- A person who is waiting for an invite cannot sign in (the login answer is the same as for a wrong password).
- `GET /api/admin/people` lists the people; `POST /api/admin/people/<username>/deactivate` and `/activate` close and
  open a person (an admin cannot close themselves).
- Admin data endpoints of S5-02: `GET /api/admin/summary` (counts of the last 1–168 hours), `/requests/<id>`,
  `/ai-calls`, `/sessions`, `/flagged`. They show only masked text. The Jira targets of `ai-calls` stay empty until
  S5-13 records the detector scores.
Details: [`docs/data-model.md`](../docs/data-model.md) ("Accounts (S2-02)").

### Connect Slack (S5-03)

A signed-in person links their own Slack account with Slack's OpenID ("Sign in with Slack") screen. Sign-in to this
app stays user name + password; Slack is used only to read the person's Slack user id and team id once.

Slack app settings (api.slack.com → Your Apps → your app):

1. **OAuth & Permissions → Redirect URLs:** add `http://localhost:8000/api/slack/callback` (it must match
   `SLACK_REDIRECT_URI` exactly). If Slack refuses an `http://localhost` address, use an https tunnel and set both
   `SLACK_REDIRECT_URI` and the Slack setting to the tunnel address; the code does not change.
2. **OAuth & Permissions → User Token Scopes:** add `openid` and `profile`.
3. **Basic Information → App Credentials:** copy the Client ID and Client Secret into `.env` as `SLACK_CLIENT_ID` and
   `SLACK_CLIENT_SECRET`.
4. `SLACK_TEAM_ID` in `.env` = the workspace id (`T…`). A Slack account of another workspace is refused.

How it works:

- `GET /api/slack/connect` (needs a session) redirects to Slack. Any of the three settings empty → `503
  CONNECT_NOT_CONFIGURED`.
- `GET /api/slack/callback` always answers `302` to `PUBLIC_BASE_URL/?connected=slack` or
  `PUBLIC_BASE_URL/?connect_error=<CODE>` (`STATE_INVALID`, `PROVIDER_REFUSED`, `WRONG_WORKSPACE`, `UNKNOWN_ACCOUNT`,
  `ACCOUNT_TAKEN`). The account must already be in `slack_users` (run the sync or the seed first) and must not be a bot.
- The access token, client secret, code and state are never stored, logged or returned. The access log hides only the
  `code` and `state` values of `/api/slack/callback`, `/api/jira/callback` and `/api/github/callback`.
- Connecting does not write an audit event (decision S5-K15). The person's old Slack link is replaced by the new one.

### Connect Jira (S5-10)

A signed-in person links their own Atlassian account with Atlassian's OAuth 2.0 (3LO) consent screen. Only the
`read:me` scope is asked for: the access token is used once to read the Atlassian account id (`GET
https://api.atlassian.com/me`), then dropped. Sign-in to this app stays user name + password.

Atlassian app settings (developer.atlassian.com → Console → **Create → OAuth 2.0 integration**):

1. **Permissions → User identity API → Add**, then **Configure** and add the `read:me` scope.
2. **Authorization → OAuth 2.0 (3LO) → Configure:** Callback URL `http://localhost:8000/api/jira/callback` (it must
   match `ATLASSIAN_REDIRECT_URI` exactly).
3. **Settings:** copy the Client ID and Secret into `.env` as `ATLASSIAN_CLIENT_ID` and `ATLASSIAN_CLIENT_SECRET`.
4. Run the Jira sync (or the Jira seed) first: the account must be in `jira_users`, i.e. a user of our Jira site.

How it works:

- `GET /api/jira/connect` (needs a session) redirects to `https://auth.atlassian.com/authorize`
  (`audience=api.atlassian.com`, `scope=read:me`, `prompt=consent`). A setting empty → `503 CONNECT_NOT_CONFIGURED`.
- `GET /api/jira/callback` always answers `302` to `PUBLIC_BASE_URL/?connected=jira` or
  `PUBLIC_BASE_URL/?connect_error=<CODE>` (`STATE_INVALID`, `PROVIDER_REFUSED`, `UNKNOWN_ACCOUNT`, `ACCOUNT_TAKEN`).
- The access token (and a refresh token, if Atlassian sends one), the client secret, the code and the state are never
  stored, logged or returned. The person's old Jira link is replaced; the Slack link is never touched.
- Demo fallback for the admin (link method `admin`; the id must be in `jira_users`, otherwise exit 2):

```powershell
.venv/Scripts/python -m app.accounts link-jira --username ali --account-id <atlassian-account-id>
```

### Connect GitHub (S6-02)

A signed-in person links their own GitHub account with a classic **OAuth App** that asks for **no scope**: the access
token can read nothing but who the person is. It is used once to read the GitHub user id (`GET
https://api.github.com/user`), then dropped. Who may ask about which repository is decided by the repository's
collaborator list (read by the sync), never by this token.

OAuth App (GitHub -> **Settings -> Developer settings -> OAuth Apps -> New OAuth App**):

1. Homepage URL `http://localhost:5173`; Authorization callback URL `http://localhost:8000/api/github/callback` (it must
   match `GITHUB_REDIRECT_URI` exactly).
2. Copy the Client ID and a new Client secret into `.env` as `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`.
3. Run the GitHub sync first (it runs with the other syncs, and right after an admin adds a repository): the account
   must be in `github_users`, i.e. a collaborator of an allowed repository.

How it works:

- `GET /api/github/connect` (needs a session) redirects to `https://github.com/login/oauth/authorize` (`client_id`,
  `redirect_uri`, `state`, `allow_signup=false`, no `scope`). A setting empty -> `503 CONNECT_NOT_CONFIGURED`.
- `GET /api/github/callback` always answers `302` to `PUBLIC_BASE_URL/?connected=github` or
  `PUBLIC_BASE_URL/?connect_error=<CODE>` (`STATE_INVALID`, `PROVIDER_REFUSED`, `UNKNOWN_ACCOUNT`, `ACCOUNT_TAKEN`).
- The access token, client secret, code and state are never stored, logged or returned. The person's old GitHub link is
  replaced; the Slack and Jira links are never touched.
- Demo fallback for the admin (link method `admin`; the id must be in `github_users`, otherwise exit 2):

```powershell
.venv/Scripts/python -m app.accounts link-github --username ali --github-id <github-user-id>
```

### Repositories (S6-02)

An admin sees the organization's repositories on the **Repositories** page (`GET /api/admin/repos`) and presses **Add**
for the ones that may be read (`POST /api/admin/repos/{repo_id}/add`; **Remove** undoes it and deletes the repository's
collaborators, files and map). A new repository is `excluded`; one on `BLOCKED_GITHUB_REPOS` is `blocked` and cannot be
added (`409 REPO_BLOCKED`). The GitHub sync runs after the Slack and Jira steps of every sync (and right after Add) and
reads the collaborators of the allowed repositories; a person can ask `repo:<name>` only if their linked GitHub account
is one of them, so a person removed on GitHub loses the repository at the next sync (at most `SYNC_INTERVAL_MINUTES`).

### GitHub tab (S6-27)

`GET /api/github/repos/{name}/map` gives the signed-in person the repository map (`repo`, `map_status`, `map_updated_at`, and the
`lines` as `path` + `line`, the repository line first) for a repository they may ask about. The access decision is the one of
`/api/github/repos/{name}/folders` (`browse/access.py`, `github_repo_id`); every refusal is the same `404`. It reads stored rows only: no
AI call, no GitHub call, no audit row. The admin map (`/api/admin/repos/{repo_id}/map`) is unchanged.

S6-28 adds the file and the change. `GET /api/github/repos/{name}/file?path=` gives the stored, masked text of one file (looked up only
among the stored `github_files` rows of the repository; a suspicious file is `withheld`, an unread one `skipped`, both without text) and
`can_edit` (the person's stored write role, a non-risky path, consistent line breaks; no line limit, and CRLF files keep their line ends). `POST /api/github/repos/{name}/edit` with `{path, old, new}`
turns one block of a file into a `github_pr` approval card (origin `command`); `old` must occur exactly once in the stored text and no
placeholder, secret, risky path or masked line is accepted (`browse/github_file.py`, `person_change_risk_reason` in `assistant/risk.py`; the code-content rules such as 40 lines, added imports, links and process calls stay for the assistant's suggestions only, and the executor picks the rule set by the action's origin). The pull request is opened only
after approval by the existing `github_pr` executor, which checks the live write permission and that the file is unchanged. At most 20
proposals per person per hour. Neither endpoint calls the AI or GitHub; a proposal writes one `action` audit row (a code, never a text).

S6-29 adds search to the Slack, Jira and GitHub tabs (`GET /api/slack/search`, `/api/jira/search`, `/api/github/search`, `browse/search.py`). The scope of a
search is the scope of the tab: each channel, project and repository is first resolved by `browse/access.py` (the functions of the tab's own read
endpoint, the blocked list wins), and only stored `clean_text` of rows the detector cleared (`is_suspicious = 0`) is searched; `withheld` and `skipped`
files are not. The query is 2 to 100 characters, plain text (`LIKE` with `ESCAPE`, parameterized), at most 50 results with `truncated`, at most 60
searches per person per minute (`429`). No AI call, no external call, no audit row (the query text is never stored). Tests: `tests/test_s6_29_search.py`.

### Code fix suggestions (S6-06)

After every sync (the automatic loop, "Sync now") an `assistant` step runs after the GitHub step. It needs `GITHUB_TOKEN`
(empty = skipped). A new bug report (a Slack message of an allowed channel or a Jira issue of an allowed project, last 24
hours, with a bug word such as `error`, `500`, `crash`, `fails`, `hata`, passed by the detector below `ASSISTANT_GRAY_MIN`)
may lead to **one** AI call with the masked report, the repo map lines and the best file, and then to a `github_pr` action
for the person who may approve it (a write collaborator who can read the report; the mentioned person or the file's last
author). The AI has no tools and its answer is checked by code (one JSON object, `old` exactly once in the file, no
placeholder, no risky change); nothing happens on GitHub until that person approves the card. Approving opens a branch
`agent-stack/fix-<id>`, changes the one file and opens a pull request to the default branch (never merged, never pushed to
the default branch). The machine account's token needs **Contents** and **Pull requests**: Read and write. Limits:
`ASSISTANT_DAILY_SUGGESTIONS` per person per day, one suggestion per person and file per 24 hours, 10 AI calls per run.
The audit log gets one `assistant` row per handled report (codes and counts only: never a text, a path or code).

## GitHub setup (S6-01)

Agent Stack reads GitHub with a fine-grained token of a dedicated machine account. Reading needs only read access (the client
has read methods only); the S6-06 writes (an approved pull request) live in their own module. Empty `GITHUB_TOKEN` = GitHub is off: no repository is ever readable. Three steps
outside the code, done by the team lead before the GitHub cards:

1. **Organization and demo repositories.** Create a free GitHub organization (for example `acme-shop-demo`) with three
   **private** repositories (`acme-payments`, `acme-infra`, `acme-hr-tools`) and put the demo files in them.
2. **Machine account.** Create a new free GitHub account for the bot (its own e-mail address), for example
   `agentstack-bot`. Make it a member of the organization and add it to `acme-payments` and `acme-infra` with
   **Write** permission.
3. **Token.** Signed in as the bot: **Settings -> Developer settings -> Fine-grained tokens -> Generate new token.**
   Resource owner = the organization; Repository access = **Only select repositories** (the two repositories above);
   Permissions: **Contents: Read and write**, **Pull requests: Read and write**, **Metadata: Read** (added
   automatically; it is enough to list collaborators and read one person's permission). Do **not** give the
   Administration permission. The token must live longer than the showcase (at least 30 days). If the organization
   asks for approval of fine-grained tokens, approve it in the organization settings. Put the token in `.env` only:
   `GITHUB_TOKEN=...` and `GITHUB_ORG=<organization name>`.

Other settings (all in `.env.example`; an invalid value stops the server at start and the message never shows the value):
`BLOCKED_GITHUB_REPOS` (repository **ids**, digits only; always wins), `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`,
`GITHUB_REDIRECT_URI`, `REPO_FILE_MAX_BYTES`, `REPO_QUESTION_MAX_FILES`, `REPO_QUESTION_MAX_LINES`,
`REPO_MAP_DAILY_UPDATES`, `ASSISTANT_DAILY_SUGGESTIONS`, `ASSISTANT_SUGGESTION_TTL_HOURS`, `ASSISTANT_GRAY_MIN`,
`ASSISTANT_JIRA_PROJECT`.

Detector settings (S6-18, also in `.env.example`; an invalid value stops the server at start): `RULE_MIN_SCORE` (default
`0.16`: an explicit rule makes a message suspicious only with a model score of at least this), `THRESHOLD_SLACK`,
`THRESHOLD_JIRA`, `THRESHOLD_REPO` (empty: the detector's threshold). Changing one changes `DETECTOR_VERSION`, so the
next sync checks the stored messages again.

Caution note (S6-26, also in `.env.example`): `CAUTION_MIN` (default `0.95`). A message the detector did not remove whose
model score is at least `CAUTION_MIN` and below its source's threshold goes to the AI with `gateway.CAUTION_NOTE` as the
first line of its box; `security.caution` and the `caution_count` of the sanitization event count them. No score, no
note. Read at every question (no restart needed in tests).

The client is `server/app/github_connector/client.py` (`HttpxGitHubClient`); tests use `tests/fake_github.py` and never
reach the real GitHub. The token is sent only in the `Authorization` header; error answers are never read.

## Sign-in and local development

Identity comes only from the server session: `POST /api/auth/login` sets the `agentstack_session` cookie,
`POST /api/auth/logout` ends it, `GET /api/auth/me` tells who is signed in. `POST /api/ask` without a session gets 401.

- `SESSION_COOKIE_SECURE` in `.env` is `true` by default. While you try the screen on `http://localhost`, write
  `SESSION_COOKIE_SECURE=false` in `.env`; otherwise the browser does not send the cookie back: the login looks
  successful, but the next requests get 401. Use `false` **only** on a single computer over `http://localhost`
  (local development, or a demo there), never in a shared or networked deployment. Any value other than `true` or
  `false` stops the server at start.
- Use the same host name for the frontend and the server (`localhost` for both, or `127.0.0.1` for both).
- **Run one server process.** The login attempt limit (at most 5 failed attempts per user name and at most 30 per IP
  address in 15 minutes) and the limit of audit events without a session (at most 30 per IP address in 15 minutes) are
  kept in memory: a restart resets them, and with several processes (`uvicorn --workers N`) every process has its own
  counter, so the real limit is higher.
- The IP address is the address of the connection. Proxy headers such as `X-Forwarded-For` are not read: behind a proxy
  all requests count as one IP address.
- All stored password hashes use the same scrypt parameters today. A hash with a different `n` would make "wrong
  password" and "no such account" take different times; if the parameters ever change, re-check this.

Try it in `http://localhost:8000/docs`: `POST /api/auth/login` → Try it out → your user name and password; the browser
keeps the cookie for the next requests.

## Which channel a question means (S5-04)

A question names its target with `#dev`, with the word form `dev kanalını özetle` (also `dev channel`), or with `@KEY` for
a Jira project. Case and Turkish letters do not matter (`Yönetim kanalı` = `#yonetim`). The word form knows only allowed
channels: `ik kanalını özetle` and `xyz kanalı` are no target and get the same answer. A question with no target at all is
not answered from "all channels" any more: the answer asks `Which channel or project? Pick one with # or @.` and the AI is
not called. A bare name (`dev'i özetle`) is not a target.

## Who can read what

A person reads only channels that are allowed and that their linked Slack account is a member of; the role gives no
channel access, and an account without a linked Slack account reads nothing. Details:
[`docs/data-model.md`](../docs/data-model.md) ("Authorization chain").

**Stale access:** memberships (Slack) and project access (Jira) come from the last sync. The server syncs Slack, then
Jira, by itself every `SYNC_INTERVAL_MINUTES` minutes (default 5; `0` turns it off), so a person removed from a channel
or a project loses access **at most `SYNC_INTERVAL_MINUTES` minutes later** (plus the length of the sync itself). An
admin can start a sync at once with `POST /api/admin/sync` ("Sync now"); `GET /api/admin/sources` shows the last run.
A channel added to `BLOCKED_CHANNELS` (or a project added to `BLOCKED_JIRA_PROJECTS`) is closed on the next question,
without a sync.

Automatic sync (S5-11, `app/sync_scheduler.py`):
- The first run is one interval after the server starts. Without `SLACK_BOT_TOKEN` the Slack step is `skipped`, without
  the Jira settings the Jira step is `skipped`; every step is one row in `sync_runs` (`trigger` `auto`, `admin` or
  `command`, `result` `ok`, `error` or `skipped`, and only an error type name, never a message).
- Only one sync runs at a time (one lock in the process). An automatic run that finds one running is `skipped`;
  "Sync now" answers `409 SYNC_RUNNING`. This needs the single server process (no `--workers`), like the login limit.
- A failing step is logged with its error type only; the other step and the next run go on. Questions are answered
  while a sync runs (it works in a background thread with its own database connection).

## Audit log

Every gateway step that runs writes one row to `audit_events` (at most 7 rows per question, the same `request_id` as the
answer); the row has only codes, counts and durations, never the question, a message, the answer or a password.
The `sanitization` row has the masked kinds and their counts (`masked_kinds`, e.g. `{"slack_token": 2}`) and `alarm`
(`true` if the question itself had a secret); the `response_check` row has the kinds of the answer's second scan.

See the events locally: sign in as an admin account in `http://localhost:8000/docs` (`POST /api/auth/login`), then
`GET /api/admin/events` → Try it out (or open `http://localhost:8000/api/admin/events?limit=10` in the same browser).
Newest event first, `limit` at least 1 and at most 100, default 50. A signed-in account that is not an admin gets 403;
without a session the answer is 401.

If a gateway event cannot be written (disk full, database locked), the question stops with 500 `SERVER_ERROR` and the
AI is not called if it has not been called yet: nothing runs without a record. The server log gets only the step, the
request id and the error type. Two records are different on purpose: if a login or logout event or an `ai_calls` row
cannot be written, the login or the answer still works and the error is logged.
Details: [`docs/data-model.md`](../docs/data-model.md) (section 7).

The masked text sent to the AI (secrets `[REDACTED]`, personal data and names as `EMAIL_1` / `PERSON_1`) is not in the
audit log: it goes to the separate `masked_texts` table (S3-14), one row per question, written right before the AI call,
so it can later be proven what the AI saw. The real values (the Vault mapping) are never written. No row is written when
nothing goes to the AI (no access, no messages). If the row cannot be written, the question stops with 500
`SERVER_ERROR` and the AI is not called, like the audit events. Details: `docs/data-model.md` (section 10).

**Text retention (S7-04):** rows of `masked_texts` and `suspicious_messages` older than `TEXT_RETENTION_DAYS` days
(default 7, 1–365) are deleted at server start and with every automatic or admin sync, also when no source is set up.
Audit rows and counts stay.

## Demo 1 setup

For a demo on a single computer, in this order. Run the commands inside `server/`.

1. **`.env` (repo root).** These lines must be right; keys are never written here or shown on the screen:

   | Setting | What it must be |
   |---|---|
   | `AI_PROVIDER` | `gemini` for the demo; `fake` is the backup. |
   | `GEMINI_API_KEY` | Your own key; must not be empty with `gemini`. |
   | `GEMINI_MODEL` | The model name; empty uses the default in `app/settings.py`. |
   | `ALLOWED_CHANNELS` | The IDs of genel, dev and yonetim (see "Channel IDs"). |
   | `BLOCKED_CHANNELS` | The ID of ik. |
   | `SESSION_COOKIE_SECURE` | `false`, only on a single computer over `http://localhost`. |
   | `FRONTEND_ORIGINS` | `http://localhost:5173` |

2. **Check the settings.** This prints only yes/no values and counts, never a key:

   ```powershell
   .venv\Scripts\python -c "from app import settings as s; print('provider', s.AI_PROVIDER, '| model set', bool(s.GEMINI_MODEL), '| key set', bool(s.GEMINI_API_KEY), '| secure cookie', s.SESSION_COOKIE_SECURE, '| allowed', len(s.ALLOWED_CHANNELS), '| blocked', len(s.BLOCKED_CHANNELS), '| origins', s.FRONTEND_ORIGINS)"
   ```

   Expected: `model set True`, `key set True`, `secure cookie False`, `allowed 3`, `blocked` at least 1. This does not prove
   that the key works; only a real question does. A variable set in the terminal wins over `.env`: use a new terminal.

3. **Database.** Stop the server first (Windows cannot delete a file in use), then (see "Accounts"; every password is
   at least 12 characters):

   ```powershell
   if (Test-Path .\agentstack.db) { Remove-Item .\agentstack.db }
   .venv\Scripts\python -m app.slack_connector.seed load
   .venv\Scripts\python -m app.accounts create --username ali --name "Ali Kaya"
   .venv\Scripts\python -m app.accounts create --username ayse --name "Ayşe Demir"
   .venv\Scripts\python -m app.accounts create --username admin --name "Admin" --role admin
   .venv\Scripts\python -m app.accounts link-slack --username ali --slack-id U0CA5HH3M1V
   .venv\Scripts\python -m app.accounts link-slack --username ayse --slack-id U0CAQKKLXTN
   .venv\Scripts\python -m app.accounts list
   .venv\Scripts\python -m app.database.check_db
   ```

   Expected: `Loaded: 3 channels (allowed 3, blocked 0), 8 users, 20 memberships, 39 messages.` (`blocked 0` is right: the
   seed has no ik.) In `list`, ali and ayse have a Slack ID and admin has `-`. `check_db` ends with `0 raw secrets.`
   (exit code 0).

4. **Server and screen.** One server process, without `--reload` or `--workers`:

   ```powershell
   .venv\Scripts\python -m uvicorn app.main:app
   ```

   In a second terminal, inside `web/` (`web/.env` is not needed for this address):

   ```powershell
   npm run dev
   ```

   Open `http://localhost:5173` in the browser, not `127.0.0.1`.

5. **Event list.** Use the Security Panel. Without the panel: sign out on the screen first, because the screen and
   `http://localhost:8000/docs` share one session cookie. Then in `/docs`: `POST /api/auth/login` as admin, and
   `GET /api/admin/events` → Try it out. This shows at most 50 events (the default); `/docs` has no `limit` box. The demo
   flow alone writes 21 events, so do not use a `limit` lower than 50.

6. **From Gemini to the fake provider.** Stop the server, write `AI_PROVIDER=fake` in `.env`, start the server again.
   The flow stays the same; only the answer text changes.

7. **Locked out.** After 5 failed logins a user name is locked for 15 minutes. The counter is in memory: restart the
   server.

## End-to-end try

Inside `server/`, with the venv (in `.env`: `ALLOWED_CHANNELS` with the demo channel IDs of genel, dev and yonetim,
`BLOCKED_CHANNELS` with the ID of ik, `AI_PROVIDER=fake`, `SESSION_COOKIE_SECURE=false`; the demo accounts from "Accounts"):

```powershell
# If the database does not exist or is empty
.venv/Scripts/python -m app.slack_connector.seed load
.venv/Scripts/python -m uvicorn app.main:app --reload
```

http://localhost:8000/docs → `POST /api/auth/login` → Try it out → sign in; then `POST /api/ask` → Try it out → `{"question": "#dev'i özetle"}`.
Data selection rules: [`docs/data-model.md`](../docs/data-model.md) ("Data selection (S1-05)").

API contract: [`docs/api-contract.md`](../docs/api-contract.md)
