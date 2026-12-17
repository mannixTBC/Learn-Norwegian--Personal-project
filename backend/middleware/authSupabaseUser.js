/**
 * Middleware de autentificare pentru rutele protejate ale backend-ului.
 *
 * Extrage JWT-ul din antetul `Authorization: Bearer <token>`, îl verifică
 * prin `supabase.auth.getUser(token)`, și atașează identitatea plus token-ul
 * verificat pe cerere. Token-ul este folosit numai server-side pentru apeluri
 * Supabase care trebuie să ruleze cu `auth.uid()` al utilizatorului.
 * Respinge cu 401 dacă token-ul lipsește sau este invalid.
 *
 * Folosește o instanță Supabase separată (server-side) cu anon key — nu are
 * nevoie de service_role doar pentru a citi identitatea utilizatorului.
 */
const { createClient } = require('@supabase/supabase-js');
const {isAndroidClient}=require('../androidTestAccess');

const SUPABASE_URL = process.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.VITE_SUPABASE_ANON_KEY;

let supabaseAdmin = null;
if (SUPABASE_URL && SUPABASE_ANON_KEY) {
  supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** Returnează clientul Supabase server-side sau null dacă nu e configurat. */
const getSupabase = () => supabaseAdmin;

/**
 * Creează un client izolat pentru un singur utilizator autentificat.
 *
 * Nu folosim `auth.setSession()` pe clientul comun: două cereri simultane ar
 * putea schimba sesiunea una alteia. Antetul este fixat pe această instanță și
 * permite funcțiilor RPC să citească în siguranță `auth.uid()` din JWT.
 */
const getSupabaseForAccessToken = (accessToken) => {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || typeof accessToken !== 'string' || !accessToken) return null;
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
};

/** True dacă Supabase este configurat pentru verificarea pe server. */
const isSupabaseServerConfigured = () => Boolean(supabaseAdmin);

/**
 * Middleware Express: verifică identitatea utilizatorului.
 * Atașează `req.userId` și `req.userEmail` la cerere.
 */
const requireAuth = async (req, res, next) => {
  if (!supabaseAdmin) {
    return res.status(503).json({ error: 'Autentificarea nu este configurată pe server.' });
  }

  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: 'Lipsește token-ul de autentificare.' });
  }

  try {
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !data.user) {
      return res.status(401).json({ error: 'Token invalid sau expirat.' });
    }
    if(data.user.is_anonymous===true)return res.status(403).json({error:'Conectează-te sau creează un cont pentru a continua.',code:'ACCOUNT_REQUIRED'});
    req.verifiedUser = data.user;
    req.userId = data.user.id;
    req.userEmail = data.user.email || null;
    req.accessToken = token;
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Nu am putut verifica identitatea.' });
  }
};

// The turn handler must reserve durable quota with the live-session check
// before starting any model work. Other endpoints keep their getUser check.
async function requireTurnClaims(req, res, next) {
  // Android test access must preserve the authoritative live user check even
  // when the daily-quota RPC (which normally checks the session) is skipped.
  if(isAndroidClient(req))return requireAuth(req,res,next);
  const token = /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1];
  if (!token) return res.status(401).json({error:'Lipsește token-ul de autentificare.'});
  if (!supabaseAdmin) return res.status(503).json({error:'Autentificarea este indisponibilă.'});
  try {
    const {data,error} = await supabaseAdmin.auth.getClaims(token);
    const claims = data?.claims;
    if(!error&&claims?.is_anonymous===true)return res.status(403).json({error:'Conectează-te sau creează un cont pentru a continua.',code:'ACCOUNT_REQUIRED'});
    if (error || !claims?.sub || !claims.session_id || claims.iss !== SUPABASE_URL + '/auth/v1'
        || claims.aud !== 'authenticated' || claims.role !== 'authenticated') {
      return res.status(401).json({error:'Sesiune invalidă sau expirată.'});
    }
    req.userId = claims.sub;
    req.accessToken = token;
    req.checkQuotaSession = true;
    return next();
  } catch {
    return res.status(503).json({error:'Autentificarea este indisponibilă.'});
  }
}

// The caller's id when the token proves it locally (asymmetric signature,
// no network call). Anything else returns null. This never replaces requireAuth.
async function verifiedOwner(req) {
  try {
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1];
    if (!token || !supabaseAdmin) return null;
    const alg = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString()).alg;
    if (typeof alg !== 'string' || alg.startsWith('HS')) return null;
    const {data,error} = await supabaseAdmin.auth.getClaims(token);
    const claims = data?.claims;
    if (error || !claims?.sub || claims.is_anonymous === true || claims.iss !== SUPABASE_URL + '/auth/v1'
        || claims.aud !== 'authenticated' || claims.role !== 'authenticated') return null;
    return claims.sub;
  } catch { return null; }
}

module.exports = {
  verifiedOwner,
  requireTurnClaims,
  requireAuth,
  getSupabase,
  getSupabaseForAccessToken,
  isSupabaseServerConfigured,
};
