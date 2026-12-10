const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inProcessFetch } = require('../testSupport');

// The website's paid helpers need a Supabase session (anonymous guests included).
const auth = require('../middleware/authSupabaseUser');
auth.getSupabase = () => ({ auth: { getUser: async (token) => (token === 'guest-token'
  ? { data: { user: { id: 'guest', is_anonymous: true } }, error: null }
  : { data: { user: null }, error: new Error('invalid') }) } });
const app = require('../app');
const send = inProcessFetch(app);

test('news, translation and lesson audio refuse callers without a session', async () => {
  const original = global.fetch;
  const providerCalls = [];
  global.fetch = async (url) => { providerCalls.push(String(url)); return new Response('{}'); };
  try {
    for (const [method, path] of [['GET', '/api/news/headlines'], ['POST', '/api/translate'],
      ['GET', '/api/lesson-speech?text=Hei&voice=female&learningLanguage=nb'],
      ['GET', '/api/lesson-speech?text=Hei&voice=female&learningLanguage=nb&token=forged']]) {
      const response = await send(`http://local${path}`, { method, headers: { 'Content-Type': 'application/json' },
        ...(method === 'POST' ? { body: JSON.stringify({ text: 'Hei' }) } : {}) });
      assert.equal(response.status, 401, `${method} ${path}`);
    }
    assert.deepEqual(providerCalls, []);
    const guest = await send('http://local/api/translate', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer guest-token' }, body: JSON.stringify({}) });
    assert.equal(guest.status, 400, 'An anonymous guest session passes the check and reaches validation');
  } finally { global.fetch = original; }
});
