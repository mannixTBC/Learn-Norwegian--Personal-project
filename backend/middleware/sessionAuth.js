'use strict';
// Session check for the website's paid helpers (speech, news, translation).
// Unlike requireAuth it accepts anonymous Supabase sessions, because website
// visitors who "continue as guest" get one; it still turns away callers with
// no session at all and caps each session's calls.
const { getSupabase, requireAuth } = require('./authSupabaseUser');

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

function createSessionLimit({ perMinute = 90, perDay = 2500, now = Date.now } = {}) {
  const calls = new Map();
  return (id) => {
    const time = now();
    for (const [key, stamps] of calls) if (!stamps.length || time - stamps[stamps.length - 1] >= DAY_MS) calls.delete(key);
    const recent = (calls.get(id) || []).filter((stamp) => time - stamp < DAY_MS);
    if (recent.length >= perDay || recent.filter((stamp) => time - stamp < MINUTE_MS).length >= perMinute) {
      calls.set(id, recent);
      return false;
    }
    recent.push(time);
    calls.set(id, recent);
    return true;
  };
}

// <audio src> cannot send headers, so speech GETs may carry the token as ?token=.
function sessionToken(headers = {}, query = {}) {
  const header = headers.authorization || headers.Authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7);
  return typeof query.token === 'string' && query.token ? query.token : null;
}

/** Returns {status, error} on refusal, or {userId} for a live session within its limit. */
async function checkSession(token, allow) {
  if (!token) return { status: 401, error: 'Lipsește token-ul de autentificare.' };
  const supabase = getSupabase();
  if (!supabase) return { status: 503, error: 'Autentificarea nu este configurată pe server.' };
  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user) return { status: 401, error: 'Token invalid sau expirat.' };
    if (allow && !allow(data.user.id)) return { status: 429, error: 'Prea multe cereri. Încearcă din nou puțin mai târziu.' };
    return { userId: data.user.id };
  } catch (_error) {
    return { status: 401, error: 'Nu am putut verifica identitatea.' };
  }
}

function requireSession(options) {
  const allow = createSessionLimit(options);
  return async (req, res, next) => {
    // A mobile helper needs an account. Web guests still need a verified
    // Supabase session. Both share a single limit per user and endpoint.
    if (['android', 'ios'].includes(req.get('X-NordLingo-Client'))) {
      return requireAuth(req, res, () => allow(req.userId)
        ? next()
        : res.status(429).json({ error: 'Prea multe cereri. Încearcă din nou puțin mai târziu.' }));
    }
    const result = await checkSession(sessionToken(req.headers, req.method === 'GET' ? req.query : {}), allow);
    if (result.error) return res.status(result.status).json({ error: result.error });
    req.userId = result.userId;
    return next();
  };
}

module.exports = { createSessionLimit, sessionToken, checkSession, requireSession };
