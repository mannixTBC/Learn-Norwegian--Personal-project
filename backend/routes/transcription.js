// nordlingo-language-context-v1
const {requireTranscriptionLanguage} = require('../languageContext');
const express = require('express');
const {isAndroidTestUser}=require('../androidTestAccess');
const { requireAuth } = require('../middleware/authSupabaseUser');
const { deepgramEnabled, languageCode, validateAudio, transcribeDeepgram, createTranscriptionGuard } = require('../deepgramTranscription');
const router = express.Router();
const speech = require('../dialogueSpeech');
const reserve = createTranscriptionGuard();
// Only a dialogue names its conversation; lesson dictation is never counted.
const conversation = body => (typeof body?.conversationId === 'string' && body.conversationId.length === 36 ? body.conversationId : undefined);
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.use(requireAuth);

router.post('/', async (req, res) => {
  let release;
  const controller = new AbortController();
  const disconnected = () => { if (!res.writableEnded) controller.abort(); };
  res.on('close', disconnected);
  try {
    const audio = validateAudio(req.body);
    const language = languageCode(requireTranscriptionLanguage(req.body.language));
    if (!deepgramEnabled()) return res.status(503).json({ error: 'Transcrierea Deepgram nu este încă activată.', code: 'STT_NOT_CONFIGURED' });
    release = reserve(req.userId,isAndroidTestUser(req));
    const result = await transcribeDeepgram({ ...audio, language, signal: controller.signal });
    speech.note(req.userId, conversation(req.body), result.duration);
    if (!controller.signal.aborted) res.json(result);
  } catch (error) {
    if (!controller.signal.aborted) res.status(error.status || 502).json({
      error: error.status ? error.message : 'Transcrierea nu este disponibilă momentan.',
      code: error.code || 'STT_UNAVAILABLE',
    });
  } finally {
    release?.(); res.off('close', disconnected);
  }
});
router.post('/live', (req,res,next)=>{
  try {
    if(!deepgramEnabled() || !process.env.DEEPGRAM_API_KEY)return res.sendStatus(503);
    const language=languageCode(requireTranscriptionLanguage(req.body?.language));
    const ticket=require('../liveDictation').issue(language,reserve(req.userId,isAndroidTestUser(req)),
      seconds=>speech.note(req.userId,conversation(req.body),seconds));
    res.json({ticket});
  } catch(error){res.status(error.status || 503).json({error:error.message});}
});
// The conversation link draws on the same guard as the ticket route.
router.reserve = reserve;
module.exports = router;
