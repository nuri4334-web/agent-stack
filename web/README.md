# Agent Stack — Web Frontend

The user interface: chat, Slack / Jira / GitHub tabs, the assistant and the security pages. React + Vite, no router or chart library.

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

The Security page (admins only) has its own side menu: overview, stopped requests, activity log, actions, AI calls and tokens, flagged messages, masked texts, detector, channels and projects, repositories, people, and sync. Every question has a detail page (time per step, AI call, detector scores). Charts are plain HTML/SVG in `src/Charts.jsx`.

In the chat, when messages were held back as hidden instructions, the person sees who wrote them, where and when, and can open their masked text in a closed box. Links in it cannot be clicked.

## Preview without the server

    npm run dev

- http://localhost:5173/preview.html shows every security state (ALARM, suspicious, link removed, no access, 503, login errors, the security panel) on one page.
- http://localhost:5173/preview.html?app opens the real app as an admin with a fake server in the browser; `?app=user` opens it as Ali, an ordinary user.
- Fake login: the password `wrong` gets 401, the user name `locked` gets 429.
- `&detector=down` shows the detector being down; `&admin-api=off` answers the proposed admin endpoints with 404, as the server does today.

Both use only the fake data in `src/preview-fixtures.js` (from the API contract examples). `preview.html` is not part of `npm run build`.
