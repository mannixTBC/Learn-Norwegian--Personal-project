// nordlingo-language-context-v1
const {voiceLanguage} = require('../languageContext');
const express = require('express');
const { toAzureWav } = require('../audioConversion');
const { requireAuth } = require('../middleware/authSupabaseUser');
const { isAndroidTestUser } = require('../androidTestAccess');
const { createPronunciationLimit } = require('../pronunciationLimit');
const crypto = require('crypto');
const freeAccess = require('../freeAccess');
// Read lazily so tests (and config changes) can swap the access object.
const getFreeAccess = () => freeAccess.getFreeAccess();

const router = express.Router();

const AZURE_SPEECH_KEY = process.env.AZURE_SPEECH_KEY;
const AZURE_SPEECH_REGION = process.env.AZURE_SPEECH_REGION;
const AZURE_SPEECH_VOICE = process.env.AZURE_SPEECH_VOICE || 'nb-NO-PernilleNeural';
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY;
const MAX_REFERENCE_LENGTH = 500;
const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
const ROUND_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const azureLanguage = () => voiceLanguage().locale;
const ALLOWED_AUDIO_TYPES = new Set([
  'audio/webm',
  'audio/webm;codecs=opus',
  'audio/ogg',
  'audio/ogg;codecs=opus',
  'audio/mp4',
  'audio/mpeg',
  'audio/wav',
  'audio/x-wav',
]);

const extensionFor = (mimeType) => {
  if (mimeType.includes('ogg')) return 'ogg';
  if (mimeType.includes('mp4')) return 'm4a';
  if (mimeType.includes('mpeg')) return 'mp3';
  if (mimeType.includes('wav')) return 'wav';
  return 'webm';
};

const validAzureRegion = () => Boolean(
  AZURE_SPEECH_KEY
  && AZURE_SPEECH_REGION
  && /^[a-z0-9-]+$/i.test(AZURE_SPEECH_REGION),
);

const escapeXml = (value = '') => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;');

const secondsFromTicks = (ticks = 0) => Number(ticks) / 10000000;

// The REST short-audio API returns scores directly on NBest, Words and Phonemes;
// the Speech SDK nests them under PronunciationAssessment. Accept both.
const scoresOf = (item) => (item && item.PronunciationAssessment) || item || {};

const normalizeAzureResult = (payload) => {
  const best = Array.isArray(payload.NBest) ? payload.NBest[0] : null;
  const pronunciation = scoresOf(best);
  const azureWords = best && Array.isArray(best.Words) ? best.Words : [];

  return {
    text: (best && (best.Display || best.Lexical)) || payload.DisplayText || '',
    languageCode: azureLanguage(),
    words: azureWords.map((word) => ({
      text: word.Word || '',
      start: secondsFromTicks(word.Offset),
      end: secondsFromTicks(Number(word.Offset || 0) + Number(word.Duration || 0)),
      accuracyScore: scoresOf(word).AccuracyScore ?? null,
      errorType: scoresOf(word).ErrorType || 'None',
      phonemes: Array.isArray(word.Phonemes)
        ? word.Phonemes.map((phoneme) => ({
          phoneme: phoneme.Phoneme || '',
          accuracyScore: scoresOf(phoneme).AccuracyScore ?? null,
        }))
        : [],
    })),
    assessment: {
      pronunciationScore: pronunciation.PronScore ?? 0,
      accuracy: pronunciation.AccuracyScore ?? 0,
      fluency: pronunciation.FluencyScore ?? 0,
      completeness: pronunciation.CompletenessScore ?? 0,
    },
    provider: 'azure-speech-pronunciation',
  };
};

