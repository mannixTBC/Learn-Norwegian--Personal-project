const { inProcessFetch } = require('../testSupport');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const curriculumCatalog = require('../voiceCatalog.json');
// Locate the technology scenario by its semantic identity; lesson numbers
// change when new teaching and consolidation stages are inserted.
const [technologyLessonId, technologyLesson] = Object.entries(curriculumCatalog.B2)
  .find(([, lesson]) => lesson.uid === 'b2-decizii-tehnologie');
const technologyFollowUp = technologyLesson.conversationPrompts[1];

const auth = require('../middleware/authSupabaseUser');
const openai = require('../openai');
const chatUsage = require('../chatUsage');

const originalModules = {
  requireAuth: auth.requireAuth,
  getOpenAI: openai.getOpenAI,
  isOpenAIConfigured: openai.isOpenAIConfigured,
  consumeChatQuota: chatUsage.consumeChatQuota,
  recordChatUsage: chatUsage.recordChatUsage,
};

const providerCalls = [];
const providerOptions = [];
const usageCalls = [];
let providerMode = 'valid';
let quotaCalls = 0;

auth.requireAuth = (req, res, next) => {
  const token = req.headers.authorization;
  if (!['Bearer user-a', 'Bearer user-b'].includes(token)) return res.status(401).json({ error: 'Autentificare necesară.' });
  req.userId = token.slice(7);
  req.accessToken = `access-${req.userId}`;
  return next();
};
openai.isOpenAIConfigured = () => true;
openai.getOpenAI = () => ({
  chat: {
    completions: {
      create: async (request, options) => {
        providerCalls.push(request);
        providerOptions.push(options);
        if(providerMode==='practice'){
          const data=JSON.parse(request.messages.at(-1).content);
          const body=data.turns?{question:data.done?'':'Hva gjør du på dag '+(data.turns.length+1)+'?',feedback:data.turns.length?'Ai folosit expresia.':'',used:true}:
            {answer:'Jeg får ikke låst døren.',translation:'Nu pot încuia ușa.'};
          return {choices:[{finish_reason:'stop',message:{content:JSON.stringify(body)}}]};
        }
        if (providerMode === 'throw') throw new Error('upstream failed');
        if (providerMode === 'refusal') return {
          choices: [{ finish_reason: 'stop', message: { refusal: 'refused', content: '' } }],
          usage: { prompt_tokens: 20, completion_tokens: 2, total_tokens: 22 },
        };
        if (providerMode === 'invalid') return {
          choices: [{ finish_reason: 'length', message: { content: '{' } }],
          usage: { prompt_tokens: 20, completion_tokens: 2, total_tokens: 22 },
        };
        if (providerMode === 'reject') return {
          choices: [{
            finish_reason: 'stop',
            message: { content: JSON.stringify({ coach:null, correctionConfidence: 'none', complete: false, evidence: [], coveredQuestions: [],
              understood: false,
              intent: 'unclear',
              advanceTurn: false,
              reply: 'Jeg forstod ikke helt. Prøv igjen.',
              question: 'Hva heter du?',
              questionTranslation: 'Cum te numești?',
              suggestions: [
                { answer: 'Jeg heter Ana.', translation: 'Mă numesc Ana.' },
                { answer: 'Navnet mitt er Mihai.', translation: 'Numele meu este Mihai.' },
              ],
              correction: null,
              memory: null,
            }) },
          }],
          usage: { prompt_tokens: 80, completion_tokens: 14, total_tokens: 94 },
        };
        if (providerMode === 'stay') return {
          choices: [{
            finish_reason: 'stop',
            message: { content: JSON.stringify({ coach:null, correctionConfidence: 'none', complete: false, evidence: [], coveredQuestions: [],
              understood: true,
              intent: 'other',
              advanceTurn: false,
              reply: 'Jeg forstår. Ta den tiden du trenger.',
              question: 'Hva heter du?',
              questionTranslation: 'Cum te numești?',
              suggestions: [
                { answer: 'Jeg heter Ana.', translation: 'Mă numesc Ana.' },
                { answer: 'Navnet mitt er Mihai.', translation: 'Numele meu este Mihai.' },
              ],
              correction: null,
              memory: null,
            }) },
          }],
          usage: { prompt_tokens: 80, completion_tokens: 18, total_tokens: 98 },
        };
        if (providerMode === 'semantic-stop') return {
          choices: [{
            finish_reason: 'stop',
            message: { content: JSON.stringify({ coach:null, correctionConfidence: 'none', complete: false, evidence: [], coveredQuestions: [],
              understood: true,
              intent: 'stop',
              advanceTurn: false,
              reply: 'Det er helt greit. Vi avslutter her.',
              question: null,
              questionTranslation: null,
              suggestions: [],
              correction: null,
              memory: null,
            }) },
          }],
          usage: { prompt_tokens: 80, completion_tokens: 12, total_tokens: 92 },
        };
        return {
          choices: [{
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({ coach:null, correctionConfidence: 'none', complete: false, evidence: [], coveredQuestions: [],
                understood: true,
                intent: 'answer',
                advanceTurn: true,
                reply: 'Det høres bra ut.',
                question: technologyFollowUp[0],
                questionTranslation: technologyFollowUp[1],
                suggestions: [
                  { answer: 'Data kan bli misbrukt.', translation: 'Datele pot fi folosite abuziv.' },
                  { answer: 'Noen kan miste kontroll over dataene sine.', translation: 'Unii pot pierde controlul asupra datelor lor.' },
                ],
                correction: null,
                memory: 'Eleven synes kunstig intelligens er nyttig.',
              }),
            },
          }],
          usage: { prompt_tokens: 120, completion_tokens: 18, total_tokens: 138 },
        };
      },
    },
  },
});
chatUsage.consumeChatQuota = async () => {
  quotaCalls += 1;
  return { allowed: true, remaining: 23, limit: 24, source: 'test' };
};
chatUsage.recordChatUsage = async (_req, usage) => {
  usageCalls.push(usage);
};

