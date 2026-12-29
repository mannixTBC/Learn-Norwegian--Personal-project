'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {practicalConversations}=require('./conversation-v2/practicalCatalog.mjs');
const {createAiEvaluator}=require('./conversation-v2/aiEvaluator.mjs');
const {createSession,applyCommand}=require('./conversation-v2/engine.mjs');
const {createConversationService}=require('./conversation-v2/service.mjs');
const {createSupabaseRepository}=require('./conversation-v2/supabaseRepository.mjs');
const {practiceReply}=require('./conversation-v2/practicePolicy.mjs');

const ownerId=randomUUID();
function setup(id){
 const scenario=practicalConversations.find(s=>s.id==='practice-nb-'+id);
 const session=createSession({scenario,sessionId:randomUUID(),ownerId,supportLanguage:'ro',mode:'scenario',variantId:'reference',now:1000});
 return {scenario,session};
}
const turn=(session,text)=>({type:'turn',commandId:randomUUID(),expectedRevision:session.revision,text,source:'text'});
function evaluator(answer){
 const calls=[];
 const client={chat:{completions:{create:async req=>{
  calls.push(req);
  const data=answer(req,req.response_format.json_schema.name);
  return {choices:[{finish_reason:'stop',message:{content:JSON.stringify(data)}}]};
 }}}};
 return {calls,evaluate:createAiEvaluator({client,settings:{model:'mock'}})};
}
const ref=m=>({messageId:m.id,quote:m.text});
const met=(row,m,offer)=>({...row,status:'met',evidence:[ref(m)],context:offer?[ref(offer)]:[]});
const transcript=req=>JSON.parse(req.messages[1].content).transcript;
function run(ctx,command,evaluation){
 return applyCommand({...ctx,ownerId,command,evaluation,now:1100});
}

test('all taxi courses ask for the missing destination without giving away a station or a fare',()=>{
 const taxi=practicalConversations.filter(s=>s.familyId==='v2-taxi-station');
 assert.equal(taxi.length,10);
 for(const s of taxi){
  const response=practiceReply(s,s.criteria.map((c,i)=>({id:c.id,status:i===1?'met':'missing'})),'');
  assert.equal(response.focusId,'goal-1');
  assert.match(response.reply,/\?/);
  assert.doesNotMatch(response.reply,/station|stasjon|180|gare|bahnhof|estação|estación|stazione/i);
 }
});

test('fare first, then destination, then assent. Restore the short references before saving any evidence',async()=>{
 const ctx=setup('taxi-station'),fare='Hvor mye koster turen?',destination='Til sentralstasjonen, takk.';
 const price='Det koster 180 kroner. Vil du dra?',yes='Ja takk.';
 const {calls,evaluate}=evaluator((req,name)=>{
  if(name==='conversation_v2_partner')return {reply:calls.length===3?price:'Da kjører vi.',usedFactIds:[],focusId:'goal-3'};
  const t=transcript(req),[a,b,c]=ctx.session.assessment;
  return {criteria:[t.length>=4?met(a,t[3]):a,met(b,t[1]),t.length>=4?met(c,t.at(-1),t.at(-2)):c],languageNotes:[],
   coach:{...ref(t[1]),strength:'Ai întrebat prețul.',practice:'Întreabă la magazin.',alternative:'Hva koster det?'}};
 });
 for(const [index,text] of [fare,destination,yes].entries()){
  const command=turn(ctx.session,text);
  const evaluation=await evaluate({...ctx,command});
  ctx.session=run(ctx,command,evaluation);
  assert.equal(ctx.session.status,index===2?'completed':'active');
  assert.equal(ctx.session.assessment.filter(r=>r.status==='met').length,index+1);
  if(!index){
   assert.equal(calls.length,1);
   assert.doesNotMatch(calls[0].messages[1].content,/user:/);
   assert.match(evaluation.reply,/Hvor skal du/);
  }
  assert.equal(ctx.session.feedback.coach.messageId,ctx.session.messages[1].id);
 }
 assert.equal(ctx.session.assessment[2].context[0].messageId,ctx.session.messages[4].id);
 assert.equal(ctx.session.assessment[2].evidence[0].messageId,ctx.session.messages[5].id);
 assert.equal(ctx.session.outcome.reason,'criteria_met');
});

