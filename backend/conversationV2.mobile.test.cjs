const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {once} = require('node:events');
const express = require('express');
const {createConversationRouter} = require('./conversation-v2/router.mjs');
const {createConversationService, createMemoryRepository} = require('./conversation-v2/service.mjs');
const {createAiEvaluatorForRequest} = require('./conversation-v2/aiIntegration.mjs');
const {levelCheckConversations} = require('./conversation-v2/levelChecks.mjs');
const {freeConversations} = require('./conversation-v2/freeCatalog.mjs');
const {REPORT_SKILLS, levelTestPassMark} = require('./conversation-v2/engine.mjs');

const pick = rows => rows.find(s => s.level === 'A1' && s.learningLanguage === 'nb');
const exam = pick(levelCheckConversations), free = pick(freeConversations);
const catalog = [exam, free];
const owner = randomUUID();
const command = revision => ({commandId:randomUUID(), expectedRevision:revision});

async function fixture(t, repository = createMemoryRepository()) {
  const state = {tokens:0, quota:0, usage:0, trials:[], reports:0, fail:false};
  const client = {chat:{completions:{create:async request => {
    state.reports++;
    assert.equal(request.response_format.json_schema.name, 'conversation_v2_level_report');
    assert.equal(request.store, false);
    const data = JSON.parse(request.messages[1].content);
    assert.equal(data.passed, false);
    assert.equal(data.transcript[1].text, 'Jeg heter Alex.');
    const report = {
      summary:'Ai început conversația.',
      goals:exam.criteria.map(c=>({id:c.id,comment:'Exersează din nou.'})).reverse(),
      skills:REPORT_SKILLS.map(id=>({id,rating:'strong',comment:'Mostră scurtă.'})),
      recommendations:['Adaugă o descriere.'],
    };
    if (state.fail) report.goals.pop();
    return {choices:[{finish_reason:'stop',message:{content:JSON.stringify(report)}}]};
  }}}};
  const evaluateFor = createAiEvaluatorForRequest({
    enabled:true, getClient:()=>client, getSettings:()=>({model:'mock'}),
    consumeQuota:async()=>{state.quota++;}, recordUsage:async()=>{state.usage++;},
  });
  const app = express();
  app.use('/api/conversations/v2',createConversationRouter({
    enabled:true, express, catalog,
    requireAuth:(req,res,next)=>{req.userId=req.get('x-test-owner') || owner; next();},
    access:{
      check:async()=>({allowed:true,reason:'available'}),
      consume:async(req,feature)=>{state.trials.push(feature);return {allowed:true,reason:'trial'};},
      release:async()=>{},
    },
    issueLiveToken:async()=>{state.tokens++;return {value:'mock-realtime',expiresAt:100};},
    serviceForRequest:req=>createConversationService({
      enabled:true, repository, catalog,
      evaluate:async input=>{
        if (input.task === 'report') return evaluateFor(req)(input);
        const criteria = structuredClone(input.session.assessment);
        if (criteria.length) Object.assign(criteria[0],{status:'met',evidence:[
          {messageId:'user:'+input.command.commandId,quote:input.command.text},
        ]});
        return {reply:'Hei!',criteria,languageNotes:[]};
      },
    }),
  }));
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base = 'http://127.0.0.1:'+server.address().port+'/api/conversations/v2/sessions';
  const call = async (path,body,actor=owner)=>{
    const response = await fetch(base+path,{
      method:body?'POST':'GET',
      headers:{'content-type':'application/json','x-test-owner':actor},
      body:JSON.stringify(body),
    });
    return {status:response.status,body:await response.json()};
  };
  const start = async mode=>{
    const s = mode==='scenario'?exam:free;
    const created = await call('',{mode,scenarioId:s.id,scenarioVersion:s.version,
      variantId:s.variants[0].id,supportLanguage:'ro'});
    assert.equal(created.status,201);
    return '/'+created.body.id;
  };
  const finishExam = async ()=>{
    const p = await start('scenario');
    const turn = await call(p+'/turns',{...command(0),source:'text',text:'Jeg heter Alex.'});
    assert.equal(turn.status,200);
    const finish = await call(p+'/finish',command(1));
    assert.equal(finish.status,200);
    return {p,finished:finish.body};
  };
  return {state,call,start,finishExam};
}

test('the mobile LiveKit preference accepts the available Realtime transport once', async t=>{
  const {state,call,start} = await fixture(t);
  const p = (await start('live'))+'/live-token';
  for (const invalid of [{transport:'other'}, {transport:null}, {transport:'livekit',extra:true}]) {
    const r = await call(p,{expectedRevision:0,...invalid});
    assert.equal(r.status,400);
    assert.equal(r.body.code,'INVALID_COMMAND');
  }
  assert.deepEqual(state.trials,[]);
  const token = await call(p,{expectedRevision:0,transport:'livekit'});
  assert.equal(token.status,200);
  assert.deepEqual(token.body,{value:'mock-realtime',expiresAt:100,trial:true,maxSeconds:180});
  assert.equal((await call(p,{expectedRevision:0,transport:'livekit'})).status,400);
  assert.equal(state.tokens,1);
  assert.deepEqual(state.trials,['live_trial']);
});

test('a final report retains server evidence and replays without a second evaluation', async t=>{
  const {state,call,finishExam} = await fixture(t);
  const {p,finished} = await finishExam();
  const request = command(finished.revision);
  const first = await call(p+'/report',request);
  assert.equal(first.status,200);
  assert.equal(first.body.status,'completed');
  assert.deepEqual(first.body.criteria,finished.criteria);
  assert.deepEqual(first.body.outcome,finished.outcome);
  const report = first.body.feedback.report;
  assert.equal(report.goals.length,6);
  assert.equal(report.goals[0].evidence,'Jeg heter Alex.');
  assert.equal(report.goals[1].evidence,null);
  assert.equal(report.skills.length,5);
  assert.ok(report.skills.every(s=>s.rating==='insufficient'));
  assert.equal(levelTestPassMark(6),5);
  assert.deepEqual(await call(p+'/report',request),first);
  assert.deepEqual(await call(p+'/report',command(2)),first);
  assert.deepEqual(await call(p),first);
  assert.equal(state.reports,1);
  assert.equal(state.quota,1);
  assert.equal(state.usage,1);
  assert.deepEqual(state.trials,[]);
});

test('empty, active, unrelated and inaccessible sessions cannot trigger reports', async t=>{
  const {state,call,start} = await fixture(t);
  const p = await start('scenario');
  assert.equal((await call(p+'/report',command(0))).body.code,'SESSION_ACTIVE');
  await call(p+'/finish',command(0));
  assert.equal((await call(p+'/report',command(1))).body.code,'EMPTY_LEVEL_TEST');
  assert.equal((await call(p+'/report',command(1),randomUUID())).status,404);
  const other = await start('free');
  await call(other+'/finish',command(0));
  assert.equal((await call(other+'/report',command(1))).body.code,'UNSUPPORTED_MODE');
  assert.equal(state.quota,0);
});

test('malformed reports leave the completed exam intact and a retry can succeed', async t=>{
  const {state,call,finishExam} = await fixture(t);
  const {p,finished} = await finishExam();
  state.fail=true;
  const r = await call(p+'/report',command(2));
  assert.equal(r.status,502);
  assert.equal(r.body.code,'INVALID_REPORT');
  assert.deepEqual((await call(p)).body,finished);
  state.fail=false;
  assert.equal((await call(p+'/report',command(2))).status,200);
});
