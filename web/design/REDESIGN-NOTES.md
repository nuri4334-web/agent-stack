# S6-30 redesign notes (for the next coders: Slack/Jira, then GitHub/Security)

Written by K-A (phases 1-2). Everything here lives in `web/src`. Rules of the card still apply: only `web/`, keep every
`data-testid` and behaviour, English UI text, no new dependency, no hard-coded colors, no raw HTML (plain text only).

## Files

| File | What it is |
|---|---|
| `src/theme.css` | All colors. New in S6-30: layout sizes, `--surface-*`, `--border-*`, `--shadow-card/pop`, `--lime-soft`, `--lime-ring`, `--brand-slack/jira/github`, `--mascot-*`, `--avatar-a..d-bg/text`. Each new token exists in the light block AND both dark blocks (system dark and `data-theme='dark'`). |
| `src/redesign.css` | Shared look: top bar, page shell, side menu, stat card, pill, table, search box, avatar, mascot, Chat. Loaded after `index.css` (see `main.jsx`, `preview.jsx`). |
| `src/redesign-auth.css` | Login and Invite only. |
| `src/redesignTexts.js` | New UI texts (`TOPBAR_TEXTS`, `CHAT_TEXTS`, `AUTH_TEXTS`). Put the texts of your screens in a NEW constant here or in your own module, never in `uiTexts.js`, `BROWSE_TEXTS`, `GITHUB_TEXTS`, `SEARCH_TEXTS` (exact-value tests). |
| `src/Icon.jsx` | Inline SVG icons (24 px grid, `currentColor`). Added: `bell plus chevronDown chevronUp chevronLeft arrowUp arrowLeft arrowRight arrowUpRight menu folder file repo database layers grid list filter mail edit copy github jira slackMark sourceCode`. Add more there; no icon library. |
| `src/components/Mascot.jsx` | Original robot. `<Mascot pose="wave|shield|celebrate" size={170} backdrop title? />`. Decorative unless `title` is given. Use `wave` for greetings and empty states. |
| `src/components/PageShell.jsx` | Layout: `<PageShell sidebar aside sidebarLabel asideLabel>main</PageShell>`. |
| `src/ui/index.jsx` | `ProviderIcon`, `StatCard`, `StatusPill`, `DataTable`, `SearchBox`, `SideMenuGroup`, `InitialAvatar`. |
| `src/components/SourcesMenu.jsx` | Chat "Sources" menu (an example of `SideMenuGroup` + `ProviderIcon`). |
| `src/components/TopBar.jsx` | New top bar (bell, user menu). |
| `src/components/AuthShell.jsx`, `PasswordField.jsx` | Login / Invite layout and password field with show/hide. |
| `src/useAssistantBell.js` | State shared by the bell and the assistant panel. |
| `src/chatSources.js` | Pure helpers of the Chat screen (suggestions, `appendRepoToken`, ...). |

Existing pieces still in use (restyled by CSS, same API): `Card`, `Button`, `Badge`, `Avatar`, `Banner`, `ErrorBox`,
`EmptyState`, `Spinner`, `Input`, `StatTile`, `SideNav` (Security menu).

## Tokens (quick list)

- Page: `--canvas` (page), `--surface-card` (card), `--surface-field` (inputs), `--surface-soft` (quiet fill), `--surface-hover`.
- Lines and depth: `--border-soft`, `--border-strong`, `--shadow-card`, `--shadow-pop` (menus/drawers).
- Brand: `--lime` (primary, `--on-lime` text on it), `--lime-soft` (active/hover tint), `--lime-ring` (focus glow), `--forest`, `--forest-bg`.
- Text: `--ink` (headings), `--text`, `--muted`. Status: `--ok/--warn/--stop/--info` with `-soft` and `-text` variants.
- Provider tints: `--brand-slack`, `--brand-jira`, `--brand-github` (use via `<ProviderIcon>`).
- Avatars: `--avatar-a..d-bg/-text` (use `<InitialAvatar name>`; the tone comes from the name).
- Sizes: `--topbar-height` 68px, `--sidebar-width` 260px, `--aside-width` 320px, radius `--radius-card-lg` 16px, spacing `--space-1..4` (8/16/24/32).

## Page layout

`App.jsx` already gives the signed-in Chat page the wide container (`container-wide`, max 1440 px). **Slack, Jira, GitHub
still use the old narrow container.** When you convert a screen, extend `isChatShell` in `App.jsx` (it is the
"wide shell page" flag; keep the file under 200 lines) so your page also gets `container-wide`, then render:

```jsx
<PageShell
  sidebar={<> ...side menu... </>}          // ~260 px card; becomes a drawer under 900 px
  aside={<> ...right panel... </>}          // ~320 px card; becomes a drawer under 1100 px
  sidebarLabel="Channels" asideLabel="Assistant"   // names of the drawer buttons
>
  ...main column...
</PageShell>
```