const evaluateWithAzure = async ({ audio, mimeType, referenceText }) => {
  if (!AZURE_SPEECH_KEY || !AZURE_SPEECH_REGION) return null;
  if (!/^[a-z0-9-]+$/i.test(AZURE_SPEECH_REGION)) {
    throw new Error('Regiunea Azure Speech nu este validă.');
  }

  const isOgg = mimeType.includes('ogg');
  if (!mimeType.includes('wav') && !isOgg) {
    // The app records M4A; Azure needs WAV/OGG. Without ffmpeg, fall back to the next provider.
    audio = await toAzureWav(audio);
    if (!audio) return null;
  }

  const assessmentOptions = Buffer.from(JSON.stringify({
    ReferenceText: referenceText,
    GradingSystem: 'HundredMark',
    Granularity: 'Phoneme',
    Dimension: 'Comprehensive',
    EnableMiscue: true,
  }), 'utf8').toString('base64');
  const endpoint = new URL(`https://${AZURE_SPEECH_REGION}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1`);
  endpoint.searchParams.set('language', azureLanguage());
  endpoint.searchParams.set('format', 'detailed');

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': isOgg ? 'audio/ogg; codecs=opus' : 'audio/wav; codecs=audio/pcm; samplerate=16000',
      'Ocp-Apim-Subscription-Key': AZURE_SPEECH_KEY,
      'Pronunciation-Assessment': assessmentOptions,
    },
    body: audio,
  });

  if (!response.ok) {
    const details = await response.text();
    throw new Error(`Azure Speech a răspuns cu ${response.status}: ${details.slice(0, 300)}`);
  }

  const payload = await response.json();
  if (payload.RecognitionStatus !== 'Success') {
    throw new Error(`Azure Speech nu a recunoscut înregistrarea (${payload.RecognitionStatus || 'NoMatch'}).`);
  }

  return normalizeAzureResult(payload);
};

const synthesizeWithAzure = async ({ text, slow }) => {
  if (!validAzureRegion()) return null;

  const endpoint = `https://${AZURE_SPEECH_REGION}.tts.speech.microsoft.com/cognitiveservices/v1`;
  const ssml = [
    '<speak version="1.0" xml:lang="nb-NO">',
    `<voice name="${escapeXml(AZURE_SPEECH_VOICE)}">`,
    `<prosody rate="${slow ? '-25%' : '0%'}">${escapeXml(text)}</prosody>`,
    '</voice>',
    '</speak>',
  ].join('');
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': AZURE_SPEECH_KEY,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
      'User-Agent': 'NorvegiaTa-Pronunciation',
    },
    body: ssml,
  });

  if (!response.ok) {
    const details = await response.text();
    throw new Error(`Azure Speech TTS a răspuns cu ${response.status}: ${details.slice(0, 300)}`);
  }

  return Buffer.from(await response.arrayBuffer());
};

const transcribeWithElevenLabs = async ({ audio, mimeType }) => {
  if (!ELEVENLABS_API_KEY) return null;
  if (typeof FormData !== 'function' || typeof Blob !== 'function') return null;

  const form = new FormData();
  form.append('file', new Blob([audio], { type: mimeType }), `pronunciation.${extensionFor(mimeType)}`);
  form.append('model_id', 'scribe_v2');
  form.append('language_code', voiceLanguage().transcription);
  form.append('tag_audio_events', 'false');
  form.append('diarize', 'false');
  form.append('timestamps_granularity', 'word');

  const response = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
    method: 'POST',
    headers: { 'xi-api-key': ELEVENLABS_API_KEY },
    body: form,
  });

  if (!response.ok) {
    const details = await response.text();
    throw new Error(`ElevenLabs a răspuns cu ${response.status}: ${details.slice(0, 300)}`);
  }

  const transcript = await response.json();
  return {
    text: transcript.text || '',
    languageCode: transcript.language_code || voiceLanguage().transcription,
    languageProbability: transcript.language_probability || null,
    words: Array.isArray(transcript.words)
      ? transcript.words.filter((word) => word.type === 'word').map((word) => ({
        text: word.text,
        start: word.start,
        end: word.end,
        logprob: word.logprob,
      }))
      : [],
    provider: 'elevenlabs-scribe-v2',
  };
};

router.get('/status', (req, res) => res.json({
  azureConfigured: validAzureRegion(),
  provider: 'azure-speech',
  language: azureLanguage(),
  voice: AZURE_SPEECH_VOICE,
}));

// Both routes spend the Azure Speech quota, so they need an account and a per-user limit.
const allowCall = createPronunciationLimit();
const limitCalls = (req, res, next) => (allowCall(req.userId, isAndroidTestUser(req))
  ? next()
  : res.status(429).json({ error: 'Așteaptă puțin înainte de următoarea înregistrare.', code: 'PRONUNCIATION_RATE_LIMIT' }));

