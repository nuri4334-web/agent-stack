# Agent Stack

Security-first AI assistant for company data. It connects Slack, Jira and GitHub: people ask questions in one place, and an assistant suggests tasks, messages and code fixes that happen only after someone approves them.

Core principle: **even if the AI is tricked, nothing leaks.** Security comes from the architecture, not from the model behaving well.

> Status: proof of concept, shown in December 2026. Built for a single computer and used only with fake demo data.

## What it does

- **Ask** about a Slack channel (`#dev`), a Jira project (`@DEV`) or a repository (`repo:payments`). The answer comes with its sources.
- **Only what you may see.** Every question checks again whether you can open that channel, project or repository. If not, the AI is never called.
- **Secrets are masked first.** Known kinds of keys and passwords become `[REDACTED]` before anything is stored; names and personal details become labels and come back only on your screen.
- **Hidden instructions are held back.** A local detector removes messages that try to steer the AI.
- **Slack, Jira and GitHub tabs** to read, search and write without leaving the page.
- **An assistant** that tells you about new tasks and mentions, and suggests a code fix for a bug report.
- **Nothing is written without approval.** A Jira task, a Slack message or a pull request is first shown on a card. Code never goes straight to `main`.

What it does not do yet: network firewall rules, database encryption and HTTPS are left to the installation, and replies inside Slack threads are not read.

## Folders

| Folder | What is inside? |
|---|---|
| `server/` | Python (FastAPI) server: security gateway, Slack, Jira and GitHub connectors, assistant, approved actions, AI connection, filters, audit log, database (SQLite). |
| `web/` | React frontend: chat, Slack / Jira / GitHub tabs, assistant and security pages. It contains no keys. |
| `demo-data/` | Fake demo data: scenario document, secret catalog examples, seed data. Excluded from secret scanning. |
| `slack-manifest.yaml` | Ready definition of the Slack app: reads channels, sends approved messages. |

## Single path rule

Every request that goes to the AI passes through the security gateway. Only the gateway calls the AI connection; the frontend never reaches the AI directly.

## Setup (development)

1. Copy `.env.example` as `.env` and enter your own values. `.env` never goes into the repo.
   The channel lists (`ALLOWED_CHANNELS`, `BLOCKED_CHANNELS`) take Slack channel IDs, not names: see "Channel IDs" in [`server/README.md`](server/README.md).
2. Server setup and the demo: see [`server/README.md`](server/README.md). Frontend setup: see [`web/README.md`](web/README.md).

## Slack and Jira tabs

The **Slack** and **Jira** tabs (top menu) show what the signed-in person may ask about, so they do not have to open Slack or
Jira: channels and messages of the last 30 days (newest first, "Load older"), projects and tasks with their comments.
Secrets stay `[REDACTED]`; a message the detector found suspicious is shown with a "Suspicious" label and without links.
The tabs only read stored data (no AI call, no audit row). Writing (a Slack message, a new Jira task) goes through the same
`/api/ask` command and **approval card** as in the chat; the tabs never write by themselves. See `docs/api-contract.md` section 9o.

The **GitHub** tab (S6-27) sits next to them: the repositories the person may ask about with `repo:<name>` (the same rule as the
question), and for each one the repository map (a line per folder and file). A file opens with its line numbers, secrets masked. People with
write permission can press **Edit** and **Propose change**: after approval it becomes a pull request on a new branch. See `docs/api-contract.md` section 9q.

Each of the three tabs has a **search box** on top (S6-29): type at least 2 characters and press Search (or Enter) to find channels and messages, Jira tasks, or
repository file names and file lines. It searches only what the person may open in that tab (the tab's own rule), never a message, task or file the security
check held back, and shows the same masked text. Clear returns to the normal view. See `docs/api-contract.md` section 9r.

## End-to-end test

After setting up the Python server environment and running `npm install` in `web/`, install the headless browser once with `npx playwright install chromium` and run the full demo browser suite from `web/` with `npm run e2e`. Playwright automatically starts and stops both the Vite frontend and an isolated local server backed by `AI_PROVIDER=fake` and a temporary seeded SQLite database (deleted when the run finishes, without touching `.env`), verifies that every browser request stays on `localhost`, and writes failure traces and screenshots to `web/e2e-results/`.

## Security rules

- A real key, password or personal information never goes into the repo.
- Everyone uses their own Gemini key; keys are not shared.
- Every change that goes into the main branch is reviewed by someone else.
