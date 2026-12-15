'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {refundChatQuota}=require('./chatUsage');
const {validateAssessment,readMemory,createSession,applyCommand}=require('./conversation-v2/engine.mjs');
const {createAiEvaluator}=require('./conversation-v2/aiEvaluator.mjs');
const {freeConversations}=require('./conversation-v2/freeCatalog.mjs');
const {levelCheckConversations}=require('./conversation-v2/levelChecks.mjs');
const scenario=freeConversations.find(s=>s.learningLanguage==='nb'&&s.level==='A1');
const ownerId=randomUUID(),now=Date.now();
function start(memory){return createSession({scenario,ownerId,memory,sessionId:randomUUID(),mode:'free',now,variantId:'reference',supportLanguage:'ro'});}
const command={type:'turn',commandId:'one',expectedRevision:0,text:'Jeg lese bok.',source:'voice'};

test('a short assent confirms an offer, never a greeting or five unrelated goals',()=>{
 const criteria=[{id:'agree',requiresPartnerContext:true},{id:'explain'},{id:'request'}];
 const evaluate=(offer,reply)=>validateAssessment({criteria},[{id:'a',role:'assistant',text:offer},{id:'u',role:'user',text:reply}],
  criteria.map(({id})=>({id,status:'met',context:[{messageId:'a',quote:offer}],evidence:[{messageId:'u',quote:reply}]}))).map(r=>r.status);
 assert.deepEqual(evaluate('Hei!','Ja.'),['missing','missing','missing']);
 assert.deepEqual(evaluate('Klokka ti?','Ja.'),['met','missing','missing']);
 assert.deepEqual(evaluate('Klokka ti?','I morgen.'),['missing','missing','missing']);
 assert.equal(levelCheckConversations.length,60);
 assert.ok(levelCheckConversations.every(s=>new Set(s.variants.map(v=>v.id)).size===3));
});

test('no implicit profile from a single turn or unsupported memory, expiry and opt-out',()=>{
 const evaluation={reply:'Bra.',criteria:[],memory:{notes:['The learner owns a pet.'],level:'A1.'}};
 const turn=memory=>applyCommand({scenario,session:start(memory),command,ownerId,now,evaluation});
 assert.deepEqual(turn().memory,{notes:[],level:''});
 assert.equal(turn({disabled:true}).memory.disabled,true);
 assert.equal(turn().messages[1].source,'voice');
 for(const stamp of [undefined,now+1000,now-90*86400000])
  assert.equal(readMemory({level:'short phrases',levelUpdatedAt:stamp},now).level,'');
 assert.equal(readMemory({level:'short phrases',levelUpdatedAt:now-1},now).level,'short phrases');
 assert.deepEqual(readMemory({level:'The learner goes hiking with Alex.',levelUpdatedAt:now,
  notes:[{text:'I like hiking with Alex.',updatedAt:now},{text:'I like hiking.',updatedAt:now}]},now),
  {notes:[{text:'I like hiking.',updatedAt:now}],level:''});
});

test('model suggestions cannot store names, unrelated facts or a free-text profile',()=>{
 let session=start();
 for(const [index,text] of ['I like hiking with Alex.','I like Alex.','Jeg liker jazz.'].entries()){
  const evaluation={reply:'Fint.',criteria:[],memory:{notes:[text],level:index===2?'simple sentences':'The learner goes hiking with Alex.'}};
  session=applyCommand({scenario,session,command:{...command,text,commandId:randomUUID(),expectedRevision:session.revision,source:'text'},ownerId,now,evaluation});
  if(index<2)assert.deepEqual(session.memory,{notes:[],level:''});
 }
 assert.deepEqual(session.memory,{notes:[{text:'Jeg liker jazz.',updatedAt:now}],level:'simple sentences',levelUpdatedAt:now});
});

