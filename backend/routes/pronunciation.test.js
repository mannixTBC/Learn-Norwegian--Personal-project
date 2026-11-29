const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeAzureResult } = require('./pronunciation');

const word = (Word, scores, nested) => ({
  Word,
  Offset: 1800000,
  Duration: 4300000,
  ...(nested ? { PronunciationAssessment: scores } : scores),
  Phonemes: [nested ? { Phoneme: 'h', PronunciationAssessment: { AccuracyScore: 90 } } : { AccuracyScore: 90 }],
});

test('citește scorurile din răspunsul REST Azure (câmpuri directe)', () => {
  const result = normalizeAzureResult({
    RecognitionStatus: 'Success',
    NBest: [{
      Display: 'Hei.',
      AccuracyScore: 95, FluencyScore: 88, CompletenessScore: 100, PronScore: 92,
      Words: [word('Hei', { AccuracyScore: 95, ErrorType: 'None' }, false)],
    }],
  });
  assert.deepEqual(result.assessment, { pronunciationScore: 92, accuracy: 95, fluency: 88, completeness: 100 });
  assert.equal(result.words[0].accuracyScore, 95);
  assert.equal(result.words[0].errorType, 'None');
  assert.deepEqual(result.words[0].phonemes, [{ phoneme: '', accuracyScore: 90 }]);
  assert.equal(result.provider, 'azure-speech-pronunciation');
});

test('citește scorurile și în formatul imbricat al Speech SDK', () => {
  const result = normalizeAzureResult({
    NBest: [{
      Lexical: 'hei',
      PronunciationAssessment: { AccuracyScore: 70, FluencyScore: 60, CompletenessScore: 80, PronScore: 68 },
      Words: [word('hei', { AccuracyScore: 40, ErrorType: 'Mispronunciation' }, true)],
    }],
  });
  assert.deepEqual(result.assessment, { pronunciationScore: 68, accuracy: 70, fluency: 60, completeness: 80 });
  assert.equal(result.words[0].accuracyScore, 40);
  assert.equal(result.words[0].errorType, 'Mispronunciation');
  assert.deepEqual(result.words[0].phonemes, [{ phoneme: 'h', accuracyScore: 90 }]);
});

// --- Free access: one pronunciation round per day -------------------------------------------
const express = require('express');
const { inProcessFetch } = require('../testSupport');

const ROUND = '3f2b8c1e-9a4d-4e57-8b6a-1c2d3e4f5a6b';
const azurePayload = (display, words = [{ Word: 'hei', Offset: 0, Duration: 1000000, AccuracyScore: 90 }]) => ({
  RecognitionStatus: 'Success',
  NBest: [{ Display: display, PronScore: 90, Words: words }],
});

const setup = (t) => {
  const auth = require('../middleware/authSupabaseUser');
  const freeAccess = require('../freeAccess');
  const routePath = require.resolve('./pronunciation');
  const previousRoute = require.cache[routePath];
  const original = {
    requireAuth: auth.requireAuth,
    getFreeAccess: freeAccess.getFreeAccess,
    fetch: global.fetch,
    key: process.env.AZURE_SPEECH_KEY,
    region: process.env.AZURE_SPEECH_REGION,
  };
  const state = {
    checks: [], consumes: [], azureCalls: 0, order: [],
    check: { allowed: true, reason: 'open' },
    consume: { allowed: true, reason: 'open' },
    azure: () => azurePayload('Hei.'),
  };
  t.after(() => {
    auth.requireAuth = original.requireAuth;
    freeAccess.getFreeAccess = original.getFreeAccess;
    global.fetch = original.fetch;
    if (original.key === undefined) delete process.env.AZURE_SPEECH_KEY; else process.env.AZURE_SPEECH_KEY = original.key;
    if (original.region === undefined) delete process.env.AZURE_SPEECH_REGION; else process.env.AZURE_SPEECH_REGION = original.region;
    if (previousRoute) require.cache[routePath] = previousRoute; else delete require.cache[routePath];
  });
  process.env.AZURE_SPEECH_KEY = 'test-key';
  process.env.AZURE_SPEECH_REGION = 'westeurope';
  auth.requireAuth = (req, res, next) => { req.userId = `pron-user-${Math.random()}`; next(); };
  freeAccess.getFreeAccess = () => ({
    check: async (req, feature, id) => {
      state.order.push('check');
      state.checks.push({ feature, id });
      if (state.check instanceof Error) throw state.check;
      return state.check;
    },
    consume: async (req, feature, id) => {
      state.order.push('consume');
      state.consumes.push({ feature, id });
      return state.consume;
    },
  });
  global.fetch = async () => {
    state.azureCalls += 1;
    state.order.push('azure');
    const payload = state.azure();
    if (payload instanceof Error) throw payload;
    return new Response(JSON.stringify(payload), { status: 200 });
  };
  delete require.cache[routePath];
  const app = express();
  app.use(express.json());
  app.use('/api/pronunciation', require('./pronunciation'));
  const fetchApp = inProcessFetch(app);
  const post = (body) => fetchApp('/api/pronunciation/evaluate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ audioBase64: Buffer.from('abc').toString('base64'), mimeType: 'audio/wav', referenceText: 'Hei', ...body }),
  });
  return { state, post };
};

