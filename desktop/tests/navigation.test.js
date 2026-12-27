const test = require('node:test');
const assert = require('node:assert/strict');
const { decide, nextProvider } = require('../lib/navigation');

const ORIGIN = 'http://localhost:8000';

test('only our own address is allowed without a connect flow', () => {
  assert.equal(decide(`${ORIGIN}/security`, null, ORIGIN), 'allow');
  for (const url of ['https://github.com/x', 'https://slack.com/a', 'http://localhost:5173/', 'http://127.0.0.1:8000/']) {
    assert.equal(decide(url, null, ORIGIN), 'external', url);
  }
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'ms-settings:x', 'nonsense']) {
    assert.equal(decide(url, null, ORIGIN), 'block', url);
  }
});

test('a connect flow opens its own provider only, over https', () => {
  const flow = (name) => nextProvider(`${ORIGIN}/api/${name}/connect`, null, ORIGIN);
  assert.equal(decide('https://slack.com/openid/connect/authorize', flow('slack'), ORIGIN), 'allow');
  assert.equal(decide('https://team.slack.com/signin', flow('slack'), ORIGIN), 'allow');
  assert.equal(decide('https://auth.atlassian.com/authorize', flow('jira'), ORIGIN), 'allow');
  assert.equal(decide('https://github.com/login', flow('github'), ORIGIN), 'allow');
  for (const url of ['http://github.com/login', 'https://github.com.evil.example/', 'https://evilgithub.com/',
    'https://gist.github.com/', 'https://slack.com/', 'https://github.com:444/']) {
    assert.equal(decide(url, flow('github'), ORIGIN), 'external', url);
  }
});

test('the flow lasts through the callback and ends on our own screen', () => {
  let provider = nextProvider(`${ORIGIN}/api/github/connect`, null, ORIGIN);
  provider = nextProvider('https://github.com/login', provider, ORIGIN);
  provider = nextProvider(`${ORIGIN}/api/github/callback?code=EXAMPLE`, provider, ORIGIN);
  assert.equal(provider, 'github');
  assert.equal(nextProvider(`${ORIGIN}/?connected=github`, provider, ORIGIN), null);
});
