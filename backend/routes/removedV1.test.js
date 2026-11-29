const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inProcessFetch } = require('../testSupport');

// Load the real Express app with a fake signed-in user and no AI provider, so
// a 404 can only mean the route itself is gone (never a 401 or a provider call).
process.env.CONVERSATION_V2_ENABLED = 'false';
process.env.NORDLINGO_COURSE_DATABASE = 'false';
process.env.CHAT_SESSION_SECRET = process.env.CHAT_SESSION_SECRET || 'removed-v1-test-secret';
const auth = require('../middleware/authSupabaseUser');
const openai = require('../openai');
const usage = require('../chatUsage');
let providerConfigured = false;
let providerRequests = [];
let quotaCalls = 0;
auth.requireAuth = (req, res, next) => {
  if (req.headers.authorization !== 'Bearer v1-test-user') return res.status(401).json({ error: 'Auth' });
  req.userId = 'v1-test-user';
  req.verifiedUser = { id: req.userId, is_anonymous: false };
  return next();
};
openai.isOpenAIConfigured = () => providerConfigured;
openai.getOpenAI = () => ({ chat: { completions: { create: async (request) => {
  providerRequests.push(request);
  return { choices: [{ finish_reason: 'stop', message: { content: 'Bună!' } }] };
} } } });
usage.consumeChatQuota = async () => { quotaCalls += 1; };
usage.recordChatUsage = async () => {};
const app = require('../app');
const send = inProcessFetch(app);

const request = (method, path, body) => send(`http://local${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer v1-test-user' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

test('V1 conversation, scenario, live and voice practice routes are gone', async () => {
  const removed = [
    ['POST', '/api/scenarios/start', { scenarioId: 'cafe-order', level: 'A1' }],
    ['POST', '/api/scenarios/resume', { sessionToken: 'x' }],
    ['POST', '/api/scenarios/speech', { sessionToken: 'x' }],
    ['POST', '/api/scenarios/turn', { sessionToken: 'x', message: 'Hei' }],
    ['POST', '/api/chat/free/start', { level: 'A1' }],
    ['POST', '/api/chat/free/turn', { sessionToken: 'x', message: 'Hei' }],
    ['POST', '/api/chat/free/speech', { sessionToken: 'x' }],
    ['POST', '/api/voice/session', { level: 'A1', mode: 'free' }],
    ['POST', '/api/live/session', { level: 'A1', mode: 'free' }],
    ['GET', '/api/live/status'],
    ['POST', '/api/voice/practice/start', { level: 'A1', lessonId: 1 }],
    ['POST', '/api/voice/practice/transcribe', {}],
  ];
  for (const [method, path, body] of removed) {
    assert.equal((await request(method, path, body)).status, 404, `${method} ${path} should be removed`);
  }
  assert.equal(providerRequests.length, 0);
});

test('lesson chat, translation and voice status still answer', async () => {
  const start = await request('POST', '/api/chat/start', { level: 'A1', lessonId: 1 });
  assert.notEqual(start.status, 404);
  assert.equal(start.status, 200);
  assert.ok((await start.json()).sessionToken);

  assert.notEqual((await request('POST', '/api/chat/turn', { sessionToken: 'x', message: 'Hei' })).status, 404);

  assert.equal((await request('POST', '/api/chat/translate', { text: 'Hei!' })).status, 503);
  providerConfigured = true;
  assert.equal((await request('POST', '/api/chat/translate', { text: '' })).status, 400);
  const translated = await request('POST', '/api/chat/translate', { text: 'Hei!' });
  assert.equal(translated.status, 200);
  assert.equal((await translated.json()).translation, 'Bună!');
  assert.equal(quotaCalls, 1);
  assert.equal(providerRequests.at(-1).store, false);
  assert.equal(providerRequests.at(-1).messages.at(-1).content, 'Hei!');

  const status = await request('GET', '/api/voice/status');
  assert.equal(status.status, 200);
  assert.equal(typeof (await status.json()).configured, 'boolean');
});