test('a failed translation retains the grounded correction, free context preserves intermediate decisions and one question survives',async()=>{
 const session=start(),calls=[];
 for(let i=0;i<50;i++)session.messages.push({role:i%2?'assistant':'user',id:String(i),text:'Tidligere.'});
 const opening=session.messages[0],last=session.messages.at(-1);
 const client={chat:{completions:{create:async(req,options)=>{
  calls.push(req);
  if(calls.length>2){assert.ok(options.timeout<=2500);throw new Error('timeout');}
  const messageId='user:one';
  const result={reply:'Hva leser du? Hvorfor?',languageNotes:[
   {messageId,quote:command.text,suggestion:'Jeg leser en bok.',explanation:'Verb.'},
   {messageId,quote:command.text,suggestion:'jeg lese bok',explanation:'Punctuation.'}]};
  return {choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]};
 }}}};
 const evaluate=createAiEvaluator({client,settings:{model:'test'}});
 const result=await evaluate({scenario,session,command,signal:new AbortController().signal});
 const {transcript}=JSON.parse(calls[0].messages[1].content);
 assert.equal(transcript.length,session.messages.length+1);assert.deepEqual(transcript.slice(0,-1),session.messages);assert.deepEqual(transcript[0],opening);assert.deepEqual(transcript.at(-2),last);
 assert.equal(transcript.at(-1).source,'voice');
 assert.equal(result.reply,'Hva leser du?');
 assert.equal(result.languageNotes.length,1);
 assert.equal(result.languageNotes[0].suggestion,'Jeg leser en bok.');
 assert.match(result.languageNotes[0].explanation,/Explicația/);
});
test('a failed turn refunds its reserved day exactly once',async()=>{
 const req={userId:ownerId,chatQuotaResult:{source:'supabase',allowed:true},chatQuotaDay:'2026-12-11'};
 let n=0;
 const db={rpc:async(name,args)=>{n++;assert.equal(name,'nl_refund_chat_request');assert.equal(args.p_owner,ownerId);assert.equal(args.p_day,'2026-12-11');return {data:true};}};
 await Promise.all([refundChatQuota(req,db),refundChatQuota(req,db)]);
 assert.equal(n,1);
});

test('Live handles a failed connection, a short final allowance, feedback and monthly refusal',async()=>{
 const express=require('express');
 const {createConversationRouter}=require('./conversation-v2/router.mjs');
 const {createConversationService,createMemoryRepository}=require('./conversation-v2/service.mjs');
 const catalog=[scenario],service=createConversationService({enabled:true,catalog,repository:createMemoryRepository()});
 const app=express(),events=[];
 let trial=true,remaining=19,issued=0,released=0;
 const router=createConversationRouter({express,enabled:true,catalog,serviceForRequest:()=>service,
  requireAuth(req,res,next){req.userId=ownerId;next();},
  access:{consume:async()=>({allowed:true,reason:trial?'trial':'premium'}),release:async()=>{released++;}},
  issueLiveToken:async()=>{issued++;return {value:'mock'};},
  meterVoice:async(req,id,action)=>{
   events.push(action);
   return {periodEnd:'2027-01-01',maxSeconds:trial?180:remaining,releaseTrial:action==='cancel',durationSeconds:action==='feedback'?15:undefined};
  }});
 app.use('/v2',router);
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 try{
  const call=async(path,body)=>{
   const response=await fetch('http://127.0.0.1:'+server.address().port+'/v2/sessions'+path,
    {method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
   return {status:response.status,...await response.json()};
  };
  const open=async()=>{
   const s=await call('',{mode:'live',scenarioId:scenario.id,scenarioVersion:scenario.version,supportLanguage:'ro',variantId:'reference'});
   const path='/'+s.id;
   const token=await call(path+'/live-token',{expectedRevision:0,transport:'livekit'});
   return {path,token};
  };
  const first=await open();assert.equal(first.token.maxSeconds,180);
  await call(first.path+'/live-usage',{action:'cancel'});assert.equal(released,1);
  trial=false;
  const paid=await open();assert.equal(paid.token.maxSeconds,19);assert.equal(paid.token.metered,true);
  await call(paid.path+'/live-usage',{action:'connect'});
  await call(paid.path+'/live-usage',{action:'finish'});
  await call(paid.path+'/finish',{commandId:randomUUID(),expectedRevision:1});
  assert.equal((await call(paid.path+'/live-feedback')).feedback.durationSeconds,15);
  remaining=0;
  const denied=await open();assert.equal(denied.token.status,429);assert.equal(denied.token.reason,'limit');
  assert.equal(issued,2);
  assert.deepEqual(events,['reserve','cancel','reserve','connect','finish','feedback','reserve']);
 }finally{server.close();server.closeAllConnections();}
});
