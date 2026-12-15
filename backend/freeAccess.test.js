const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { inProcessFetch } = require('./testSupport');
const freeAccessModule = require('./freeAccess');
const { createFreeAccess, PremiumRequiredError, AccessUnavailableError } = freeAccessModule;

const fakeClient = (responses = {}) => {
  const calls = [];
  return {
    calls,
    rpc: async (name, args) => {
      calls.push({ name, args });
      const response = responses[name];
      return typeof response === 'function' ? response(args) : (response || { data: null, error: null });
    },
  };
};
const never = () => false;
const req = { userId: 'u1' };

test('consume sends the user, feature and session to consume_free_allowance', async () => {
  const client = fakeClient({ consume_free_allowance: { data: [{ allowed: true, reason: 'trial' }], error: null } });
  const access = createFreeAccess({ client, isExempt: never });
  const result = await access.consume(req, 'situation', 's1');
  assert.deepEqual(result, { allowed: true, reason: 'trial' });
  assert.deepEqual(client.calls, [{ name: 'consume_free_allowance', args: { p_user: 'u1', p_feature: 'situation', p_session: 's1' } }]);
});

test('check uses check_free_allowance', async () => {
  const client = fakeClient({ check_free_allowance: { data: [{ allowed: false, reason: 'used' }], error: null } });
  const access = createFreeAccess({ client, isExempt: never });
  assert.deepEqual(await access.check(req, 'free_dialog', null), { allowed: false, reason: 'used' });
  assert.equal(client.calls[0].name, 'check_free_allowance');
  assert.equal(client.calls[0].args.p_session, null);
});

test('require throws PremiumRequiredError with the feature when not allowed', async () => {
  const client = fakeClient({ check_free_allowance: { data: [{ allowed: false, reason: 'used' }], error: null } });
  const access = createFreeAccess({ client, isExempt: never });
  await assert.rejects(() => access.require(req, 'situation', 's1'), (error) => {
    assert.ok(error instanceof PremiumRequiredError);
    assert.equal(error.status, 402);
    assert.equal(error.code, 'PREMIUM_REQUIRED');
    assert.equal(error.feature, 'situation');
    return true;
  });
});

test('require with consume reserves the allowance and returns the reason', async () => {
  const client = fakeClient({ consume_free_allowance: { data: [{ allowed: true, reason: 'trial' }], error: null } });
  const access = createFreeAccess({ client, isExempt: never });
  assert.deepEqual(await access.require(req, 'live_trial', 's2', { consume: true }), { reason: 'trial' });
  assert.equal(client.calls[0].name, 'consume_free_allowance');
});

test('an RPC error fails closed with AccessUnavailableError', async () => {
  const client = fakeClient({ consume_free_allowance: { data: null, error: { message: 'down' } } });
  const access = createFreeAccess({ client, isExempt: never });
  await assert.rejects(() => access.consume(req, 'situation', 's1'), (error) => {
    assert.ok(error instanceof AccessUnavailableError);
    assert.equal(error.status, 503);
    assert.equal(error.code, 'ACCESS_UNAVAILABLE');
    assert.equal(error.message, 'Încearcă din nou peste puțin timp.');
    return true;
  });
  const thrower = { rpc: async () => { throw new Error('network'); } };
  await assert.rejects(() => createFreeAccess({ client: thrower, isExempt: never }).check(req, 'situation', 's'), AccessUnavailableError);
});

test('exempt accounts behave as Premium without any RPC call', async () => {
  const client = fakeClient();
  const access = createFreeAccess({ client, isExempt: () => true });
  assert.deepEqual(await access.check(req, 'situation', 's1'), { allowed: true, reason: 'premium' });
  assert.deepEqual(await access.consume(req, 'situation', 's1'), { allowed: true, reason: 'premium' });
  assert.deepEqual(await access.require(req, 'situation', 's1', { consume: true }), { reason: 'premium' });
  await access.release(req, 'situation', 's1');
  const status = await access.status(req);
  assert.equal(status.premium, true);
  assert.equal(status.situation, 'available');
  assert.equal(client.calls.length, 0);
});

test('release calls release_free_allowance and never throws', async () => {
  const client = fakeClient({ release_free_allowance: { data: null, error: null } });
  const access = createFreeAccess({ client, isExempt: never });
  await access.release(req, 'situation', 's1');
  assert.deepEqual(client.calls[0], { name: 'release_free_allowance', args: { p_user: 'u1', p_feature: 'situation', p_session: 's1' } });
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args[0]);
  try {
    await createFreeAccess({ client: fakeClient({ release_free_allowance: { data: null, error: { message: 'x' } } }), isExempt: never }).release(req, 'situation', 's1');
    await createFreeAccess({ client: { rpc: async () => { throw new Error('boom'); } }, isExempt: never }).release(req, 'situation', 's1');
  } finally { console.warn = originalWarn; }
  assert.deepEqual(warnings, ['FREE_ACCESS_RELEASE_FAILED', 'FREE_ACCESS_RELEASE_FAILED']);
});

const sqlStatus = {
  premium: false,
  premiumUntil: null,
  situation: { used: false, sessionId: null },
  free_dialog: { used: true, sessionId: 'd1' },
  live_trial: { used: true, sessionId: 'l1' },
  pronunciation: { used: true, sessionId: 'r1' },
};

test('status maps the SQL jsonb to the app AccessStatus', async () => {
  const client = fakeClient({ free_allowance_status: { data: sqlStatus, error: null } });
  const status = await createFreeAccess({ client, isExempt: never }).status(req);
  assert.deepEqual(status, {
    premium: false,
    premiumUntil: null,
    situation: 'available',
    freeDialog: 'used',
    liveTrial: 'used',
    pronunciationToday: 'used',
    trialSessionIds: { freeDialog: 'd1', liveTrial: 'l1' },
    pronunciationRoundId: 'r1',
  });
  assert.deepEqual(client.calls[0], { name: 'free_allowance_status', args: { p_user: 'u1' } });
});

test('GET /api/account/access returns the status and requires authentication', async () => {
  const auth = require('./middleware/authSupabaseUser');
  auth.requireAuth = (request, res, next) => {
    const id = request.headers.authorization;
    if (!id) return res.status(401).json({ error: 'Auth' });
    request.userId = id;
    next();
  };
  const client = fakeClient({ free_allowance_status: { data: sqlStatus, error: null } });
  const instance = createFreeAccess({ client, isExempt: never });
  freeAccessModule.getFreeAccess = () => instance;
  const app = express();
  app.use('/api/account', require('./routes/account'));
  const fetch = inProcessFetch(app);
  assert.equal((await fetch('http://local/api/account/access')).status, 401);
  const response = await fetch('http://local/api/account/access', { headers: { Authorization: 'u9' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json();
  assert.equal(body.freeDialog, 'used');
  assert.equal(body.trialSessionIds.freeDialog, 'd1');
  assert.equal(body.trialSessionIds.liveTrial, 'l1');
  assert.equal(client.calls[0].args.p_user, 'u9');
});
