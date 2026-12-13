const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inProcessFetch } = require('../testSupport');

// Real Express app with a fake auth check: without the test token every paid
// route must answer 401 before it reaches Cartesia, ElevenLabs, news or translation.
process.env.CONVERSATION_V2_ENABLED = 'false';
process.env.NORDLINGO_COURSE_DATABASE = 'false';
const auth = require('../middleware/authSupabaseUser');
auth.requireAuth = (req, res, next) => {
  if (req.headers.authorization !== 'Bearer paid-routes-user') return res.status(401).json({ error: 'Auth' });
  req.userId = 'paid-routes-user';
  return next();
};
auth.getSupabase = () => ({auth: {getUser: async token => token === 'guest-token'
  ? {data: {user: {id: 'guest', is_anonymous: true}}, error: null}
  : {data: {user: null}, error: new Error('invalid')}}});
const app = require('../app');
const send = inProcessFetch(app);

test('paid speech, news and translation routes refuse anonymous callers', async () => {
  const original = global.fetch;
  const providerCalls = [];
  global.fetch = async (url) => { providerCalls.push(String(url)); return new Response(Buffer.from('audio')); };
  try {
    const routes = [
      ['GET', '/api/lesson-speech?text=Hej&voice=nora&learningLanguage=da'],
      ['GET', '/api/speech?text=Hei&learningLanguage=nb&supportLanguage=ro'],
      ['GET', '/api/news/headlines'],
      ['POST', '/api/translate'],
    ];
    for (const [method, path] of routes) {
      const response = await send(`http://local${path}`, {method, headers: {'Content-Type': 'application/json'},
        ...(method === 'POST' ? {body: JSON.stringify({text: 'Hei'})} : {})});
      assert.equal(response.status, 401, `${method} ${path} needs an account`);
    }
    assert.deepEqual(providerCalls, [], 'No provider is called without an account');
  } finally { global.fetch = original; }
});

test('signed-in lesson audio uses the course tutor voice and rejects unknown roles', async () => {
  const original = global.fetch;
  const bodies = [];
  process.env.CARTESIA_API_KEY = 'paid-routes-cartesia';
  global.fetch = async (url, options) => { bodies.push(JSON.parse(options.body)); return new Response(Buffer.from('audio')); };
  try {
    const headers = {Authorization: 'Bearer paid-routes-user'};
    const ok = await send('http://local/api/lesson-speech?text=Hej%20Nora&voice=nora&learningLanguage=da', {headers});
    assert.equal(ok.status, 200);
    const catalog = require('../cartesiaVoiceCatalog.json');
    assert.equal(bodies[0].voice, catalog.voices[catalog.courses.da.nora].id);
    assert.equal(bodies[0].locale, 'da-DK');
    const bad = await send('http://local/api/lesson-speech?text=Hej&voice=robot&learningLanguage=da', {headers});
    assert.equal(bad.status, 400);
  } finally { global.fetch = original; delete process.env.CARTESIA_API_KEY; }
});

test('verified web guests cannot use guest credentials as mobile accounts', async () => {
  const translate = (token, client) => send('http://local/api/translate', {
    method: 'POST', body: '{}',
    headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token,
      ...(client ? {'X-NordLingo-Client': client} : {})},
  });
  // An empty request reaches input validation only after authorization.
  assert.equal((await translate('guest-token')).status, 400);
  for (const platform of ['android', 'ios']) {
    assert.equal((await translate('guest-token', platform)).status, 401);
    assert.equal((await translate('paid-routes-user', platform)).status, 400);
  }
});
