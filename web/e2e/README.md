# Browser scenario (S6-07)

`s6_07_github_flow.py` clicks through the GitHub flow: admin adds a repository, the map is ready, a user asks a
`repo:payments` question, the robot shows a code suggestion, Cancel removes it.

1. In `web/`: `npm ci && npm run dev` (Vite on `http://localhost:5173`).
2. In another terminal: `python3 web/e2e/s6_07_github_flow.py --base-url http://localhost:5173`
3. Needs Python Playwright with Chromium (`pip install playwright && playwright install chromium`).
4. Every `/api` call is mocked inside the script with invented data: no server, GitHub or AI is needed.
5. Exit code 0 = all steps passed; 1 = the first failed step is printed. Not part of `npm test` or pytest.
