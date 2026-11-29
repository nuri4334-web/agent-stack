# Agent Stack — Web Frontend

User interface skeleton built with React + Vite (S1-07).

## How to Run

1. Install the dependencies:
   cd web
   npm install

2. Create the environment variable file (copy .env.example as .env):
   cp .env.example .env
   (For Windows PowerShell: Copy-Item .env.example .env)

3. Start the development server:
   npm run dev

4. Open in the browser:
   http://localhost:5173

## Design

The UI follows `design/DESIGN.md` (Wise base style plus the "Agent Stack additions" section at the end): plain words for people who do not write software, status colors, and motion that respects "reduce motion".
Every security state explains what happened and why; all those texts live in `src/explain.js`.
The Inter font files are in `public/fonts/` (OFL 1.1, latin + latin-ext for Turkish letters), so the page makes no request to a font server and needs no font package. Light and dark theme: the round button in the header (saved in this browser), otherwise the system setting.

The Security page has a sidebar with nine sections and a detail page for every question (time per step, AI call, detector scores). Charts are plain HTML/SVG in `src/Charts.jsx` (no chart library). Overview, Activity log and Masked texts use the existing endpoints. **Blocked messages** lists everything kept away from the AI, always masked: it reads `GET /api/admin/flagged` (API contract v6) and, until the server has it, shows the detector's removed messages from `/api/admin/masked-texts`. AI calls, Detector, Channels, People, Slack sync and the detector scores of a question call admin endpoints of an earlier draft; some paths and fields differ from API contract v6 (`/api/admin/sources`, `/api/admin/people`, `/api/admin/requests/{id}` …) and are aligned in S5-07. Until the server answers, those parts say "not connected yet".

In the chat, when messages were removed as hidden instructions, the person sees who wrote them, in which channel and when (`removed_messages` of `/api/ask`), never their text.

## Preview without the server

    npm run dev

- http://localhost:5173/preview.html shows every security state (ALARM, suspicious, link removed, no access, 503, login errors, the security panel) on one page.
- http://localhost:5173/preview.html?app opens the real app as an admin with a fake server in the browser; `?app=user` opens it as Ali, an ordinary user.
- Fake login: the password `wrong` gets 401, the user name `locked` gets 429.
- `&detector=down` shows the detector being down; `&admin-api=off` answers the proposed admin endpoints with 404, as the server does today.

Both use only the fake data in `src/preview-fixtures.js` (from the API contract examples). `preview.html` is not part of `npm run build`.
