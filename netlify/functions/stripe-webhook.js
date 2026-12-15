/**
 * Webhook Stripe — sincronizează starea abonamentului în Supabase.
 *
 * NECESITĂ o Netlify function separată (nu trece prin Express) deoarece Stripe
 * verifică semnătura webhook-ului pe corpul RAW al cererii, iar `express.json()`
 * l-ar altera. Acest handler primește raw body-ul intact.
 *
 * Folosește SUPABASE_SERVICE_ROLE_KEY (server-side only) pentru a scrie în
 * tabelele `customers`, `subscriptions` și `profiles` ocolind RLS.
 *
 * Redirect în netlify.toml: /api/stripe-webhook → /.netlify/functions/stripe-webhook
 *
 * Evenimente gestionate:
 *  - checkout.session.completed        → sincronizează abonamentul confirmat
 *  - customer.subscription.created     → upsert subscription
 *  - customer.subscription.updated     → upsert subscription + plan
 *  - customer.subscription.deleted     → recalculează drepturile rămase
 */
const Stripe = require('stripe');
const { createClient } = require('@supabase/supabase-js');

const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY;
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET;
const SUPABASE_URL = process.env.VITE_SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const stripe = STRIPE_SECRET_KEY ? Stripe(STRIPE_SECRET_KEY) : null;

/** True dacă webhook-ul are toate dependențele configurate. */
const isConfigured = () => Boolean(stripe && STRIPE_WEBHOOK_SECRET && SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);

/** Stări de abonament Stripe care înseamnă „Premium activ”. */
const ACTIVE_STATUSES = new Set(['active', 'trialing']);

/**
 * Sincronizează un obiect subscription Stripe în Supabase.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {object} subscription Obiectul Subscription de la Stripe.
 */
const syncSubscription = async (supabase, subscription, event, checkoutUser) => {
  const customerId = subscription.customer?.id || subscription.customer;
  let owner = subscription.metadata?.userId || checkoutUser;
  if (!owner) {
    const { data, error } = await supabase.from('customers').select('user_id')
      .eq('stripe_customer_id', customerId).maybeSingle();
    if (error) throw error;
    owner = data?.user_id;
  }
  if (!owner) throw Error('Stripe customer mapping pending');
  const item = subscription.items?.data?.[0];
  const end = subscription.current_period_end || item?.current_period_end;
  const { error } = await supabase.rpc('nl_apply_billing_event', {
    p_owner: owner, p_provider: 'stripe', p_subscription: subscription.id,
    p_event_id: event.id, p_event_ms: event.created * 1000,
    p_active: ACTIVE_STATUSES.has(subscription.status),
    p_until: end ? new Date(end * 1000).toISOString() : null,
    p_details: { customer: customerId, price: item?.price?.id || null, status: subscription.status,
      cancel_at_period_end: Boolean(subscription.cancel_at_period_end) },
  });
  if (error) throw error;
};

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }
  if (!isConfigured()) {
    console.warn('[stripe-webhook] Lipsește configurarea (STRIPE_SECRET_KEY/WEBHOOK_SECRET/SUPABASE_SERVICE_ROLE_KEY).');
    return { statusCode: 503, body: 'Webhook neconfigurat.' };
  }

  const sig = event.headers['stripe-signature'] || event.headers['Stripe-Signature'];
  let received;
  try {
    // Stripe verifică semnătura pe raw body; Netlify îl pune în event.body (string).
    received = stripe.webhooks.constructEvent(event.body, sig, STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.warn('[stripe-webhook] Semnătură invalidă:', err.message);
    return { statusCode: 400, body: `Webhook Error: ${err.message}` };
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    switch (received.type) {
      case 'checkout.session.completed': {
        const session = received.data.object;
        if (session.mode === 'subscription' && session.subscription) {
          const id = session.subscription.id || session.subscription;
          const subscription = await stripe.subscriptions.retrieve(id);
          await syncSubscription(supabase, subscription, received, session.client_reference_id || session.metadata?.userId);
        }
        break;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        // Stripe event timestamps have second precision. Read current state for
        // created/updated deliveries, including out-of-order events in one second.
        const object = received.data.object;
        const subscription = received.type === 'customer.subscription.deleted'
          ? object : await stripe.subscriptions.retrieve(object.id);
        await syncSubscription(supabase, subscription, received);
        break;
      }
      default:
        // Eveniment negestionat — confirmăm primirea fără acțiune.
        break;
    }

    return { statusCode: 200, body: JSON.stringify({ received: true }) };
  } catch (err) {
    console.error('[stripe-webhook] Eroare procesare:', err.message);
    return { statusCode: 500, body: 'Eroare internă.' };
  }
};
