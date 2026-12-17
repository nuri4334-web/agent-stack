// S6-30 phase 2 tests (K-A): Login and Invite pages. Plain rendering only; all data is synthetic.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

const h = React.createElement;
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const render = (node) => renderToStaticMarkup(node);

describe('S6-30 Login and Invite pages', () => {
  it('Login: separate centered page, password hidden by default with a show button, errors kept', async () => {
    const { Login, LoginNotice } = (await runnerImport('./src/pages/Login.jsx')).module;
    const html = render(h(Login, { initialError: 'Please sign in.', initialErrorCode: 'UNAUTHENTICATED' }));
    assert.ok(html.includes('auth-shell') && html.includes('Welcome back'));
    assert.ok(html.includes('type="password"') && html.includes('aria-label="Show password"') && html.includes('aria-pressed="false"'));
    assert.ok(html.includes('Please sign in.'));
    assert.ok(html.includes('Answers come only from channels and projects you can see'));
    assert.ok(render(h(LoginNotice, { message: 'Nope', code: 'INVALID_CREDENTIALS' })).includes('Nope'));
  });

  it('Invite: ready page shows the rule, the one-time note and keeps the token out of the page', async () => {
    const { Invite } = (await runnerImport('./src/pages/Invite.jsx')).module;
    const token = 'tok-secret-123';
    const html = render(h(Invite, { token, initialInvite: { name: 'Ali Kaya', username: 'ali.kaya' } }));
    assert.ok(html.includes('Welcome, Ali Kaya') && html.includes('ali.kaya'));
    assert.ok(html.includes('At least 12 characters.'));
    assert.ok(html.includes('works only once'));
    assert.ok(html.includes('Create account') && html.includes('Confirm password'));
    assert.ok(!html.includes(token));
    const invalid = render(h(Invite, { token, initialStatus: 'invalid' }));
    assert.ok(invalid.includes('Invite link is not valid') && invalid.includes('Go to Sign In'));
    const err = render(h(Invite, { token, initialStatus: 'error', initialError: { code: 'X', message: 'Server down' } }));
    assert.ok(err.includes('Could not verify invite'));
  });

  it('PasswordField shows the error with role alert and links hint and error to the input', async () => {
    const { default: PasswordField } = (await runnerImport('./src/components/PasswordField.jsx')).module;
    const html = render(h(PasswordField, { id: 'p', label: 'Password', hint: 'At least 12 characters.', error: 'Too short', value: '', onChange() {} }));
    assert.ok(html.includes('aria-describedby="p-hint p-error"') && html.includes('role="alert"') && html.includes('aria-invalid="true"'));
  });
});

describe('S6-30 phase 2 source rules', () => {
  it('Login, Invite and the auth components render plain text and hard-code no colors', () => {
    for (const rel of ['pages/Login.jsx', 'pages/Invite.jsx', 'components/PasswordField.jsx', 'components/AuthShell.jsx']) {
      const src = fs.readFileSync(path.join(SRC, rel), 'utf8');
      assert.ok(!src.includes('dangerouslySetInnerHTML'), `${rel} must render plain text`);
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src.replace(/\/\/.*$/gm, '')), `${rel} must not hard-code colors`);
    }
  });
});
