import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

const load = async (path) => (await runnerImport(path)).module;

describe('S7-02 screen texts', () => {
  it('gives a reason only for a known stored error code', async () => {
    const { explainActionFailure, formatActionDoneSummary } = await load('./src/actions.js');
    assert.equal(
      explainActionFailure('ISSUE_TYPE_MISSING'),
      'This Jira project does not have the required task issue type. Ask your administrator to check the Jira task type.',
    );
    assert.equal(explainActionFailure('FILE_CHANGED'), 'The target file changed since this pull request was prepared.');
    for (const unknown of ['SOMETHING_NEW', '', null, undefined]) assert.equal(explainActionFailure(unknown), '');
    assert.equal(formatActionDoneSummary('slack_post', '1798299601.000109'), 'Message sent');
  });

  it('shows GitHub like Slack and Jira in the profile pill', async () => {
    const { default: TopBar } = await load('./src/components/TopBar.jsx');
    const html = (github_linked) =>
      renderToStaticMarkup(
        React.createElement(TopBar, {
          user: { username: 'ali', name: 'Ali', role: 'user', slack_linked: false, jira_linked: false, github_linked },
        }),
      );
    assert.ok(html(true).includes('GitHub ✓'));
    assert.ok(!html(false).includes('GitHub ✓'));
  });
});