router.post('/model', requireAuth, limitCalls, async (req, res) => {
  const { text = '', slow = false } = req.body || {};
  const normalizedText = typeof text === 'string' ? text.trim() : '';

  if (!normalizedText || normalizedText.length > MAX_REFERENCE_LENGTH) {
    return res.status(400).json({ error: 'Textul pentru modelul de pronunție nu este valid.' });
  }
  if (!validAzureRegion()) {
    return res.status(503).json({
      error: 'Azure Speech nu este configurat încă.',
      fallback: true,
    });
  }

  try {
    const audio = await synthesizeWithAzure({ text: normalizedText, slow: Boolean(slow) });
    res.set({
      'Content-Type': 'audio/mpeg',
      'Cache-Control': 'public, max-age=86400',
      'X-Speech-Provider': 'azure-speech',
      'X-Speech-Voice': AZURE_SPEECH_VOICE,
    });
    return res.send(audio);
  } catch (error) {
    console.warn('[pronunciation] Vocea Azure Speech este indisponibilă:', error.message);
    return res.status(502).json({
      error: 'Azure Speech nu a putut genera modelul audio.',
      fallback: true,
    });
  }
});

router.post('/evaluate', requireAuth, limitCalls, async (req, res) => {
  const { audioBase64, mimeType = 'audio/webm', referenceText = '', roundId } = req.body || {};

  if (!audioBase64 || typeof audioBase64 !== 'string') {
    return res.status(400).json({ error: 'Lipsește înregistrarea audio.' });
  }
  if (typeof referenceText !== 'string' || !referenceText.trim() || referenceText.length > MAX_REFERENCE_LENGTH) {
    return res.status(400).json({ error: 'Fraza de referință nu este validă.' });
  }
  if (!ALLOWED_AUDIO_TYPES.has(mimeType)) {
    return res.status(415).json({ error: 'Formatul audio nu este acceptat.' });
  }
  if (typeof fetch !== 'function') {
    return res.status(503).json({ error: 'Mediul serverului nu poate procesa fișiere audio.', fallback: true });
  }

  if (roundId !== undefined && (typeof roundId !== 'string' || !ROUND_ID.test(roundId))) {
    return res.status(400).json({ error: 'Identificatorul rundei nu este valid.' });
  }

  const cleanBase64 = audioBase64.replace(/^data:[^;]+;base64,/, '');
  const audio = Buffer.from(cleanBase64, 'base64');
  if (!audio.length || audio.length > MAX_AUDIO_BYTES) {
    return res.status(413).json({ error: 'Înregistrarea este goală sau prea mare. Limita este de 30 de secunde.' });
  }

  // Free users get one pronunciation round per UTC day: check before spending Azure quota,
  // consume only once the recording actually contained speech.
  const round = roundId || crypto.randomUUID();
  let access;
  try {
    access = getFreeAccess();
    const decision = await access.check(req, 'pronunciation', round);
    if (!decision.allowed) {
      return res.status(402).json({ error: 'Ai folosit verificarea de azi.', code: 'PREMIUM_REQUIRED', feature: 'pronunciation' });
    }
  } catch (error) {
    if (error?.code === 'ACCESS_UNAVAILABLE') {
      return res.status(503).json({ error: error.message, code: 'ACCESS_UNAVAILABLE' });
    }
    throw error;
  }
  const respond = async (result) => {
    if (result.text?.trim() || result.words?.length) {
      try {
        // "used" here means another round opened meanwhile; the user already has the result, so send it.
        await access.consume(req, 'pronunciation', round);
      } catch (error) {
        console.warn('[pronunciation] Runda nu a putut fi înregistrată:', error.message);
      }
    }
    return res.json(result);
  };

  const providerErrors = [];
  try {
    const azureResult = await evaluateWithAzure({ audio, mimeType, referenceText: referenceText.trim() });
    if (azureResult) return await respond(azureResult);
  } catch (error) {
    providerErrors.push(error.message);
    console.warn('[pronunciation] Azure Speech indisponibil:', error.message);
  }

  try {
    const elevenLabsResult = await transcribeWithElevenLabs({ audio, mimeType });
    if (elevenLabsResult) return await respond(elevenLabsResult);
  } catch (error) {
    providerErrors.push(error.message);
    console.warn('[pronunciation] ElevenLabs indisponibil:', error.message);
  }

  return res.status(503).json({
    error: 'Evaluarea pronunției nu este disponibilă momentan.',
    fallback: true,
    providerErrors: process.env.NODE_ENV === 'development' ? providerErrors : undefined,
  });
});

module.exports = router;
module.exports.normalizeAzureResult = normalizeAzureResult;