const router = require('./chat');

// The router captured the test doubles above. Restore shared module exports for
// other tests that may load these modules in the same Node process.
Object.assign(auth, { requireAuth: originalModules.requireAuth });
Object.assign(openai, {
  getOpenAI: originalModules.getOpenAI,
  isOpenAIConfigured: originalModules.isOpenAIConfigured,
});
Object.assign(chatUsage, {
  consumeChatQuota: originalModules.consumeChatQuota,
  recordChatUsage: originalModules.recordChatUsage,
});

const decodeSession = (token) => JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'));

test('catalogul complet permite sesiuni semnate pentru toate lectiile si directiile', () => {
  const savedSecret = process.env.CHAT_SESSION_SECRET;
  process.env.CHAT_SESSION_SECRET = 'catalog-test-secret';
  const tutor = require('../chatTutor');
  try {
    for (const [level, lessons] of Object.entries(curriculumCatalog)) {
      for (const [id, lesson] of Object.entries(lessons)) {
        for (const pathId of Object.keys(lesson.directions)) {
          const context = tutor.lessonFor({ level, lessonId: Number(id), pathId });
          const { session, opening } = tutor.newSession(context, 'catalog-user');
          assert.ok(opening.reply && opening.question.endsWith('?') && opening.questionTranslation);
          assert.ok(opening.suggestions.length === 0 || opening.suggestions.length === 2);
          assert.equal(tutor.verifySession(tutor.signSession(session), 'catalog-user').context.direction.title, lesson.directions[pathId].title);
        }
      }
    }
  } finally {
    if (savedSecret === undefined) delete process.env.CHAT_SESSION_SECRET; else process.env.CHAT_SESSION_SECRET = savedSecret;
  }
});

