// nordlingo-language-context-v1
const express = require('express');
const { isNetlifyRuntime } = require('../voiceAudioCache');
const { cartesiaConfigured } = require('../cartesiaSpeech');
const { cartesiaSpeaks } = require('../providers/speech');
const router = express.Router();

router.get('/status', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const openai = Boolean(process.env.OPENAI_API_KEY);
  res.json({
    configured: openai,
    androidTestAccessEnabled: process.env.ANDROID_TEST_UNLIMITED==='true',
    providers: { openai, cartesia: !cartesiaSpeaks() || cartesiaConfigured() },
    questionAudioCache: isNetlifyRuntime() ? 'netlify' : 'local',
  });
});
module.exports = router;
