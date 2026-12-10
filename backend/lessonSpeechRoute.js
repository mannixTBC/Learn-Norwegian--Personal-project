'use strict';
const express = require('express');
const {pipeline} = require('node:stream/promises');
const {lessonSpeech} = require('./lessonSpeech');
const {lessonVoiceSelection} = require('./lessonVoiceSelection');
const {requireAuth} = require('./middleware/authSupabaseUser');
const {isAndroidTestUser} = require('./androidTestAccess');
const {createPronunciationLimit} = require('./pronunciationLimit');
const router = express.Router();

// Every generated line spends Cartesia credits: signed-in accounts only, with a
// per-user ceiling far above what a learner plays (a lesson is ~40 lines).
const allowCall = createPronunciationLimit({perMinute: 90, perDay: 2500});
router.use(requireAuth, (req, res, next) => (allowCall(req.userId, isAndroidTestUser(req))
  ? next()
  : res.status(429).json({error: 'Ai ascultat foarte multe replici. Încearcă din nou puțin mai târziu.', code: 'SPEECH_RATE_LIMIT'})));

// Lesson audio has its own validated course catalog. It does not publish or
// unlock AI tutors for language pairs whose tutoring adapters are not released.
router.get('/', async (req, res, next) => {
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  try {
    const {text, voice, learningLanguage} = req.query;
    const selection = lessonVoiceSelection(learningLanguage, voice);
    const result = await lessonSpeech({text, voice, ...selection,
      stream: req.query.stream === '1', signal: controller.signal});
    res.set(result.headers);
    if (result.stream) await pipeline(result.stream, res);
    else res.send(result.audio);
  } catch (error) {
    if (!res.headersSent) next(error);
    else res.destroy();
  }
});
module.exports = router;
