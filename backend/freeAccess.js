const { createClient } = require('@supabase/supabase-js');
const { isAndroidTestUser } = require('./androidTestAccess');

class PremiumRequiredError extends Error {
  constructor(feature) {
    super('Premium required');
    this.name = 'PremiumRequiredError';
    this.status = 402;
    this.code = 'PREMIUM_REQUIRED';
    this.feature = feature;
  }
}

class AccessUnavailableError extends Error {
  constructor() {
    super('Încearcă din nou peste puțin timp.');
    this.name = 'AccessUnavailableError';
    this.status = 503;
    this.code = 'ACCESS_UNAVAILABLE';
  }
}

const PREMIUM_RESULT = Object.freeze({ allowed: true, reason: 'premium' });

const firstRow = (data) => (Array.isArray(data) ? data[0] : data);

const featureState = (value) => (value?.used === true ? 'used' : 'available');

const mapStatus = (raw) => {
  const premium = raw?.premium === true;
  const state = (key) => (premium ? 'available' : featureState(raw?.[key]));
  const trialSessionIds = {};
  if (!premium && raw?.situation?.sessionId) trialSessionIds.situation = raw.situation.sessionId;
  if (!premium && raw?.free_dialog?.sessionId) trialSessionIds.freeDialog = raw.free_dialog.sessionId;
  if (!premium && raw?.live_trial?.used === true && raw.live_trial.sessionId) trialSessionIds.liveTrial = raw.live_trial.sessionId;
  const status = {
    premium,
    premiumUntil: premium ? (raw?.premiumUntil ?? null) : null,
    situation: state('situation'),
    freeDialog: state('free_dialog'),
    liveTrial: state('live_trial'),
    pronunciationToday: state('pronunciation'),
    trialSessionIds,
  };
  if (!premium && raw?.pronunciation?.sessionId) status.pronunciationRoundId = raw.pronunciation.sessionId;
  return status;
};

const exemptStatus = () => mapStatus({ premium: true, premiumUntil: null });

const createFreeAccess = ({ client, isExempt = isAndroidTestUser, voiceMinutes = false } = {}) => {
  // Fail closed: any Supabase error means the allowance cannot be proven.
  const rpc = async (name, args) => {
    let response;
    try {
      response = await client.rpc(name, args);
    } catch {
      throw new AccessUnavailableError();
    }
    if (!response || response.error) throw new AccessUnavailableError();
    return response.data;
  };
  const args = (req, feature, sessionId) => ({ p_user: req.userId, p_feature: feature, p_session: sessionId ?? null });
  const decide = async (name, req, feature, sessionId) => {
    if (isExempt(req)) return { ...PREMIUM_RESULT };
    const row = firstRow(await rpc(name, args(req, feature, sessionId)));
    if (!row || typeof row.allowed !== 'boolean') throw new AccessUnavailableError();
    return { allowed: row.allowed, reason: String(row.reason) };
  };

  const check = (req, feature, sessionId) => decide('check_free_allowance', req, feature, sessionId);
  const consume = (req, feature, sessionId) => decide('consume_free_allowance', req, feature, sessionId);

  const release = async (req, feature, sessionId) => {
    if (isExempt(req)) return;
    try {
      await rpc('release_free_allowance', args(req, feature, sessionId));
    } catch {
      console.warn('FREE_ACCESS_RELEASE_FAILED');
    }
  };

  const requireAccess = async (req, feature, sessionId, { consume: shouldConsume = false } = {}) => {
    const result = await (shouldConsume ? consume : check)(req, feature, sessionId);
    if (!result.allowed) throw new PremiumRequiredError(feature);
    return { reason: result.reason };
  };

  const status = async (req) => {
    if (isExempt(req)) return exemptStatus();
    const raw = await rpc('free_allowance_status', { p_user: req.userId });
    if (!raw || typeof raw !== 'object') throw new AccessUnavailableError();
    const status = mapStatus(raw);
    if (voiceMinutes && status.premium) {
      try { status.voiceMinutes = await rpc('nl_meter_voice', {p_owner:req.userId,p_action:'status'}); }
      catch { console.warn('LIVE_MINUTES_STATUS_FAILED'); }
    }
    return status;
  };

  return { check, consume, release, require: requireAccess, status };
};

let instance = null;
const getFreeAccess = () => {
  if (!instance) {
    const url = process.env.VITE_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new AccessUnavailableError();
    const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    instance = createFreeAccess({ client, voiceMinutes:true });
  }
  return instance;
};

module.exports = { createFreeAccess, getFreeAccess, PremiumRequiredError, AccessUnavailableError };
