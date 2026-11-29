// nordlingo-language-context-v1
const {addLanguageInstructions,translationInstructions} = require('../languageContext');
const {textModelSettings} = require('../textModel');
const express = require('express');
const {prepareCourseSession}=require('../courseRuntime.cjs');

const { getOpenAI, isOpenAIConfigured } = require('../openai');
const { requireAuth } = require('../middleware/authSupabaseUser');
const { consumeChatQuota, recordChatUsage } = require('../chatUsage');
const {
  MAX_TURNS,
  MAX_MESSAGE_CHARS,
  fail,
  lessonFor,
  newSession,
  signSession,
  verifySession,
  commandFor,
  localTurn,
  buildCompletionRequest,
  parseCompletion,
  finalizeTurn,
  sessionWithAssistantResponse,
  nextSession,
  publicUsage,
  learningSummary,
  feedbackFor,
  situationFor,
} = require('../languageTutors').lesson;

const router = express.Router();

const isLocalDevelopment = (req) => process.env.VITE_PREMIUM_DEV_BYPASS === 'true'
  && process.env.NODE_ENV !== 'production'
  && !process.env.NETLIFY
  && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

const wrap = (handler) => async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    await handler(req, res);
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 502;
    if (status >= 500) console.warn('lesson-chat-failure', { operation: req.path, kind: error.name, status });
    res.status(status).json({ error: status < 500 ? error.message : 'Asistentul nu răspunde momentan. Încearcă din nou.' });
  }
};

const validateKeys = (body, allowed, required = allowed) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail('Cererea nu este validă.');
  const keys = Object.keys(body);
  if (keys.some((key) => !allowed.includes(key)) || required.some((key) => !keys.includes(key))) throw fail('Cererea nu este validă.');
};

const commonResponse = ({ session, reply, question, questionTranslation = null, suggestions = [], correction = null, quotaRemaining, usage = null }) => {
  const context = lessonFor(session);
  session = { ...session, support: { question, questionTranslation, suggestions } };
  return ({
  sessionToken: signSession(session),
  reply,
  question,
  questionTranslation,
  suggestions,
  correction,
  done: session.done,
  turn: session.turn,
  maxTurns: MAX_TURNS,
  remainingTurns: session.done ? 0 : Math.max(0, MAX_TURNS - session.turn),
  ...(Number.isFinite(quotaRemaining) ? { quotaRemaining } : {}),
  usage,
  situation: situationFor(context),
  learning: learningSummary(session, context),
  feedback: session.done ? feedbackFor(session, context) : null,
  speechSpeed: session.speechSpeed || null,
});
};

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (isLocalDevelopment(req)) {
    req.userId = 'local-development';
    return next();
  }
  return requireAuth(req, res, next);
});

// Translation for the V2 conversation screen, moved unchanged from the former
// free-conversation router (same validation, quota, model settings and errors).
const translateFail=(message,status=400)=>Object.assign(new Error(message),{status});
const translateWrap=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){const status=e.status||502;res.status(status).json({error:status<500?e.message:'Nora nu poate răspunde momentan. Încearcă din nou.'});}};
async function completeTranslation(req,messages,json=false){
 if(!isOpenAIConfigured())throw translateFail('Asistentul nu este configurat.',503);
 await consumeChatQuota(req);let completion;
 try{completion=await getOpenAI().chat.completions.create({...textModelSettings('chat'),temperature:.4,max_completion_tokens:1400,store:false,...(json?{response_format:{type:'json_object'}}:{}),messages},{timeout:15000,maxRetries:0});
 const choice=completion?.choices?.[0];if(choice?.finish_reason!=='stop'||choice.message?.refusal||!choice.message?.content)throw translateFail('Răspuns incomplet.',502);return choice.message.content;
 }finally{try{await recordChatUsage(req,completion?.usage||null);}catch(e){console.warn("free-conversation-usage",e.name);}}
}
router.post('/translate',translateWrap(async(req,res)=>{
 const text=req.body?.text;if(typeof text!=='string'||!text.trim()||text.length>1800)throw translateFail('Text invalid.');
 const translation=await completeTranslation(req,[{role:'system',content:translationInstructions()},{role:'user',content:text}]);
 res.json({translation});
}));

/** Starts a signed, short-lived lesson conversation without contacting OpenAI. */
router.post('/start', wrap(async (req, res) => {
  validateKeys(req.body, ['level', 'lessonId', 'pathId', 'activityId'], ['level', 'lessonId']);
  const { level, lessonId, activityId, pathId = 'general' } = req.body;
  const context = lessonFor({ level, lessonId, activityId, pathId });
  if (!context) throw fail('Lecția sau direcția selectată nu este validă.');

  const { session, opening } = newSession(context, req.userId);
  res.json(commonResponse({
    session: await prepareCourseSession(req,session,'information'),
    reply: opening.reply,
    question: opening.question,
    questionTranslation: opening.questionTranslation,
    suggestions: opening.suggestions,
  }));
}));

/** Continues a signed lesson conversation. The client cannot submit or rewrite history. */
router.post('/turn', wrap(async (req, res) => {
  validateKeys(req.body, ['sessionToken', 'message']);
  const { sessionToken } = req.body;
  if (typeof req.body.message !== 'string') throw fail('Mesajul nu este valid.');
  const message = req.body.message.trim();
  if (!message || message.length > MAX_MESSAGE_CHARS || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(message)) {
    throw fail(`Mesajul trebuie să conțină între 1 și ${MAX_MESSAGE_CHARS} de caractere.`);
  }

  const { session, context } = verifySession(sessionToken, req.userId);
  if (session.done || session.turn >= MAX_TURNS) throw fail('Conversația s-a încheiat. Pornește o sesiune nouă.', 409);

  const command = commandFor(message);
  if (command) {
    const result = localTurn(session, context, command);
    return res.json(commonResponse({
      session: result.session,
      reply: result.reply,
      question: result.question,
      questionTranslation: result.questionTranslation,
      suggestions: result.suggestions,
      correction: result.correction,
    }));
  }

  if (!isOpenAIConfigured()) throw fail('Asistentul virtual nu este configurat.', 503);

  const quota = await consumeChatQuota(req);
  let completion = null;
  let result;
  try {
    completion = await getOpenAI().chat.completions.create(
      addLanguageInstructions(buildCompletionRequest(context, session, message)),
      { timeout: 15_000, maxRetries: 0 },
    );
    result = finalizeTurn(parseCompletion(completion), session, context, message);
  } catch (error) {
    throw fail('Asistentul nu răspunde momentan. Încearcă din nou.', 502);
  } finally {
    try {
      await recordChatUsage(req, completion?.usage || null);
    } catch (error) {
      console.warn('lesson-chat-usage-failure', { kind: error.name });
    }
  }

  const updated = result.advanceTurn === true
    ? nextSession(session, message, result)
    : sessionWithAssistantResponse(session, result, result.understood ? message : null);
  res.json(commonResponse({
    session: updated,
    reply: result.reply,
    question: updated.lastQuestion,
    questionTranslation: result.questionTranslation,
    suggestions: result.suggestions,
    correction: result.correction,
    quotaRemaining: quota?.remaining,
    usage: publicUsage(completion?.usage),
  }));
}));

module.exports = router;