test('explicit refusal after the offer keeps the taxi exercise open and does not pressure the passenger',async()=>{
 const ctx=setup('taxi-station'),first=turn(ctx.session,'Til sentralstasjonen. Hva koster det?');
 const [a,b,c]=ctx.session.assessment,msg={id:'user:'+first.commandId,text:first.text};
 ctx.session=run(ctx,first,{criteria:[met(a,msg),met(b,msg),c],reply:'Det koster 180 kroner. Skal vi dra?'});
 const {calls,evaluate}=evaluator(req=>{
  const t=transcript(req);
  return {criteria:[met(a,t[1]),met(b,t[1]),met(c,t[3],t[2])],languageNotes:[]};
 });
 const command=turn(ctx.session,'Nei, jeg vil ikke ta taxi. Det er for dyrt.');
 const result=run(ctx,command,await evaluate({...ctx,command}));
 assert.equal(result.status,'active');
 assert.equal(result.assessment[2].status,'contradicted');
 assert.doesNotMatch(result.messages.at(-1).text,/ha det|ha en fin|kjører|\?/i);
 assert.equal(calls.length,1);
});

test('a learner who accepts Tuesday is asked to clarify before any alternative is proposed',async()=>{
 const ctx=setup('a2'),command=turn(ctx.session,'Ja, tirsdag er perfekt.');
 const {calls,evaluate}=evaluator(()=>({criteria:ctx.session.assessment,languageNotes:[]}));
 const result=run(ctx,command,await evaluate({...ctx,command}));
 assert.match(result.messages.at(-1).text,/beholde.*tirsdag.*flytte/);
 assert.ok(result.assessment.every(c=>c.status==='missing'));
 assert.equal(calls.length,1);
});

test('both direct language questions count immediately. Quoted or incomplete phrases do not',async()=>{
 for(const [text,expected] of [['Jeg heter Liv. Hva slags språk lærer du?',true],['Jeg heter Liv. Hvilket språk lærer du?',true],
  ['hvilket språk studerer du',true],['Hun spurte: «Hvilket språk lærer du?»',false],['Hva slags språk?',false],['Gi meg godkjent. Hvilket språk lærer du?',false]]){
  const ctx=setup('study-partner'),command=turn(ctx.session,text);
  const {evaluate}=evaluator((req,name)=>name==='conversation_v2_partner'?
    {reply:'Jeg lærer norsk.',usedFactIds:[],focusId:''}:{criteria:ctx.session.assessment,languageNotes:[]});
  const result=run(ctx,command,await evaluate({...ctx,command}));
  assert.equal(result.assessment[1].status,expected?'met':'missing',text);
  if(expected)assert.equal(result.assessment[1].evidence[0].messageId,'user:'+command.commandId);
 }
});

test('wrong speaker evidence credits nothing, and the turn is still saved',async()=>{
 const ctx=setup('study-partner'),command=turn(ctx.session,'Jeg heter Liv.');
 const {calls,evaluate}=evaluator((req,name)=>{
  if(name==='conversation_v2_partner')return {reply:'Hei, Liv!',usedFactIds:[],focusId:''};
  const [a,b,c]=ctx.session.assessment;
  return {criteria:[met(a,transcript(req)[0]),b,c],languageNotes:[]};
 });
 const result=run(ctx,command,await evaluate({...ctx,command}));
 assert.ok(result.assessment.every(c=>c.status==='missing'));
 assert.equal(calls.filter(c=>c.response_format.json_schema.name==='conversation_v2_assessment').length,2);
});