test('o rundă deja folosită azi: 402 PREMIUM_REQUIRED și Azure nu este apelat', async (t) => {
  const { state, post } = setup(t);
  state.check = { allowed: false, reason: 'used' };
  const response = await post({ roundId: ROUND });
  assert.equal(response.status, 402);
  const body = await response.json();
  assert.equal(body.code, 'PREMIUM_REQUIRED');
  assert.equal(body.feature, 'pronunciation');
  assert.equal(state.azureCalls, 0);
  assert.deepEqual(state.consumes, []);
  assert.deepEqual(state.checks, [{ feature: 'pronunciation', id: ROUND }]);
});

test('vorbire evaluată: consume după Azure, cu roundId, răspunsul rămâne neschimbat', async (t) => {
  const { state, post } = setup(t);
  const response = await post({ roundId: ROUND });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.text, 'Hei.');
  assert.equal(body.provider, 'azure-speech-pronunciation');
  assert.deepEqual(state.consumes, [{ feature: 'pronunciation', id: ROUND }]);
  assert.deepEqual(state.order, ['check', 'azure', 'consume']);
});

test('transcriere goală și fără cuvinte: răspuns normal, consume neapelat', async (t) => {
  const { state, post } = setup(t);
  state.azure = () => azurePayload('', []);
  const response = await post({ roundId: ROUND });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).text, '');
  assert.deepEqual(state.consumes, []);
});

test('Azure aruncă: consume neapelat', async (t) => {
  const { state, post } = setup(t);
  state.azure = () => new Error('azure down');
  const response = await post({ roundId: ROUND });
  assert.equal(response.status, 503);
  assert.deepEqual(state.consumes, []);
});

test('consume întoarce used după Azure: rezultatul este totuși trimis', async (t) => {
  const { state, post } = setup(t);
  state.consume = { allowed: false, reason: 'used' };
  const response = await post({ roundId: ROUND });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).text, 'Hei.');
});

test('roundId invalid: 400, fără verificare de acces', async (t) => {
  const { state, post } = setup(t);
  const response = await post({ roundId: 'not-a-uuid' });
  assert.equal(response.status, 400);
  assert.deepEqual(state.checks, []);
  assert.equal(state.azureCalls, 0);
});

test('fără roundId: se folosește un UUID nou pentru verificare și consum', async (t) => {
  const { state, post } = setup(t);
  const response = await post({});
  assert.equal(response.status, 200);
  const id = state.checks[0].id;
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(state.consumes[0].id, id);
});

test('accesul indisponibil: 503 ACCESS_UNAVAILABLE, Azure nu este apelat', async (t) => {
  const { state, post } = setup(t);
  const { AccessUnavailableError } = require('../freeAccess');
  state.check = new AccessUnavailableError();
  const response = await post({ roundId: ROUND });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'ACCESS_UNAVAILABLE');
  assert.equal(state.azureCalls, 0);
});
