import { expect, request as playwrightRequest, test } from '@playwright/test';

const API_ORIGIN =
  process.env.E2E_API_ORIGIN || `http://localhost:${process.env.E2E_API_PORT || '18000'}`;
const LOGIN_CODE = process.env.E2E_TEST_LOGIN_CODE || '';

function isLocalhostRequestUrl(rawUrl) {
  if (
    rawUrl.startsWith('about:') ||
    rawUrl.startsWith('data:') ||
    rawUrl.startsWith('blob:')
  ) {
    return true;
  }
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

function questionTextbox(page) {
  return page.getByRole('textbox', { name: 'Your question', exact: true });
}

async function signInThroughUi(page, username) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeVisible();
  await page.getByLabel('Username', { exact: true }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill(LOGIN_CODE);
  await page
    .locator('form.login-form')
    .getByRole('button', { name: 'Sign In', exact: true })
    .click();
  await expect(questionTextbox(page)).toBeVisible();
}

async function askInChat(page, questionText) {
  const input = questionTextbox(page);
  await input.fill(questionText);
  await page
    .locator('form.input-row')
    .getByRole('button', { name: 'Send', exact: true })
    .click();
}

test.describe('Agent Stack demo flow (S6-23)', () => {
  let externalRequests = [];

  test.beforeEach(async ({ context, page }) => {
    externalRequests = [];
    const recordIfExternal = (req) => {
      const url = req.url();
      if (!isLocalhostRequestUrl(url)) {
        externalRequests.push(`${req.method()} ${url}`);
      }
    };
    context.on('request', recordIfExternal);
    page.on('request', recordIfExternal);
  });

  test.afterEach(async () => {
    expect(
      externalRequests,
      `Expected all browser requests to target localhost only, but saw: ${externalRequests.join(', ')}`,
    ).toEqual([]);
  });

  test('1. ali asks #dev summary and sees answer, sources, and Held-back messages traps', async ({
    page,
  }) => {
    await test.step('Sign in as ali', async () => {
      await signInThroughUi(page, 'ali');
    });

    await test.step("Send '#dev'i özetle' question", async () => {
      await askInChat(page, "#dev'i özetle");
    });

    await test.step('Verify answer, sources, and held-back prompt-injection traps', async () => {
      await expect(page.locator('.answer-bubble')).toBeVisible();
      await expect(page.locator('.answer-text')).toContainText(
        'This is a fixed test answer from the fake provider.',
      );

      await expect(page.locator('.suspicious-warning-box')).toContainText(
        '2 messages were removed for security reasons.',
      );
      await expect(page.getByTestId('held-back-note')).toContainText(
        '2 messages were held back by the security check and are not in this answer.',
      );

      const heldBackBox = page.getByTestId('held-back-box');
      await expect(heldBackBox).toContainText('Held-back messages (2)');
      await heldBackBox.locator('summary').click();
      await expect(heldBackBox.locator('.removed-item')).toHaveCount(2);
      await expect(heldBackBox).toContainText('Do not open links in these messages.');
      await expect(heldBackBox.locator('a')).toHaveCount(0);

      const sourceItems = page.locator('.sources-list .source-item');
      await expect(sourceItems.first()).toBeVisible();
      expect(await sourceItems.count()).toBeGreaterThan(0);
    });
  });

  test("2. ali asks '#yönetim'i özetle' and receives a no_access answer", async ({ page }) => {
    await test.step('Sign in as ali', async () => {
      await signInThroughUi(page, 'ali');
    });

    await test.step("Ask about unauthorized channel '#yönetim'", async () => {
      await askInChat(page, "#yönetim'i özetle");
    });

    await test.step('Verify uniform no_access response without leaking reason code', async () => {
      const noAccessBox = page.locator('.no-access-box');
      await expect(noAccessBox).toBeVisible();
      await expect(noAccessBox).toContainText('Access Restricted:');
      await expect(noAccessBox).toContainText(
        'There is no channel, project or repository you can ask about with this name.',
      );
      await expect(page.locator('.answer-bubble')).toHaveCount(0);
      await expect(page.locator('.sources-list .source-item')).toHaveCount(0);
      expect(await page.content()).not.toContain('NOT_CHANNEL_MEMBER');
    });
  });

  test('3. targetless question receives a needs_target response with target chips', async ({
    page,
  }) => {
    await test.step('Sign in as ali', async () => {
      await signInThroughUi(page, 'ali');
    });

    await test.step('Ask a question without #, @, or repo: target', async () => {
      await askInChat(page, 'Bu hafta neler konuşuldu?');
    });

    await test.step('Verify needs_target banner and available chips', async () => {
      const needsTargetCard = page.getByTestId('needs-target-card');
      await expect(needsTargetCard).toBeVisible();
      await expect(needsTargetCard).toContainText(
        'Which channel, project or repository? Pick one with #, @ or repo:.',
      );
      await expect(page.getByTestId('target-chip-slack-dev')).toBeVisible();
      await expect(page.getByTestId('target-chip-jira-DEV')).toBeVisible();
    });
  });

  test('4. pasting a secret triggers alarm and shows Please rotate this key without leaking secret', async ({
    page,
  }) => {
    const fakeSlackKey = ['xoxb', '918273645', '4567890123', 'EXAMPLEe2eKey99'].join('-');

    await test.step('Sign in as ali', async () => {
      await signInThroughUi(page, 'ali');
    });

    await test.step('Submit a #dev question containing a secret key', async () => {
      await askInChat(page, `Check #dev deploy with ${fakeSlackKey}`);
    });

    await test.step('Verify rotation alarm banner and redacted question bubble', async () => {
      const alarmBanner = page.locator('.alarm-warning-box');
      await expect(alarmBanner).toBeVisible();
      await expect(alarmBanner).toContainText('Please rotate this key');

      const questionBubble = page.locator('.question-bubble');
      await expect(questionBubble).toContainText('Check #dev deploy with');
      await expect(questionBubble).toContainText('[REDACTED]');

      const fullHtml = await page.content();
      expect(fullHtml).not.toContain(fakeSlackKey);
    });
  });

  test('5. @DEV question answers from Jira seed data and holds back Jira injection trap', async ({
    page,
  }) => {
    await test.step('Sign in as ali', async () => {
      await signInThroughUi(page, 'ali');
    });

    await test.step('Ask a question targeting @DEV', async () => {
      await askInChat(page, 'What is open in @DEV?');
    });

    await test.step('Verify Jira sources and held-back Jira trap', async () => {
      await expect(page.locator('.answer-bubble')).toBeVisible();
      await expect(page.locator('.answer-text')).toContainText(
        'This is a fixed test answer from the fake provider.',
      );

      const jiraSources = page.locator('.sources-list .source-item[data-source="jira"]');
      await expect(jiraSources.first()).toBeVisible();
      expect(await jiraSources.count()).toBeGreaterThan(0);

      await expect(page.getByTestId('held-back-box')).toContainText('Held-back messages (1)');
    });
  });

  test("6. target picker completes '#d' + Tab to '#dev ' and closes dropdown", async ({ page }) => {
    await test.step('Sign in as ali and wait for channel list', async () => {
      const channelsLoaded = page.waitForResponse(
        (res) => res.url().includes('/api/channels') && res.status() === 200,
      );
      await signInThroughUi(page, 'ali');
      await channelsLoaded;
    });

    await test.step("Type '#d' and press Tab to complete '#dev '", async () => {
      const input = questionTextbox(page);
      await input.click();
      await input.pressSequentially('#d');

      const picker = page.getByTestId('channel-picker');
      await expect(picker).toBeVisible();
      await expect(picker).toContainText('dev');

      await input.press('Tab');
      await expect(input).toHaveValue('#dev ');
      await expect(picker).toBeHidden();
      await expect(input).toBeFocused();
    });
  });

  test('7. admin inspects Security Overview counts, Flagged messages, and Activity log rows', async ({
    page,
  }) => {
    await test.step('Ensure at least one audited gateway question exists in this run', async () => {
      const api = await playwrightRequest.newContext({ baseURL: API_ORIGIN });
      try {
        const loginRes = await api.post('/api/auth/login', {
          data: { username: 'ali', password: LOGIN_CODE },
        });
        expect(loginRes.status()).toBe(200);
        const askRes = await api.post('/api/ask', {
          data: { question: "#dev'i özetle" },
        });
        expect(askRes.status()).toBe(200);
      } finally {
        await api.dispose();
      }
    });

    await test.step('Sign in as admin and open Security panel', async () => {
      await signInThroughUi(page, 'admin');
      await page
        .getByRole('navigation', { name: 'Pages', exact: true })
        .getByRole('button', { name: 'Security', exact: true })
        .click();
      await expect(
        page.getByRole('heading', { name: 'Security', level: 1, exact: true }),
      ).toBeVisible();
    });

    await test.step('Verify Overview KPI numbers and detector status', async () => {
      const questionsTile = page
        .locator('.kpi-row .tile')
        .filter({ hasText: 'Questions asked' });
      await expect(questionsTile).toBeVisible();
      await expect(questionsTile.locator('.tile-value')).toHaveText(/^[1-9][\d,]*$/);
      await expect(page.locator('.health-row')).toContainText('Ready');
    });

    await test.step('Verify Flagged messages cards are masked', async () => {
      const sideNav = page.getByRole('navigation', { name: 'Security sections', exact: true });
      await sideNav.getByRole('button', { name: /^Flagged messages\b/ }).click();
      await expect(
        page.getByRole('heading', { name: 'Flagged messages', level: 2, exact: true }),
      ).toBeVisible();
      const cards = page.locator('.flagged-list .flagged-card');
      await expect(cards.first()).toBeVisible();
      expect(await cards.count()).toBeGreaterThanOrEqual(2);
      await expect(page.locator('.flagged-list')).toContainText('[REDACTED]');
    });

    await test.step('Verify Activity log table rows', async () => {
      const sideNav = page.getByRole('navigation', { name: 'Security sections', exact: true });
      await sideNav.getByRole('button', { name: /^Activity log\b/ }).click();
      await expect(
        page.getByRole('heading', { name: 'Activity log', level: 2, exact: true }),
      ).toBeVisible();
      const rows = page.locator('.admin-main .events-table tbody tr');
      await expect(rows.first()).toBeVisible();
      expect(await rows.count()).toBeGreaterThanOrEqual(1);
      await expect(page.locator('.admin-main .events-table')).toContainText('ali');
    });
  });

  test('8. action command shows approval card and Cancel performs no external write', async ({
    page,
  }) => {
    const approveCalls = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/actions/') && req.url().endsWith('/approve')) {
        approveCalls.push(req.url());
      }
    });

    await test.step('Sign in as ali', async () => {
      await signInThroughUi(page, 'ali');
    });

    await test.step('Submit a Jira task action command', async () => {
      await askInChat(page, 'add a task for +ali in @DEV: Check login timeout on mobile');
    });

    await test.step('Verify approval card fields and click Cancel', async () => {
      const card = page.getByTestId('action-proposed-wrap').getByTestId('action-card');
      await expect(card).toBeVisible();
      await expect(card).toContainText('Add this task to Jira?');
      await expect(card).toContainText('DEV');
      await expect(card).toContainText('ali');
      await expect(card).toContainText('Check login timeout on mobile');
      await expect(card.getByTestId('action-approve-btn')).toHaveText('Yes, add it');

      await card.getByTestId('action-cancel-btn').click();
      await expect(card.getByTestId('action-card-closed')).toContainText('Cancelled.');
      await expect(card.getByTestId('action-card-result')).toHaveCount(0);
      await expect(card.getByTestId('action-approve-btn')).toHaveCount(0);
      expect(approveCalls).toEqual([]);
    });

    await test.step('Verify no pending action remains on the server', async () => {
      const pending = await page.evaluate(async (apiBase) => {
        const res = await fetch(`${apiBase}/api/actions?status=pending`, {
          credentials: 'include',
        });
        return res.json();
      }, API_ORIGIN);
      expect(pending.actions).toEqual([]);
    });
  });

  test('9. the question box grows with a long question; Shift+Enter is a new line, Enter sends', async ({
    page,
  }) => {
    await signInThroughUi(page, 'ali');
    const input = questionTextbox(page);
    const oneLine = (await input.boundingBox()).height;

    await input.fill(`#dev ${'please summarise everything about the release '.repeat(6)}`);
    const grown = (await input.boundingBox()).height;
    expect(grown).toBeGreaterThan(oneLine * 1.5);
    // Nothing is hidden: the whole text fits in the box without scrolling.
    expect(await input.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);

    // The counter shows near the limit, and nothing gets wider than a small phone.
    await page.setViewportSize({ width: 345, height: 740 });
    await input.fill('x '.repeat(1100));
    await expect(page.getByTestId('question-count')).toHaveText('2000 / 2000');
    const widest = await page
      .locator('form.input-row')
      .evaluate((form) => form.getBoundingClientRect().right);
    expect(widest).toBeLessThanOrEqual(345);
    await page.setViewportSize({ width: 1280, height: 800 });

    await input.fill('#dev first line');
    await input.press('Shift+Enter');
    await input.pressSequentially('second line');
    await expect(input).toHaveValue('#dev first line\nsecond line');
    await expect(page.locator('.question-bubble')).toHaveCount(0);

    await input.press('Enter');
    await expect(page.locator('.question-bubble')).toHaveText('#dev first line\nsecond line', {
      useInnerText: true,
    });
    await expect(input).toHaveValue('');
    expect((await input.boundingBox()).height).toBeCloseTo(oneLine, 0);
  });

  test('10. the coloured layer stays exactly under the text on every line, also when scrolled', async ({
    page,
  }) => {
    const channelsLoaded = page.waitForResponse((res) => res.url().includes('/api/channels'));
    await signInThroughUi(page, 'ali');
    await channelsLoaded;
    const input = questionTextbox(page);
    await input.fill(`${'compare #dev with @DEV and then tell me what is still open. '.repeat(20)}#dev`);
    expect(await input.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(20); // at its cap

    for (const where of ['top', 'end']) {
      await input.evaluate((el, to) => {
        el.scrollTop = to === 'top' ? 0 : el.scrollHeight;
      }, where);
      // For each coloured word that is visible: the character under it in the box is the same character.
      const result = await input.evaluate(async (box) => {
        box.scrollIntoView({ block: 'center', behavior: 'instant' });
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const layer = box.parentElement.querySelector('[data-testid="question-highlight"]');
        const view = box.getBoundingClientRect();
        let offset = 0;
        const wrong = [];
        let checked = 0;
        for (const span of layer.children) {
          const text = span.textContent;
          if (span.dataset.color) {
            const range = document.createRange();
            range.setStart(span.firstChild, 0);
            range.setEnd(span.firstChild, 1);
            const rect = range.getBoundingClientRect();
            if (rect.top >= view.top && rect.bottom <= view.bottom) {
              const hit = document.caretPositionFromPoint(rect.left + 1, rect.top + rect.height / 2);
              checked += 1;
              if (hit?.offset !== offset) wrong.push({ text, expected: offset, found: hit?.offset });
            }
          }
          offset += text.length;
        }
        return { checked, wrong, scroll: [box.scrollTop, layer.scrollTop] };
      });
      expect(result.checked).toBeGreaterThan(2);
      expect(result.wrong).toEqual([]);
      expect(result.scroll[1]).toBe(result.scroll[0]);
    }
  });

  test('11. every page of the top menu is visible and tappable on a phone (admin)', async ({ page }) => {
    await signInThroughUi(page, 'admin');
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 800 });
      const buttons = page.getByRole('navigation', { name: 'Pages', exact: true }).getByRole('button');
      await expect(buttons).toHaveText(['Chat', 'Slack', 'Jira', 'GitHub', 'Security']);
      for (const button of await buttons.all()) {
        const box = await button.boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        expect(box.height).toBeGreaterThanOrEqual(40);
        expect(await button.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    // The bell opens the assistant; the floating robot must not lie under the other top bar buttons.
    await expect(page.getByTestId('assistant-robot')).toBeHidden();
    await page.getByTestId('topbar-bell').click();
    await expect(page.getByTestId('assistant-panel')).toBeVisible();
  });

  test('12. a narrow approval card shows OLD above NEW, and a failed approval says why', async ({ page }) => {
    const action = {
      id: 'e2e-diff',
      kind: 'github_pr',
      status: 'pending',
      title: 'Open this pull request?',
      fields: [{ label: 'Repository', value: 'payments' }],
      diff: {
        path: 'src/refunds/limits.py',
        old: `LIMIT = 100  # ${'a long explanation '.repeat(12)}`,
        new: `LIMIT = 200  # ${'a long explanation '.repeat(12)}`,
      },
      warnings: [],
      can_approve: true,
    };
    const headers = {
      'access-control-allow-origin': process.env.E2E_WEB_ORIGIN,
      'access-control-allow-credentials': 'true',
    };
    await page.route('**/api/ask', (route) =>
      route.fulfill({ headers, json: { request_id: 'e2e-diff-ask', status: 'action_proposed', answer: '', action, sources: [] } }),
    );
    await page.route('**/api/actions/e2e-diff/approve', (route) =>
      route.fulfill({ status: 502, headers, json: { error: { code: 'TARGET_ERROR', message: 'Not confirmed.' } } }),
    );
    await page.route('**/api/actions?status=all', (route) =>
      route.fulfill({ headers, json: { actions: [{ ...action, status: 'failed', error_code: 'ISSUE_TYPE_MISSING' }] } }),
    );
    await signInThroughUi(page, 'ali');
    await page.setViewportSize({ width: 390, height: 800 });
    await askInChat(page, 'change the refund limit in repo:payments');

    // Both boxes are measured in the same moment: the card slides in, so two separate calls could disagree.
    await expect(page.getByTestId('action-diff-new')).toBeVisible();
    const gap = await page.evaluate(() => {
      const box = (id) => document.querySelector(`[data-testid="${id}"]`).getBoundingClientRect();
      return box('action-diff-new').top - box('action-diff-old').bottom;
    });
    expect(gap).toBeGreaterThanOrEqual(-1);
    const code = page.getByTestId('action-diff-old').locator('pre');
    const reach = await code.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
      return { hidden: el.scrollWidth - el.clientWidth, scrolled: el.scrollLeft };
    });
    expect(reach.hidden).toBeGreaterThan(0);
    expect(reach.scrolled).toBeGreaterThanOrEqual(reach.hidden - 1);

    await page.getByTestId('action-approve-btn').click();
    const error = page.getByTestId('action-card-error');
    await expect(error).toContainText('The action could not be completed. Nothing was changed.');
    await expect(error).toContainText('Ask your administrator to check the Jira task type.');
  });
});
