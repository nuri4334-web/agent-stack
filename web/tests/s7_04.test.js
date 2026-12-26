import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formatKindCounts } from '../src/explain.js';
import { maskQuestionForDisplay } from '../src/security.js';

// Built from pieces, so no scanner takes the test file for a leak.
const BODY = `EXAMPLE${'0'.repeat(17)}`;

describe('S7-04: Stripe-style keys in the browser', () => {
  it('hides secret, restricted and webhook keys in the question shown on screen', () => {
    for (const prefix of ['sk-live-', 'sk_live_', 'sk_test_', 'sk-test-', 'rk_live_', 'rk_test_', 'whsec_']) {
      const shown = maskQuestionForDisplay(`check ${prefix}${BODY} today`, { alarm: true, masked: 1 });
      assert.equal(shown, 'check [REDACTED] today', prefix);
    }
  });

  it('leaves the public key and harmless look-alikes', () => {
    for (const text of [`pk_live_${BODY}`, 'sk-live-demo', `task_live_${BODY}`]) {
      assert.equal(maskQuestionForDisplay(text, { alarm: false, masked: 0 }), text);
    }
  });

  it('names the kind', () => {
    assert.ok(String(formatKindCounts({ stripe_key: 1 })).includes('Stripe key'));
  });
});