The drawer buttons are rendered at the top of the main column on narrow screens only. Drawers close with Escape or a
tap on the backdrop. The side and right cards are sticky on wide screens.

## Building blocks, by screen

- **Side menu** (Slack channels, Jira projects/views, GitHub repos, Security groups): `SideMenuGroup` with
  `items: [{ id, label, leading?, icon?, count?, active, onSelect, attrs? }]`. `attrs` carries `data-testid` etc. The active item
  is the lime-soft pill. Put a `SearchBox` above it for the filter box. Security keeps `SideNav` (same look through CSS;
  convert it to `SideMenuGroup` groups if you want the exact grouped menu).
- **Stat cards** (Jira, Security Overview): `<StatCard icon="layers" label="Loaded tasks" value={n} hint="loaded so far" tone="lime|info|warn|stop|violet" />`.
  Say in `hint` what the number counts (the card requires "loaded" to be visible for filtered counts).
- **Status label**: `<StatusPill tone="ok|warn|stop|info|neutral|lime" icon?>To Do</StatusPill>` (Jira status, GitHub "Security check").
- **Tables** (Jira list, Security tables): `<DataTable columns rows rowKey onRowClick? empty? caption? />`; cell content comes from `render(row)` (plain text only). Wide tables scroll sideways inside the card.
- **Initial avatars** (Slack messages, Jira assignee): `<InitialAvatar name size="sm|md|lg" />`.
- **Search box style**: `<SearchBox label=... value onChange />` is the plain style. `TabSearch.jsx` keeps its own logic and API; restyle its markup with the same classes (`search-box`, tokens) without touching its behaviour.
- **Cards**: `Card` (white, 1 px `--border-soft`, 16 px radius, no heavy shadow). A raised look: add `box-shadow: var(--shadow-card)` in your CSS.
- **Empty / error / loading**: keep `EmptyState`, `ErrorBox`, `Spinner` (restyled: dashed soft panel). For a friendly empty state add `<Mascot pose="wave" size={120} />` inside `EmptyState` children.
- **Right panel cards**: a normal `Card` or a plain `div` with `.card` inside `aside`. The ActionCard (approval) stays as is.
- **Buttons**: `Button variant="primary"` (lime pill) or `"ghost"`. Icons via `icon="plus"` etc.
- **Provider mark**: `<ProviderIcon provider="slack|jira|github" size={20} />`.

## Top bar and the assistant

- Nav: Chat / Slack / Jira / GitHub (+ Security for admins). Active = lime pill, with the same `data-testid`s as before.
- The bell (`data-testid="topbar-bell"`) and the floating robot open the SAME assistant panel and show the SAME count;
  the state lives in `useAssistantBell` (created in `App`, passed as `bell` to `TopBar` and `Assistant`). `Assistant` still owns
  the feed, the notifications and the ActionCards. The panel sits under the top bar. If you add an "Assistant" card to a
  right panel, reuse `ActionCard`; do not fetch the feed a second time.

## Chat (done) - what to copy

- A click in "Sources" only puts text in the question box (`putInQuestionBox`); a ready-made question fills the box and never sends.
- `Chat` -> "Ask this channel" / "Ask the repo" cards on Slack and GitHub should send the person to Chat with the text
  filled in, through `onAskQuestion` of `App` (`handleAskQuestion`, the same path the robot uses: it sets `questionRequest`, never sends).
  The tab pages do not get that prop yet: thread it from `App` (one prop) when you build those cards.

## Texts and tests

- Old tests were not changed in phases 1-2. Run `npm test` often; the S5/S6 tests scan sources for color literals, `App.jsx`
  length (< 200 lines), `dangerouslySetInnerHTML`, the Chat heading text "Ask about your team's Slack and Jira" (kept as the visually hidden `h1`)
  and "How your question is protected" (kept below the Chat).
- New tests: `tests/s6_30_phase1.test.js`, `tests/s6_30_phase2.test.js`. Add `tests/s6_30_phase3_4.test.js` etc.
- Screenshots: fake `/api` by Playwright route interception (see how `/home/claude/s6-work/s6-30/tools/shoot.py` answers `/api/auth/me`, `/api/channels`,
  `/api/jira/projects`, `/api/github/repos`, `/api/assistant/feed`, `/api/ask`). Dev server: `npx vite --port 5174 --strictPort`.

## Slack and Jira tabs (phases 3-4, K-B)

- Files: `pages/SlackTab.jsx`, `pages/JiraTab.jsx`, `jiraView.js` (pure: counts, view filters, status tone), `redesign-browse.css`
  (also styles `TabSearch`), texts in `SLACK_TEXTS` / `JIRA_TEXTS` (`redesignTexts.js`), tests `tests/s6_30_phase3_4.test.js`.