test('API chat: sesiune compactă, comenzi locale, un singur apel structurat și erori recuperabile', async () => {
  const saved = {
    secret: process.env.CHAT_SESSION_SECRET,
    key: process.env.OPENAI_API_KEY,
    env: process.env.NODE_ENV,
    netlify: process.env.NETLIFY,
    bypass: process.env.VITE_PREMIUM_DEV_BYPASS,
  };
  process.env.CHAT_SESSION_SECRET = 'route-test-secret-that-is-not-returned';
  process.env.OPENAI_API_KEY = 'provider-key-that-is-not-returned';
  process.env.NODE_ENV = 'production';
  delete process.env.NETLIFY;
  delete process.env.VITE_PREMIUM_DEV_BYPASS;

  providerCalls.length = 0;
  providerOptions.length = 0;
  usageCalls.length = 0;
  quotaCalls = 0;
  providerMode = 'valid';

  const app = express();
  app.use(express.json({ limit: '56kb' }));
  app.use('/api/chat', router);
  const localFetch = inProcessFetch(app);
  const base = `http://127.0.0.1:5000/api/chat`;
  const request = (operation, body, user = 'user-a') => localFetch(`${base}/${operation}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${user}` } : {}) },
    body: JSON.stringify(body),
  });

  try {
    assert.equal((await request('start', { level: 'A1', lessonId: 1 }, null)).status, 401);
    assert.equal((await request('start', { level: 'A1', lessonId: 99 })).status, 400);
    assert.equal((await request('start', { level: 'A1', lessonId: 1, pathId: 'made-up' })).status, 400);
    assert.equal((await request('start', { level: 'A1', lessonId: 1, pathId: 'toString' })).status, 400);
    assert.equal((await request('start', { level: 'A1', lessonId: 1, unexpected: true })).status, 400);

    const startResponse = await request('start', { level: 'B2', lessonId: Number(technologyLessonId), pathId: 'transport' });
    assert.equal(startResponse.status, 200);
    assert.equal(startResponse.headers.get('cache-control'), 'no-store');
    const started = await startResponse.json();
    assert.equal(started.turn, 0);
    assert.equal(started.done, false);
    assert.equal(started.maxTurns, 8);
    assert.equal(started.remainingTurns, 8);
    assert.ok(started.reply);
    assert.ok(started.question);
    assert.ok(started.questionTranslation);
    assert.ok(Array.isArray(started.suggestions));
    assert.equal(started.usage, null);
    assert.equal(providerCalls.length, 0, 'start must not contact OpenAI');
    assert.equal(quotaCalls, 0, 'start must not consume message quota');
    assert.equal(JSON.stringify(started).includes('route-test-secret'), false);
    assert.equal(JSON.stringify(started).includes('provider-key'), false);

    const compact = decodeSession(started.sessionToken);
    assert.equal(compact.level, 'B2');
    assert.equal(compact.lessonId, Number(technologyLessonId));
    assert.equal(compact.pathId, 'transport');
    assert.equal(compact.history.length, 1);
    assert.deepEqual(compact.memory, []);
    assert.equal(JSON.stringify(compact).includes('user-a'), false, 'owner id is one-way protected');
    assert.equal((await request('turn', { sessionToken: started.sessionToken, message: 'Hei' }, 'user-b')).status, 401);
    assert.equal((await request('turn', { sessionToken: `${started.sessionToken}x`, message: 'Hei' })).status, 401);
    assert.equal((await request('turn', { sessionToken: started.sessionToken, message: 'x'.repeat(1601) })).status, 400);
    assert.equal((await request('turn', { sessionToken: started.sessionToken, message: 'Hei', messages: [] })).status, 400);

    const repeated = await (await request('turn', { sessionToken: started.sessionToken, message: 'Repetă' })).json();
    assert.equal(repeated.question, started.question);
    assert.equal(repeated.turn, 0);
    const helped = await (await request('turn', { sessionToken: repeated.sessionToken, message: 'Ajută-mă' })).json();
    assert.match(helped.reply, /Întrebarea înseamnă|Poți/);
    assert.equal(helped.turn, 0);
    assert.equal(providerCalls.length, 0);
    assert.equal(quotaCalls, 0);

    const firstTurn = await request('turn', { sessionToken: helped.sessionToken, message: 'Jeg synes kunstig intelligens er nyttig.' });
    assert.equal(firstTurn.status, 200);
    const first = await firstTurn.json();
    assert.equal(first.turn, 1);
    assert.equal(first.quotaRemaining, 23);
    assert.deepEqual(first.usage, { inputTokens: 120, outputTokens: 18, totalTokens: 138 });
    assert.equal(providerCalls.length, 1);
    assert.equal(quotaCalls, 1);
    assert.equal(usageCalls.length, 1);

    const sent = providerCalls[0];
    assert.equal(sent.model, require('../textModel').textModelSettings('chat').model);
    assert.equal(sent.store, false);
    assert.equal(sent.max_completion_tokens, 1100);
    assert.equal(sent.response_format.type, 'json_schema');
    assert.equal(sent.response_format.json_schema.strict, true);
    assert.equal(sent.response_format.json_schema.schema.additionalProperties, false);
    assert.ok(sent.response_format.json_schema.schema.required.includes('memory'));
    assert.ok(sent.response_format.json_schema.schema.required.includes('understood'));
    assert.ok(sent.response_format.json_schema.schema.required.includes('intent'));
    assert.ok(sent.response_format.json_schema.schema.required.includes('advanceTurn'));
    assert.ok(sent.response_format.json_schema.schema.required.includes('questionTranslation'));
    assert.ok(sent.response_format.json_schema.schema.required.includes('suggestions'));
    assert.deepEqual(providerOptions[0], { timeout: 15_000, maxRetries: 0 });
    assert.ok(sent.messages.length <= 6, 'system + no more than four previous messages + current user');
    assert.match(sent.messages[0].content, /B2/);
    assert.match(sent.messages[0].content, /Transport și logistică/);
    assert.match(sent.messages[0].content, /Nu răspunde în locul elevului/);
    assert.match(sent.messages[0].content, /nu solicita din nou acele informații/);
    assert.match(sent.messages[0].content, /Rămâi în situația lecției/);
    assert.match(sent.messages[0].content, /reacție concretă/);
    assert.match(sent.messages[0].content, /separat de relevanță/i);
    assert.doesNotMatch(sent.messages[0].content, /Salutări și prezentări/);

    const afterFirst = decodeSession(first.sessionToken);
    assert.ok(afterFirst.history.length <= 4);
    assert.equal(afterFirst.turn, 1);
    assert.equal(afterFirst.askedQuestions.length, 2);
    assert.notEqual(afterFirst.askedQuestions[0], afterFirst.askedQuestions[1]);
    assert.deepEqual(afterFirst.memory, ['Eleven synes kunstig intelligens er nyttig.']);
    assert.equal(first.questionTranslation, technologyFollowUp[1]);
    assert.equal(first.suggestions.length, 2);

    providerMode = 'refusal';
    const refused = await request('turn', { sessionToken: first.sessionToken, message: 'La oss fortsette.' });
    assert.equal(providerCalls.length, 2, 'a refusal is not retried');
    assert.equal(refused.status, 502, 'Provider refusal is a service error, not a learner mistake');
    assert.equal((await refused.json()).sessionToken, undefined, 'Failed evaluation never replaces the usable session');
    providerMode = 'invalid';
    const invalid = await request('turn', { sessionToken: first.sessionToken, message: 'Et svar til.' });
    assert.equal(providerCalls.length, 4, 'truncated JSON is retried once');
    assert.equal(quotaCalls, 3, 'under the same charge');
    assert.equal(invalid.status, 502);

    const beforeFailureUsageCalls = usageCalls.length;
    providerMode = 'throw';
    const failed = await request('turn', { sessionToken: first.sessionToken, message: 'Dette feiler.' });
    assert.equal(failed.status, 502);
    assert.equal(usageCalls.length, beforeFailureUsageCalls + 1);
    assert.equal(usageCalls.at(-1), null, 'the quota lease is released even when OpenAI fails');

    const stopped = await (await request('turn', { sessionToken: first.sessionToken, message: 'Stop' })).json();
    assert.equal(stopped.done, true);
    assert.equal(stopped.question, null);
    assert.equal(stopped.turn, 1);
    assert.equal(stopped.remainingTurns, 0);
    assert.equal((await request('turn', { sessionToken: stopped.sessionToken, message: 'Hei' })).status, 409);

    providerMode = 'stay';
    const understoodStart = await (await request('start', { level: 'A1', lessonId: 1 })).json();
    const understoodStay = await (await request('turn', {
      sessionToken: understoodStart.sessionToken,
      message: 'Jeg må tenke litt.',
    })).json();
    assert.equal(understoodStay.turn, 0, 'A clear Norwegian aside can keep the current turn');
    assert.equal(understoodStay.done, false);
    assert.equal(understoodStay.reply, 'Jeg forstår. Ta den tiden du trenger.\nÎntrebarea înseamnă „Cum te numești?”. Răspunde cât poți de simplu.');
    assert.equal(understoodStay.question, understoodStart.question);
    assert.doesNotMatch(understoodStay.reply, /forstod ikke/i);
    assert.equal(decodeSession(understoodStay.sessionToken).history.at(-2).content, 'Jeg må tenke litt.');

    providerMode = 'semantic-stop';
    const refusalStart = await (await request('start', { level: 'A1', lessonId: 1 })).json();
    const naturalStop = await (await request('turn', {
      sessionToken: refusalStart.sessionToken,
      message: 'Jeg skal ikke prøve igjen.',
    })).json();
    assert.equal(naturalStop.turn, 0);
    assert.equal(naturalStop.done, true, 'An understood refusal to continue ends naturally');
    assert.equal(naturalStop.question, null);
    assert.equal(naturalStop.reply, 'Vi avslutter her. Takk for samtalen.');
    assert.equal(decodeSession(naturalStop.sessionToken).history.at(-2).content, 'Jeg skal ikke prøve igjen.');

    providerMode = 'reject';
    const semanticStart = await (await request('start', { level: 'A1', lessonId: 1 })).json();
    const semanticRetry = await (await request('turn', {
      sessionToken: semanticStart.sessionToken,
      message: 'Tilfeldige ord uten mening.',
    })).json();
    assert.equal(semanticRetry.turn, 0, 'A semantically invalid reply does not consume the turn');
    assert.equal(semanticRetry.question, semanticStart.question);
    assert.equal(semanticRetry.done, false);
    assert.match(decodeSession(semanticRetry.sessionToken).history.at(-1).content, /Nu am înțeles sigur/);
    providerMode='practice';
    const prior=quotaCalls;
    const clarification=await (await request('start',{level:'A1',lessonId:22})).json();
    const answered=await (await request('turn',{sessionToken:clarification.sessionToken,message:'Jeg forstår ikke.'})).json();
    assert.equal(answered.turn,1);assert.equal(answered.learning.supportedAnswers,0);
    const slow=await (await request('turn',{sessionToken:answered.sessionToken,message:'Kan du snakke saktere?'})).json();
    assert.equal(slow.turn,2);assert.equal(slow.speechSpeed,.75);
    assert.equal((await request('example',{sessionToken:clarification.sessionToken},'user-b')).status,401);
    const example=await (await request('example',{sessionToken:clarification.sessionToken})).json();
    assert.ok(example.suggestions.length);assert.equal(example.turn,0);
    const helpedExample=await (await request('turn',{sessionToken:example.sessionToken,message:'Jeg forstår ikke.'})).json();
    assert.equal(helpedExample.learning.supportedAnswers,1);assert.equal(helpedExample.learning.goals[0].status,'supported');
    assert.equal(quotaCalls,prior);
    const mission=await (await request('start',{level:'B1',lessonId:12})).json();
    assert.match(mission.question,/dør/iu);
    const generated=await (await request('example',{sessionToken:mission.sessionToken})).json();
    assert.equal(generated.question,mission.question);assert.equal(generated.suggestions.length,1);assert.equal(generated.suggestions[0].answer,'Jeg får ikke låst døren.');
    assert.equal((await request('example',{sessionToken:generated.sessionToken})).status,200);
    const replayExample=await (await request('turn',{sessionToken:generated.sessionToken,message:'Repetă'})).json();
    assert.deepEqual(replayExample.suggestions,generated.suggestions);
    assert.equal(replayExample.turn,0);
    assert.equal(quotaCalls,prior+1);
    const exercise={level:'A1',notes:[{quote:'jeg gå',suggestion:'jeg går'}],turns:[]};
    assert.equal((await request('rehearsal',exercise,null)).status,401);
    for(const extra of [{level:'Z1'},{notes:[]},{turns:[{question:'?',answer:''}]},{score:true},{turns:[1,2,3,4]}])
      assert.equal((await request('rehearsal',{...exercise,...extra})).status,400);
    for(let i=0;i<=3;i++){
      const result=await (await request('rehearsal',exercise)).json();
      assert.equal(result.done,i===3);assert.equal(result.used,i>0);
      assert.equal(result.question===null,i===3);
      if(i<3)exercise.turns.push({question:result.question,answer:'Jeg går hjem.'});
    }
    assert.equal(quotaCalls,prior+5);
  } finally {
    for (const [key, value] of Object.entries({
      CHAT_SESSION_SECRET: saved.secret,
      OPENAI_API_KEY: saved.key,
      NODE_ENV: saved.env,
      NETLIFY: saved.netlify,
      VITE_PREMIUM_DEV_BYPASS: saved.bypass,
    })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
