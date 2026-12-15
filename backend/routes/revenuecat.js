/**
 * Webhook RevenueCat — acordă sau retrage Premium pentru abonamentele
 * cumpărate în aplicația mobilă (Google Play / App Store).
 *
 * RevenueCat trimite fiecare schimbare de abonament aici, cu antetul
 * `Authorization` setat la valoarea din REVENUECAT_WEBHOOK_AUTH. Aplicația
 * folosește ID-ul contului Supabase ca `app_user_id`, deci evenimentul spune
 * direct ce profil trebuie actualizat. Scrierea se face cu service_role.
 */
const crypto = require('crypto');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// O plată eșuată sau o anulare lasă accesul până la expirare; doar EXPIRATION îl retrage.
const KEEPS_ACCESS = new Set(['INITIAL_PURCHASE', 'RENEWAL', 'UNCANCELLATION', 'PRODUCT_CHANGE', 'NON_RENEWING_PURCHASE', 'CANCELLATION', 'BILLING_ISSUE', 'SUBSCRIPTION_EXTENDED', 'TEMPORARY_ENTITLEMENT_GRANT']);

const supabaseUrl = process.env.VITE_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const admin = supabaseUrl && serviceRoleKey
  ? createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;

function authorized(header, secret) {
  const given = Buffer.from(String(header || ''));
  const expected = Buffer.from(secret);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/** Contul Supabase al evenimentului; ID-urile anonime RevenueCat nu au profil. */
function accountId(event) {
  return [event.app_user_id, event.original_app_user_id, ...(Array.isArray(event.aliases) ? event.aliases : [])]
    .find((id) => typeof id === 'string' && UUID.test(id)) || null;
}

/**
 * Ce trebuie scris în profil pentru un eveniment, sau null dacă nu schimbă nimic.
 * `premiumUntil: null` înseamnă acces fără dată de sfârșit.
 */
function planChange(event, now = Date.now()) {
  const expires = Math.max(Number(event.expiration_at_ms) || 0, Number(event.grace_period_expiration_at_ms) || 0);
  if (!Number.isSafeInteger(expires) || expires < 0 || expires > 8640000000000000) return null;
  if (event.type === 'CANCELLATION' && event.cancel_reason === 'CUSTOMER_SUPPORT' && expires <= now)
    return { plan: 'free', premiumUntil: expires ? new Date(expires).toISOString() : null };
  if (KEEPS_ACCESS.has(event.type)) {
    if (!expires) return event.type === 'NON_RENEWING_PURCHASE' ? { plan: 'premium', premiumUntil: null } : null;
    return expires > now ? { plan: 'premium', premiumUntil: new Date(expires).toISOString() } : null;
  }
  if (event.type === 'EXPIRATION') return { plan: 'free', premiumUntil: expires ? new Date(expires).toISOString() : null };
  return null;
}

router.post('/', async (req, res) => {
  const secret = process.env.REVENUECAT_WEBHOOK_AUTH;
  if (!secret || !admin) return res.status(503).json({ error: 'Webhook neconfigurat.' });
  if (!authorized(req.headers.authorization, secret)) return res.status(401).json({ error: 'Neautorizat.' });

  const event = req.body && req.body.event;
  if (!event || typeof event.type !== 'string') return res.status(400).json({ error: 'Eveniment nevalid.' });
  const userId = accountId(event);
  const change = planChange(event);
  // Evenimentele fără efect (TEST, TRANSFER, utilizatori anonimi) sunt confirmate ca să nu fie retrimise.
  if (!userId || !change) return res.json({ received: true });

  try {
    const time = event.event_timestamp_ms;
    if (!Number.isSafeInteger(time) || time <= 0 || typeof event.id !== 'string' || !event.id.trim()) {
      return res.status(400).json({ error: 'Eveniment fără ID sau dată validă.' });
    }
    const { error } = await admin.rpc('nl_apply_billing_event', {
      p_owner: userId, p_provider: 'revenuecat',
      p_subscription: [event.store || 'store', event.original_transaction_id || 'default'].join(':'),
      p_event_id: event.id, p_event_ms: time,
      p_active: change.plan === 'premium', p_until: change.premiumUntil,
      p_details: {
        purchase_ms: Number.isSafeInteger(event.purchased_at_ms) ? event.purchased_at_ms : null,
        transaction_id: event.transaction_id || null,
        revoked: change.plan === 'free' && [event.expiration_reason,event.cancel_reason].includes('CUSTOMER_SUPPORT'),
      },
    });
    if (error) throw error;
    return res.json({ received: true });
  } catch (error) {
    console.error('[revenuecat] Eroare procesare:', error.message);
    return res.status(500).json({ error: 'Eroare internă.' });
  }
});

module.exports = router;
module.exports.accountId = accountId;
module.exports.planChange = planChange;
module.exports.authorized = authorized;