- `App.jsx`: the wide container now also applies to Slack and Jira (`showSlack || showJira` in the `container-wide` condition;
  GitHub is K-C's), both tabs get `onAskQuestion={handleAskQuestion}`, Jira also `currentUser` (for the "Assigned to me" view).
- `PageShell` got one optional prop, `asideSignal` (a counter): when it grows the right panel opens on narrow screens. Slack uses it so a
  new approval card is seen on a phone. Nothing else changed in `PageShell`.
- `TabSearch` keeps its logic, API, test ids, Enter, plain-text results and click behaviour. Only markup/classes changed: a search box with
  a magnifier, an icon Clear (`x`) and an icon Search (arrow) button (each keeps its accessible name through an `sr-only` text); results are a
  scrollable card list (`.tab-search-results`, `.tab-search-result`). Slack puts it at the top of the channel menu (results are compact there),
  Jira above the table. GitHub still uses it as before: K-C only has to place it.
- Slack: `SideMenuGroup` for channels (`data-testid="slack-channel-<name>"` kept), initials avatars, "Refresh" (re-reads the messages, no other
  call), "Load older" bar, composer with the real limit (1000, same as the server `MESSAGE_MAX`) and a counter. The approval card
  (`ActionCard`, wrapper `data-testid="slack-action"`) lives in the right panel; "Ask this channel" (two suggestions + a short box) calls
  `onAskQuestion('#<channel> <text>')`, which fills the Chat box and never sends.
- Jira: project menu (`jira-project-<KEY>`), views `jira-view-all|mine|unassigned` filter only the loaded tasks (counts, stat cards and the footer
  say "loaded"), stat cards, rows with key, title, status pill (real text; the tone only follows words like Done / In Progress), initials avatar
  of the assignee. A single project is opened by the tab itself (local state, the address is not changed) when the address names none.
  "Assigned to me" compares the item's assignee text with the signed-in person's display name or user name (case ignored).
  A search result for a task hidden by the current view switches the view back to All before opening it.
- The old phone rule is kept: at max 640 px the drawer shows the `<select>` (`slack-channel-select`, `jira-project-select`) instead of the list
  (`browse-targets` class + the old rules in `index.css`), so the old style tests pass unchanged.
- Screenshot script for these screens: `/home/claude/s6-work/s6-30/tools/shoot_b.py <phase> <screens>` (needs vite on 5175).

## GitHub tab and Security pages (phases 5-6, K-C)

GitHub (`pages/GitHubTab.jsx`, `components/GitHubFile.jsx`, `redesign-browse.css` end, texts `GITHUB_PAGE_TEXTS`, tests `tests/s6_30_phase5.test.js`):
- `PageShell`: left repo menu (`github-repo-<name>` kept; new `github-repo-filter` only narrows the list, no request; the phone `<select>` stays), header with the repo name and the
  map's repo line as description (`github-map-overview`), a "Files" card (TabSearch, Expand/Collapse all, the S6-28b tree with chevron + folder/file icons and a description
  column), right "Ask the repo" card (3 suggestions + short box -> `onAskQuestion('repo:<name> <text>')`; fills Chat, never sends; the old `github-hint` text is inside the card).
- `GitHubMapList` got `showOverview` (default true, so the exported component behaves as before). A withheld map row shows a lock, a "Security check" pill and NO description;
  the old fixed text stays as `sr-only` text for screen readers (and the old test).
- TabSearch is also rendered when no repository is chosen (as before). App.jsx: GitHub gets `container-wide` and `onAskQuestion` (App.jsx is 197 lines).
- File view: same behaviour (Edit, tall box, Propose change, ActionCard, Back to map). The search focus line now uses tokens `--code-bg`, `--code-focus-bg`,
  `--code-focus-edge` (light and both dark blocks): a warm highlight with an edge mark that is clearly visible on the code background.
- Not drawn (no data): language, branch selector, commit/PR/issue counts, per-file last update, recent commits, "Private" badge, "Open on GitHub".

Security (`redesign-security.css`, `Charts.jsx` `DonutChart`, `pages/security/Overview.jsx`, texts `SECURITY_PAGE_TEXTS`, tests `tests/s6_30_phase6.test.js`):
- Markup and behaviour of every sub page are unchanged; the card/table system comes from CSS (`.admin-sidebar` is the grouped menu: Monitoring / Access, all pages;
  `.panel`, `.tile` as stat cards with an icon chip and the same click filter; `.events-table`, `.calls-table`, `.table-container` share the table look).
- Overview: the "How questions ended" bar became a donut (`DonutChart`, same numbers as before, total in the middle); "Where questions were stopped" keeps counting stops per safety step
  from the existing events (the same data as before); "Latest activity" is a table (`RequestFeed variant="table"`: time, person, question, result pill, safety checks, duration).
  A request row still opens the request page; a non-request row (sign-in, sync) opens its explanation below. The KPI filter, health row and all texts are unchanged.
- Screenshot scripts: `/home/claude/s6-work/s6-30/tools/shoot_c.py` (GitHub) and `shoot_d.py` (Security), vite on 5176.