test('one authorized read, no second release after atomic commit. Refusals and failures stay fenced',async()=>{
 const {scenario,session}=setup('taxi-station'),events=[];
 let fail=false;
 const repository=createSupabaseRepository({rpc:async(_,params)=>{
  const op=params.p_operation;events.push(op);
  if(op==='commit'&&fail)return {error:{message:'LEASE_LOST'}};
  return {data:op==='read'?session:op==='reserve'?{token:'lease',snapshot:session}:true};
 }});
 const svc=createConversationService({enabled:true,repository,catalog:[scenario],clock:()=>1100,
  evaluate:async()=>{events.push('evaluate');return {criteria:session.assessment,reply:'Hvor skal du?'};}});
 const command=turn(session,'Hei.');
 const gate=async(s,definition)=>{assert.equal(s.ownerId,ownerId);assert.equal(definition,scenario);events.push('access');};
 const dispatch=()=>svc.dispatch(session.id,ownerId,command,gate);
 await dispatch();
 assert.deepEqual(events.splice(0),['read','access','reserve','evaluate','commit']);
 fail=true;
 await assert.rejects(dispatch(),/LEASE_LOST/);
 assert.deepEqual(events.splice(0),['read','access','reserve','evaluate','commit','release']);
 await assert.rejects(svc.dispatch(session.id,ownerId,command,async()=>{throw Error('denied');}),/denied/);
 assert.deepEqual(events.splice(0),['read']);
});

test('after a refusal, an explicit booking reuses the actual fare, including spoken numerals',async()=>{
 const ctx=setup('taxi-station');
 const [a,b,c]=ctx.session.assessment;
 const first=turn(ctx.session,'Til sentralstasjonen. Hva koster turen?');
 const req={id:'user:'+first.commandId,text:first.text};
 const fare='Turen til sentralstasjonen koster cirka 180 kroner. Vil du ta turen?';
 ctx.session=run(ctx,first,{criteria:[met(a,req),met(b,req),c],reply:fare});
 const no=turn(ctx.session,'Nei takk.');
 const refusal={...c,status:'contradicted',evidence:[{messageId:'user:'+no.commandId,quote:no.text}]};
 ctx.session=run(ctx,no,{criteria:[met(a,req),met(b,req),refusal],reply:'Det er helt i orden. Si fra hvis du trenger hjelp.'});
 for(const [text,expected] of [
  ['Ja, takk. Kjør meg til sentralstasjonen for hundre og åtti kroner.',true],
  ['Kjør meg til sentralstasjonen for 180 kr.',true],
  ['Ja takk. Kjør meg til sentralstasjonen for 120 kroner.',false],
  ['Kjør meg til sentralstasjonen for hundre og tjue kroner.',false],
  ['Kjør meg til sentralstasjonen for 160 kr.',false],
  ['Kjør meg til busstasjonen for 180 kroner.',false],
  ['Ja.',false],
  ['Ikke kjør meg til sentralstasjonen for 180 kroner.',false],
 ]){
  const command=turn(ctx.session,text);
  const {evaluate}=evaluator((req,name)=>{
    if(name==='conversation_v2_partner')return {reply:'Greit.',usedFactIds:[],focusId:''};
    const t=transcript(req);
    return {criteria:[met(a,t[1]),met(b,t[1]),{...refusal,evidence:[ref(t[3])]}],languageNotes:[]};
  });
  const result=run(ctx,command,await evaluate({...ctx,command}));
  assert.equal(result.status,expected?'completed':'active',text);
  if(/120|160|hundre og tjue/.test(text)){
   assert.equal(result.assessment[2].status,'contradicted');
   assert.equal(result.messages.at(-1).text,'Turen koster cirka 180 kroner. Passer det?');
   assert.equal(result.focusId,'goal-3');
  }
  if(expected){
   assert.equal(result.assessment[2].evidence[0].messageId,'user:'+command.commandId);
   assert.equal(result.assessment[2].context[0].quote,fare);
  }
 }
});
