const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {createAiEvaluatorForRequest, same} = require('./conversation-v2/aiIntegration.mjs');
const {freeConversations} = require('./conversation-v2/freeCatalog.mjs');
const {createSession} = require('./conversation-v2/engine.mjs');

const scenario = freeConversations.find(s => s.level === 'A1' && s.learningLanguage === 'nb');
const owner = randomUUID();
const reply = {reply:'Hei! Hva liker du?', coach:null, languageNotes:[], remember:[], levelNote:null};

// One streamed model answer per call; gate, when given, holds the stream open.
function fixture() {
  const state = {calls:0, quota:0, usage:[], aborted:0, events:[]};
  const client = {chat:{completions:{create:async (request, options) => {
    state.calls++;
    options?.signal?.addEventListener('abort', () => { state.aborted++; });
    const content = JSON.stringify(state.reply || reply);
    if (!request.stream) return {choices:[{finish_reason:'stop', message:{content}}], usage:{prompt_tokens:10, completion_tokens:5}};
    return (async function*() {
      yield {choices:[{delta:{content:content.slice(0, 30)}}]};
      if (state.gate) await state.gate;
      yield {choices:[{delta:{content:content.slice(30)}, finish_reason:'stop'}]};
      yield {choices:[], usage:{prompt_tokens:10, completion_tokens:5}};
    })();
  }}}};
  const factory = createAiEvaluatorForRequest({enabled:true, getClient:() => client, getSettings:() => ({model:'mock'}),
    consumeQuota:async () => { state.quota++; }, recordUsage:async (req, usage) => { state.usage.push(usage); },
    aheadKey:req => req.key, onAhead:event => state.events.push(event)});
  const session = createSession({scenario, ownerId:owner, sessionId:randomUUID(), supportLanguage:'ro', mode:'free', variantId:scenario.defaultVariantId || scenario.variants[0].id, now:Date.now()});
  const command = text => ({type:'turn', commandId:randomUUID(), expectedRevision:session.revision, text, source:'voice'});
  const output = () => {
    const seen = [];
    const note = name => (...args) => { seen.push([name, ...args.slice(-1)]); };
    return {seen, stream:{mark:note('mark'), preview:note('preview'), start:note('start'), more:note('more'), finishSpeech:note('finishSpeech')}};
  };
  return {state, factory, session, command, output};
}

test('equal JSON is equal whatever the order of its keys', () => {
  assert.equal(same({a:1, b:[{c:null, d:'x'}]}, {b:[{d:'x', c:null}], a:1}), true);
  assert.equal(same({a:1}, {a:1, b:undefined}), false);
  assert.equal(same([1, 2], {0:1, 1:2}), false);
});

test('a turn uses the evaluation begun ahead of it, once, and pays for it once', async () => {
  const {state, factory, session, command, output} = fixture();
  let open; state.gate = new Promise(resolve => { open = resolve; });
  const turn = command('Jeg liker fisk.');
  factory.prestart('k', {scenario, session, command:turn});
  while (!state.calls) await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.quota, 0);
  const {seen, stream} = output();
  // The stored session comes back with its keys in another order.
  const stored = Object.fromEntries(Object.entries(structuredClone(session)).reverse());
  const result = factory({userId:owner, key:'k'})({scenario, session:stored, command:structuredClone(turn), stream});
  await new Promise(resolve => setImmediate(resolve));
  open();
  const evaluation = await result;
  assert.equal(evaluation.reply, reply.reply);
  assert.equal(state.calls, 1);
  assert.equal(state.quota, 1);
  assert.equal(seen.some(([name]) => name === 'start'), true);
  assert.equal(seen.some(([name, stage]) => name === 'mark' && stage === 'early'), true);
  assert.deepEqual(state.events.map(e => e.used), [true]);
  assert.equal(state.usage[0].prompt_tokens, 10);
  // Nothing is left for a second turn.
  await factory({userId:owner, key:'k'})({scenario, session, command:command('Hei.'), stream:output().stream});
  assert.equal(state.calls, 2);
});

test('other words, another session or another link start the turn afresh and stop the one begun', async () => {
  for (const change of ['text', 'session', 'key']) {
    const {state, factory, session, command, output} = fixture();
    let open; state.gate = new Promise(resolve => { open = resolve; });
    const turn = command('Jeg liker fis');
    factory.prestart('k', {scenario, session, command:turn});
    while (!state.calls) await new Promise(resolve => setImmediate(resolve));
    const real = change === 'text' ? {...turn, text:'Jeg liker fisk.'} : turn;
    const stored = change === 'session' ? {...structuredClone(session), memory:{notes:[], level:'A2'}} : session;
    const result = factory({userId:owner, key:change === 'key' ? 'other' : 'k'})({scenario, session:stored, command:real, stream:output().stream});
    await new Promise(resolve => setImmediate(resolve));
    open();
    await result;
    assert.equal(state.calls, 2, change);
    if (change === 'key') { assert.deepEqual(state.events, []); factory.cancel('k'); }
    else assert.deepEqual(state.events.map(e => e.reason), [change === 'text' ? 'command' : 'session']);
    assert.equal(state.aborted >= 1, true, change);
  }
});

test('a refused quota stops the evaluation begun ahead and shows nothing', async () => {
  const {state, session, command, output} = fixture();
  const {createAiEvaluatorForRequest:create} = require('./conversation-v2/aiIntegration.mjs');
  let aborted = 0;
  const client = {chat:{completions:{create:async (request, options) => {
    options?.signal?.addEventListener('abort', () => { aborted++; });
    return (async function*() { yield {choices:[{delta:{content:'{"reply":"Hei. Hva'}}]}; await new Promise((_, no) => options.signal.addEventListener('abort', () => no(new Error('stop')))); })();
  }}}};
  const factory = create({enabled:true, getClient:() => client, getSettings:() => ({model:'mock'}),
    consumeQuota:async () => { throw Object.assign(new Error('limit'), {status:429}); }, recordUsage:async () => {}, aheadKey:req => req.key});
  const turn = command('Hei.');
  factory.prestart('k', {scenario, session, command:turn});
  await new Promise(resolve => setTimeout(resolve, 20));
  const {seen, stream} = output();
  await assert.rejects(factory({userId:owner, key:'k'})({scenario, session, command:turn, stream}), {code:'V2_QUOTA_EXCEEDED'});
  assert.equal(aborted, 1);
  assert.deepEqual(seen.filter(([name]) => name !== 'mark'), []);
  assert.equal(state.calls, 0);
});
