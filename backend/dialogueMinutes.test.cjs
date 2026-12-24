'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const express=require('express');
const speech=require('./dialogueSpeech');
const {createConversationRouter}=require('./conversation-v2/router.mjs');
const {createConversationService,createMemoryRepository}=require('./conversation-v2/service.mjs');
const {freeConversations}=require('./conversation-v2/freeCatalog.mjs');
const {practicalConversations}=require('./conversation-v2/practicalCatalog.mjs');
const {levelCheckConversations}=require('./conversation-v2/levelChecks.mjs');

test('a turn costs what was dictated plus the reply read aloud, and nothing is carried over',()=>{
 const id=randomUUID();
 speech.note('a',id,7.2);speech.note('a',id,2);speech.note('b',id,100);speech.note('a',undefined,50);
 assert.equal(speech.settle('a',id,{text:'x'.repeat(600),source:'voice',reply:'y'.repeat(120)}),Math.ceil(9.2+10));
 // Without a measurement, and for written text, the length of the text decides.
 assert.equal(speech.settle('a',id,{text:'x'.repeat(60),source:'voice',reply:''}),5);
 assert.equal(speech.settle('a',id,{text:'x'.repeat(60),source:'text',reply:'y'.repeat(60)}),10);
 speech.note('a',id,4);
 assert.equal(speech.settle('a',id,{text:'x'.repeat(60),source:'text'}),9,'a recording that was discarded still counts');
 const clock=speech.clock();clock.hear({start:0,duration:3});clock.hear({start:3,duration:1.5});clock.hear({start:1,duration:1});clock.hear({});
 assert.equal(clock.seconds,4.5);
});

async function setup(t){
 const owner=randomUUID(),state={reason:'premium',remaining:100,metered:true,rows:[],evaluated:0,down:false};
 const catalog=[freeConversations,practicalConversations,levelCheckConversations].flatMap(rows=>
  ['nb','es'].map(language=>rows.find(s=>s.learningLanguage===language&&s.level==='A1')));
 const service=createConversationService({enabled:true,catalog,repository:createMemoryRepository(),
  evaluate:async({scenario})=>{state.evaluated++;return {reply:'Hva liker du å gjøre?',criteria:(scenario.criteria||[]).map(c=>({id:c.id,status:'missing',evidence:[],context:[]}))};}});
 const decide=async()=>({allowed:true,reason:state.reason});
 const app=express();
 app.use('/v2',createConversationRouter({express,enabled:true,catalog,serviceForRequest:()=>service,
  requireAuth(req,res,next){req.userId=owner;next();},access:{check:decide,consume:decide,release:async()=>{}},
  dialogueMinutes:{
   status:async()=>{if(state.down)throw new Error('down');return state.metered?{remainingSeconds:state.remaining,periodEnd:'2027-01-01'}:null;},
   record:async(req,id,turn)=>{const seconds=speech.settle(req.userId,id,turn);if(turn.counted){state.rows.push({id,seconds});state.remaining-=seconds;}}}}));
 const server=app.listen(0,'127.0.0.1');await new Promise(done=>server.once('listening',done));
 t.after(()=>{server.close();server.closeAllConnections();});
 const call=async(path,body)=>{
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/v2/sessions'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
  return {status:response.status,body:await response.json()};
 };
 const open=scenario=>call('',{mode:scenario.kind==='free'?'free':'scenario',scenarioId:scenario.id,scenarioVersion:scenario.version,supportLanguage:'ro',variantId:scenario.variants[0].id});
 const say=(session,text='Jeg liker å lese.',source='text')=>({commandId:randomUUID(),expectedRevision:session.revision,text,source});
 return {owner,state,catalog,call,open,say};
}

test('free dialogue and situations in two courses spend one balance, then are refused with the renewal day',async t=>{
 const {owner,state,catalog,call,open,say}=await setup(t);
 for(const scenario of catalog.slice(0,4)){
  const {status,body:session}=await open(scenario);assert.equal(status,201,scenario.id);
  speech.note(owner,session.id,6);
  const turn=await call(`/${session.id}/turns`,say(session,'Jeg liker å lese.','voice'));
  assert.equal(turn.status,200,JSON.stringify(turn.body));
 }
 const each=6+Math.ceil('Hva liker du å gjøre?'.length/12);
 assert.deepEqual(state.rows.map(r=>r.seconds),[each,each,each,each]);assert.equal(state.remaining,100-4*each);

 const {body:session}=await open(catalog[0]);
 state.remaining=1;
 const last=say(session),saved=await call(`/${session.id}/turns`,last);assert.equal(saved.status,200);
 assert.ok(state.remaining<=0);
 const evaluated=state.evaluated,counted=state.rows.length;
 const again=await call(`/${session.id}/turns`,last);assert.equal(again.status,200,'a saved turn is shown again');
 const refused=await call(`/${session.id}/turns`,say(saved.body));
 assert.equal(refused.status,429);assert.equal(refused.body.code,'V2_QUOTA_EXCEEDED');assert.equal(refused.body.reason,'limit');assert.equal(refused.body.renewsOn,'2027-01-01');
 assert.equal((await open(catalog[3])).body.reason,'limit','no new conversation either');
 assert.equal(state.evaluated,evaluated);assert.equal(state.rows.length,counted);
 // What was already said can still be closed and reviewed.
 assert.equal((await call(`/${session.id}/finish`,{commandId:randomUUID(),expectedRevision:saved.body.revision})).status,200);
});

test('trials and test accounts spend no minutes; an unknown balance does not open the gate',async t=>{
 const {owner,state,catalog,call,open,say}=await setup(t);
 state.reason='trial';state.remaining=0;
 // The level test stays open to a free account, and costs it nothing.
 const free=await open(catalog[4]);assert.equal(free.status,201);
 assert.equal((await call(`/${free.body.id}/turns`,say(free.body))).status,200);
 const trial=await open(catalog[0]);assert.equal(trial.status,201);
 speech.note(owner,trial.body.id,30);
 const first=await call(`/${trial.body.id}/turns`,say(trial.body));assert.equal(first.status,200);
 state.reason='premium';state.remaining=100;
 assert.equal((await call(`/${trial.body.id}/turns`,say(first.body))).status,200);
 assert.equal(state.rows.length,1);assert.ok(state.rows[0].seconds<10,'the trial speech is not charged after buying Premium');
 state.metered=false;assert.equal((await open(catalog[0])).status,201);
 state.down=true;const unknown=await open(catalog[0]);
 assert.equal(unknown.status,503);assert.equal(unknown.body.code,'V2_QUOTA_UNAVAILABLE');assert.equal(unknown.body.reason,undefined);
 state.reason='trial';assert.equal((await open(catalog[0])).status,201);
});

test('a Premium level test spends the same minutes, may be finished once begun, and needs minutes to begin',async t=>{
 const {owner,state,catalog,call,open,say}=await setup(t);
 const started=await open(catalog[4]);assert.equal(started.status,201);
 speech.note(owner,started.body.id,8);
 const first=await call(`/${started.body.id}/turns`,say(started.body,'Hei.','voice'));assert.equal(first.status,200);
 assert.equal(state.rows.length,1);assert.equal(state.remaining,100-state.rows[0].seconds);assert.ok(state.rows[0].seconds>=8);
 state.remaining=0;
 assert.equal((await call(`/${started.body.id}/turns`,say(first.body))).status,200);
 assert.equal(state.rows.length,2);
 const refused=await open(catalog[5]);assert.equal(refused.status,429);assert.equal(refused.body.reason,'limit');
 state.metered=false;assert.equal((await open(catalog[5])).status,201);
});
