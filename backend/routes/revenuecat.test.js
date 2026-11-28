const { test } = require('node:test');
const assert = require('node:assert/strict');
const { accountId, planChange, authorized } = require('./revenuecat');

const user = '2d292dfc-3ccf-4766-aad2-47d338bfd3fb';
const now = Date.parse('2026-12-01T00:00:00Z');
const later = now + 30 * 24 * 3600 * 1000;

test('găsește contul Supabase și ignoră ID-urile anonime', () => {
  assert.equal(accountId({ app_user_id: user }), user);
  assert.equal(accountId({ app_user_id: '$RCAnonymousID:abc', aliases: ['$RCAnonymousID:abc', user] }), user);
  assert.equal(accountId({ app_user_id: '$RCAnonymousID:abc' }), null);
});

test('cumpărarea, reînnoirea și anularea păstrează Premium până la expirare', () => {
  for (const type of ['INITIAL_PURCHASE', 'RENEWAL', 'CANCELLATION', 'BILLING_ISSUE']) {
    assert.deepEqual(planChange({ type, expiration_at_ms: later }, now), { plan: 'premium', premiumUntil: new Date(later).toISOString() });
  }
  assert.equal(planChange({ type: 'RENEWAL', expiration_at_ms: now - 1 }, now), null);
  const grace = later + 1000;
  assert.equal(planChange({ type: 'BILLING_ISSUE', expiration_at_ms: later, grace_period_expiration_at_ms: grace }, now).premiumUntil, new Date(grace).toISOString());
});

test('expirarea retrage Premium, iar evenimentele necunoscute nu schimbă nimic', () => {
  assert.deepEqual(planChange({ type: 'EXPIRATION', expiration_at_ms: now - 1000 }, now), { plan: 'free', premiumUntil: new Date(now - 1000).toISOString() });
  assert.equal(planChange({ type: 'TEST' }, now), null);
  assert.equal(planChange({ type: 'TRANSFER' }, now), null);
});

test('antetul de autorizare trebuie să fie exact secretul', () => {
  assert.equal(authorized('Bearer abc', 'Bearer abc'), true);
  assert.equal(authorized('Bearer abd', 'Bearer abc'), false);
  assert.equal(authorized(undefined, 'Bearer abc'), false);
});
