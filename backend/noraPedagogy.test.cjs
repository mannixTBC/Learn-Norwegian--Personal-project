'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {catalog,languageMiddleware}=require('./languageContext');
const tutor=require('./chatTutor');
const policy=require('./dialoguePolicy');
const questions=require('./missionQuestions.json');
const {practicalConversations,previousPracticalConversations}=require('./conversation-v2/practicalCatalog.mjs');
const {freeConversations}=require('./conversation-v2/freeCatalog.mjs');
const {levelCheckConversations}=require('./conversation-v2/levelChecks.mjs');
const {validateScenario}=require('./conversation-v2/contract.mjs');
const {exchangeProof,groundedCoach,interactionReady,pacing,assent}=require('./conversation-v2/pedagogy.mjs');
const {applyCommand,createSession,sessionView,validateAssessment}=require('./conversation-v2/engine.mjs');
const {createAiEvaluator}=require('./conversation-v2/aiEvaluator.mjs');
const levels=['A1','A2','B1','B2','C1','C2'];
process.env.CHAT_SESSION_SECRET='offline-pedagogy-test-no-personal-data';
function withPair(pair,fn){
 const [target,support]=pair.split(':');
 let ran=false;
 languageMiddleware({baseUrl:'/api/chat',get:key=>({'X-NordLingo-Learning-Language':target,'X-NordLingo-Support-Language':support})[key]},
  {set(){},status(){return {json:err=>{throw Error(JSON.stringify(err))}}}},()=>{ran=true;fn(target,support)});
 assert.ok(ran,pair);
}
for(const pair of catalog.releasedPairs)test('144 lesson openings and signed mission sessions '+pair,()=>{
 withPair(pair,(target,support)=>{
  const seen=new Set();
  for(const level of levels)for(let lessonId=1;lessonId<=24;lessonId++){
   const context=tutor.lessonFor({level,lessonId});
   assert.ok(context,pair+' '+level+' '+lessonId);
   const opening=tutor.deterministicOpening(context),uid=context.lesson.uid;
   assert.ok(opening.question?.trim()&&opening.questionTranslation?.trim(),uid);
   const request=tutor.buildCompletionRequest(context,tutor.newSession(context,'synthetic').session,'Test.');
   assert.equal(request.store,false);
   assert.ok(request.messages[0].content.includes(JSON.stringify(opening.question)),uid);
   assert.ok(request.response_format.json_schema.schema.required.includes('coach'));
   assert.ok(opening.suggestions.every(s=>s.answer.trim()&&s.translation.trim()&&!s.answer.includes('_')),uid);
   if(level==='A1'&&[1,4,7,9,21,22,24].includes(lessonId)){
     assert.equal(opening.suggestions.length,2,pair+' '+lessonId);
     if(lessonId===7){
       const name=opening.suggestions[1].answer;
       assert.ok(context.lesson.dialogue.some(line=>line[1].includes(name)));
       assert.ok(opening.suggestions[0].answer.includes(name)&&opening.suggestions[0].translation.includes(name));
     }
   }
   if(lessonId%4===0){
    seen.add(uid);
    assert.ok(context.lesson.mission&&questions[uid],uid);
    const row=questions[uid].byCourse?.[target]||questions[uid];
    assert.equal(opening.question,row[target]);
    assert.equal(opening.questionTranslation,row[support]);
    if(level==='B1'&&lessonId===12&&support==='ro')assert.match(opening.questionTranslation,target==='es'?/baie/:/ușă/);
    const first=tutor.lessonFor({level,lessonId:lessonId-3});
    assert.notEqual(opening.question,tutor.deterministicOpening(first).question,uid);
    assert.equal(policy.goalsFor(context).length,2,uid);
    const retry=tutor.finalizeTurn({reply:'OK.',understood:true,intent:'answer',advanceTurn:true,question:opening.question},
      tutor.newSession(context,'synthetic').session,context,'Test.');
    assert.equal(retry.done,false,uid);assert.notEqual(retry.question,opening.question);
    assert.ok(retry.questionTranslation?.trim(),uid);
    const {session}=tutor.newSession(context,'synthetic');
    const resumed=tutor.verifySession(tutor.signSession(session),'synthetic');
    assert.equal(resumed.session.lastQuestion,opening.question);
    assert.throws(()=>tutor.verifySession(tutor.signSession(session),'another-user'));
   }
  }
  assert.equal(seen.size,36);
  const ctx=tutor.lessonFor({level:'A1',lessonId:22});
  const {session,opening}=tutor.newSession(ctx,'synthetic');
  for(const item of opening.suggestions){
   const result=tutor.finalizeTurn({},session,ctx,item.answer);
   assert.equal(result.advanceTurn,true);
   assert.equal(result.question,ctx.lesson.conversationPrompts[1][0]);
   assert.equal(result.reply,ctx.lesson.dialogue[2][1],pair);
   const contact=tutor.lessonFor({level:'A1',lessonId:3});
   assert.equal(contact.lesson.conversationPrompts.length,3);
   assert.ok(contact.lesson.conversationPrompts.every(row=>row.every(text=>text.trim())));
   if(support==='ro')assert.match(contact.lesson.conversationPrompts[1][1],/inventat/);
   const next=tutor.nextSession(session,item.answer,result);
   assert.equal(next.turn,1);
   assert.equal(next.supportedAnswers,0);
   assert.equal(Object.keys(next.progress).length,1);
  }
 });
});
test('A1 repeat and help are independent answers only at the corresponding prompt',()=>{
 for(const [lessonId,line,command] of [[3,'Kan du gjenta?','repeat'],[21,'Kan du hjelpe meg?','help']]){
  const ctx=tutor.lessonFor({level:'A1',lessonId});
  const {session}=tutor.newSession(ctx,'synthetic');
  assert.equal(tutor.commandFor(line,ctx,session),command);
  session.lastQuestion=ctx.lesson.conversationPrompts[2][0];
  session.askedQuestions=ctx.lesson.conversationPrompts.map(([q])=>q);
  session.turn=2;
  assert.equal(tutor.commandFor(line,ctx,session),null);
  assert.equal(tutor.commandFor('Ajutor',ctx,session),'help');
  const result=tutor.finalizeTurn({},session,ctx,line);
  const next=tutor.nextSession(session,line,result);
  assert.equal(next.turn,3);
  assert.equal(next.progress.o2.status,'independent');
  assert.equal(next.supportedAnswers,0);
  assert.match(result.reply,lessonId===3?/en, to, tre/:/selvfølgelig/);
 }
});
test('clarification is both understood and honoured, repetition elsewhere is playback',()=>{
 const ctx=tutor.lessonFor({level:'A1',lessonId:22});
 let {session}=tutor.newSession(ctx,'synthetic');
 for(const line of ['Jeg forstår ikke.','Kan du snakke saktere?']){
  assert.equal(tutor.commandFor(line,ctx,session),null);
  const result=tutor.finalizeTurn({},session,ctx,line);
  assert.equal(result.reply,ctx.lesson.dialogue[2][1]);
  if(line.includes('saktere'))assert.equal(result.speechSpeed,0.75);
  session=tutor.nextSession(session,line,result);
  assert.equal(session.done,false);
  assert.equal(session.supportedAnswers,0);
 }
 assert.equal(session.turn,2);assert.equal(session.lastQuestion,ctx.lesson.conversationPrompts[2][0]);
 assert.equal(session.progress.o0.status,'independent');assert.equal(session.progress.o1.status,'independent');
 const other=tutor.lessonFor({level:'A1',lessonId:1});
 let otherSession=tutor.newSession(other,'synthetic').session;
 assert.equal(tutor.commandFor('Kan du snakke saktere?',other,otherSession),'slow');
 for(let i=0;i<9;i++)otherSession=tutor.localTurn(otherSession,other,'slow').session;
 assert.equal(otherSession.turn,0);assert.equal(otherSession.done,false);
 for(let i=0;i<8;i++)otherSession=tutor.localTurn(otherSession,other,'help').session;
 assert.equal(otherSession.turn,0);assert.equal(otherSession.done,false);assert.equal(otherSession.assisted,true);
});
test('versions stay unique, decision goals and role direction survive localization',()=>{
 const all=[...practicalConversations,...previousPracticalConversations];
 assert.equal(new Set(all.map(s=>s.id+'@'+s.version)).size,all.length);
 for(const s of [...all,...freeConversations,...levelCheckConversations])validateScenario(s);
 for(const lang of Object.keys(catalog.learning)){
  const list=practicalConversations.filter(s=>s.learningLanguage===lang);
  for(const family of ['v2-cleaning-scope','v2-client-scope'])assert.equal(list.find(s=>s.familyId===family).interaction,'reversed');
  for(const family of ['v2-shift-swap','v2-desk-pickup','v2-repair-visit-access','v2-hotel-booking-change']){
   const s=list.find(s=>s.familyId===family),last=s.criteria.at(-1);
   assert.match(last.meaning,/politely decline/);
   const old=previousPracticalConversations.find(p=>p.id===s.id&&p.version===s.version-1);
   for(const [lang,l] of Object.entries(s.locales))assert.ok(l.criteria[last.id].length>old.locales[lang].criteria[last.id].length);
  }
  const starts=freeConversations.filter(s=>s.learningLanguage===lang).map(s=>s.variants[0].openings);
  assert.ok(starts.every(o=>o.every(q=>typeof q==='string'&&!!q.trim())));
  assert.equal(new Set(starts.map(o=>JSON.stringify(o))).size,6);
 }
});
const messages=[
 {id:'opening',role:'assistant',text:'Hei, hvordan går det?'},
 {id:'u1',role:'user',text:'Det går bra.'},
 {id:'a1',role:'assistant',text:'Jeg har bare lørdag ledig.'},
 {id:'u2',role:'user',text:'Da tar jeg lørdag.'},
 {id:'a2',role:'assistant',text:'På morgenen eller om kvelden?'},
 {id:'u3',role:'user',text:'Helst om morgenen.'}];
const pair={partner:{messageId:'a1',quote:'bare lørdag ledig'},learner:{messageId:'u2',quote:'tar jeg lørdag'}};
const coach={...pair.learner,strength:'Ai ales o zi.',alternative:'Lørdag passer for meg.',practice:'Schimbă ziua.'};
test('reject fabricated, reversed, stale, echoed, opening and one-word evidence',()=>{
 assert.equal(interactionReady(messages,pair),true);
 assert.equal(interactionReady(messages.slice(0,4),pair),false);
 for(const bad of [null,{}, {partner:pair.learner,learner:pair.partner},{...pair,learner:{...pair.learner,quote:'fredag'}},
  {...pair,learner:{messageId:'u3',quote:'om morgenen'}},{partner:{messageId:'opening',quote:'hvordan går det'},learner:{messageId:'u1',quote:'går bra'}}])
  assert.equal(exchangeProof(messages,bad),null);
 for(const text of ['Ja, takk!','Yes, please!','Ja.','OK','Oui, merci','Ja, danke.','Sim, obrigado.']){
  assert.ok(assent(text));
  assert.equal(exchangeProof(messages.map(m=>m.id==='u2'?{...m,text}:m),{...pair,learner:{messageId:'u2',quote:text}}),null);
 }
 assert.deepEqual(groundedCoach(messages,coach),coach);
 for(const bad of [{quote:'invented'},{alternative:coach.quote},{strength:''},{messageId:'a1'},{practice:'x'.repeat(361)}])
  assert.equal(groundedCoach(messages,{...coach,...bad}),null);
 assert.equal(pacing({turnCount:3},messages,'A1').pace,'extend_if_successful');
 assert.equal(pacing({turnCount:3,help:[{turn:3,kind:'example'}]},messages,'A1').pace,'simplify');
 assert.equal(pacing({turnCount:0},[{role:'user',text:'Jeg forstår ikke'}],'C2').pace,'simplify');
});
const start=scenario=>createSession({scenario,sessionId:'proof',ownerId:'test',supportLanguage:'ro',mode:'scenario',variantId:scenario.variants[0].id,now:1000});
const act=(scenario,session,command,evaluation)=>applyCommand({scenario,session,ownerId:'test',command:{expectedRevision:session.revision,commandId:'turn-'+session.revision,...command},evaluation,now:1050});
test('a generic greeting and yes cannot prove locker terms',()=>{
 const s=practicalConversations.find(s=>s.familyId==='v2-gym-locker'&&s.learningLanguage==='nb');
 const session=start(s),msg={id:'u',role:'user',text:'Ja, takk!'};
 const rows=s.criteria.map(c=>({id:c.id,status:'met',context:[{messageId:'opening',quote:session.messages[0].text}],evidence:[{messageId:msg.id,quote:msg.text}]}));
 assert.ok(validateAssessment(s,[...session.messages,msg],rows).every(c=>c.status==='missing'));
});
for(const level of levels)test('test '+level+' needs three turns, actual interaction and coverage',()=>{
 const s=levelCheckConversations.find(s=>s.level===level&&s.learningLanguage==='nb');
 const session=start(s);
 assert.throws(()=>act(s,session,{type:'help',kind:'example'}),/HELP_UNAVAILABLE/);
 for(const count of [4,5,6])for(const proof of [null,pair]){
  const attempt={...session,messages:messages.slice(0,5),turnCount:2};
  const criteria=s.criteria.map((c,i)=>({id:c.id,status:i<count?'met':'missing',
    evidence:i<count?[pair.learner]:[],context:i<count?[pair.partner]:[]}));
  let result=act(s,attempt,{type:'turn',source:'text',text:messages[5].text},{reply:'Takk.',criteria,exchange:proof,coach,focusId:'goal-6'});
  assert.equal(result.status=== 'completed',!!proof&&count===6);
  if(result.status==='active')result=act(s,result,{type:'finish'});
  assert.equal(sessionView(result).interactionReady,!!proof);
  assert.equal(result.outcome.task==='achieved',!!proof&&count>=5);
  assert.deepEqual(sessionView(result).feedback.coach,coach);
 }
});

function fakeEvaluator(outputs,requests){
 const client={chat:{completions:{create:async request=>{
   requests.push(request);
   const body=outputs.shift();
   assert.ok(body,'No unexpected call');
   return {choices:[{finish_reason:'stop',message:{content:JSON.stringify(body)}}]};
 }}}};
 return createAiEvaluator({client,settings:{model:'offline-fixture'}});
}

test('support-language requests simplify the next reply and incidental words do not',()=>{
 const pace=text=>pacing({turnCount:1},[{role:'user',text}],'A1').pace;
 for(const text of ['Nu înțeleg.','Poti repeta mai simplu?','Nu am înțeles.','Kan du hjelpe meg?',
   'Can you help me?','Nie rozumiem.','Не розумію.','Nesuprantu.','لا أفهم','Ich verstehe nicht.','No entiendo.'])
  assert.equal(pace(text),'simplify',text);
 for(const text of ['Jeg hjelper en venn.','I help my sister.','Necesito un libro.','Jeg liker jazz.'])
  assert.equal(pace(text),'steady',text);
 for(const text of ['Ja, takk.','Ja, gjerne.','Ja, gärna!','Ja, gerne.','Ja, graag.','Yes, please.','Oui, volontiers.',
   'Sí, gracias.','Sì, grazie.','Sim, obrigado.']){
  assert.equal(assent(text),true,text);
  const messages=[{id:'opening',role:'assistant',text:'Hei!'},{id:'p',role:'assistant',text:'Vil du ha melk?'},{id:'u',role:'user',text}];
  assert.equal(exchangeProof(messages,{partner:{messageId:'p',quote:'Vil du ha melk?'},learner:{messageId:'u',quote:text}}),null);
 }
 assert.equal(assent('Ja, gjerne med melk.'),false);
});

test('a changed decision survives 10 further exchanges without being written into personal memory',async()=>{
 const scenario=freeConversations.find(s=>s.learningLanguage==='nb'&&s.level==='B1');
 const session=createSession({scenario,sessionId:'private',ownerId:'test',supportLanguage:'ro',mode:'free',variantId:'reference',now:1000});
 const requests=[];
 const lines=['Vi møtes på fredag.','Beklager, jeg mente lørdag, ikke fredag.',...Array(10).fill('Vi kan ta toget.')];
 lines.forEach((text,i)=>session.messages.push({role:'user',id:'u'+i,text},{role:'assistant',id:'a'+i,text:'Jeg forstår.'}));
 session.turnCount=lines.length;
 const command={commandId:'change',type:'turn',source:'text',text:'Når møtes vi?',expectedRevision:0};
 const evaluate=fakeEvaluator([{reply:'På lørdag.',remember:['Vi møtes på lørdag.'],levelNote:'',languageNotes:[],coach:null}],requests);
 const evaluation=await evaluate({scenario,session,command});
 const sent=JSON.parse(requests[0].messages[1].content);
 assert.equal(sent.transcript[3].text,lines[1]);
 assert.match(requests[0].messages[0].content,/latest explicit change of mind/);
 const updated=applyCommand({scenario,session,ownerId:'test',command,evaluation,now:1100});
 assert.deepEqual(updated.memory.notes,[]);
 assert.equal(updated.messages.at(-1).text,'På lørdag.');
 assert.equal(requests.length,1);
});

test('a refusal with reasons can finish a negotiation without agreeing to the swap',async()=>{
 const scenario=practicalConversations.find(s=>s.learningLanguage==='nb'&&s.familyId==='v2-shift-swap');
 const session=start(scenario);
 const request='Kan du ta fredagsvakten min? Jeg har en avtale.';
 const offer='Bare hvis du tar lørdag morgen.';
 session.messages.push({id:'u1',role:'user',text:request},{id:'a1',role:'assistant',text:offer});
 session.turnCount=1;
 const command={type:'turn',source:'text',text:'Nei takk, jeg er bortreist på lørdag. Jeg spør en annen kollega.',commandId:'choice',expectedRevision:0};
 const evidence=[{messageId:'u1',quote:'Kan du ta fredagsvakten min?'},{messageId:'u1',quote:'Jeg har en avtale.'},{messageId:'user:choice',quote:command.text}];
 const criteria=scenario.criteria.map((c,i)=>({id:c.id,status:'met',evidence:[evidence[i]],context:i===2?[{messageId:'a1',quote:offer}]:[]}));
 const requests=[];
 const evaluate=fakeEvaluator([{criteria,languageNotes:[],coach:null},{reply:'Da blir det ikke noe bytte mellom oss.',usedFactIds:[],focusId:''}],requests);
 const evaluation=await evaluate({scenario,session,command});
 assert.match(requests[0].messages[0].content,/politely decline an actual offer/);
 assert.match(requests[1].messages[0].content,/Never treat a refusal as consent/);
 assert.match(requests[1].messages[0].content,/"closing":true/);
 const result=applyCommand({scenario,session,command,evaluation,ownerId:'test',now:1150});
 assert.equal(result.status,'completed');assert.equal(result.outcome.task,'achieved');
 assert.match(result.messages.at(-1).text,/ikke noe bytte/);
 assert.equal(requests.length,2);
});

test('the visible goal follows the actor, rejects a fabricated goal and skips met goals',async()=>{
 const scenario=levelCheckConversations.find(s=>s.learningLanguage==='nb'&&s.level==='A1');
 const session=start(scenario);
 const command={type:'turn',source:'voice',text:'Jeg heter Ola og bor i Bergen.',commandId:'focus',expectedRevision:0};
 const criteria=session.assessment.map((row,i)=>i?row:{...row,status:'met',evidence:[{messageId:'user:focus',quote:command.text}]});
 const requests=[];
 const evaluate=fakeEvaluator([{criteria,languageNotes:[],coach:null,exchange:null},{reply:'Hva gjør du om morgenen?',focusId:'goal-3',usedFactIds:[]}],requests);
 const evaluation=await evaluate({scenario,session,command});
 for(const focusId of ['goal-3','goal-1','invented']){
   const result=applyCommand({scenario,session,command,evaluation:{...evaluation,focusId},ownerId:'test',now:1100});
   assert.equal(sessionView(result).focusId,focusId==='goal-3'?focusId:undefined);
 }
 assert.match(requests[1].messages[0].content,/"needsInteraction":true/);
 assert.match(requests[0].messages[1].content,/"source":"voice"/);
 await assert.rejects(evaluate({scenario,session,command,task:'example'}),/HELP_UNAVAILABLE/);
 assert.equal(requests.length,2);
});

test('grounded coaching survives signed resume, old decision disappears, invented correction is omitted',()=>{
 const ctx=tutor.lessonFor({level:'B1',lessonId:12});
 let {session}=tutor.newSession(ctx,'synthetic');
 const line='Jeg vil flytte avtalen til lørdag.';
 const data={understood:true,intent:'answer',advanceTurn:true,question:'Passer lørdag klokka to?',questionTranslation:'E bine sâmbătă la două?',
   reply:'Det kan vi gjøre.',memory:'lørdag',correctionConfidence:'high',correction:{original:'Jeg går',corrected:'Jeg gikk',explanation:'Trecutul verbului „å gå” este neregulat.',goalIds:[]},
   coach:{quote:'flytte avtalen',strength:'Ai cerut mutarea programării.',alternative:'endre tidspunktet',practice:'Mută o întâlnire de dimineață.'}};
 session.memory=['fredag'];
 const response=tutor.finalizeTurn(data,session,ctx,line);
 assert.deepEqual(response.reviewCandidates,[]);
 const next=tutor.nextSession(session,line,response);
 assert.deepEqual(next.memory,['lørdag']);
 assert.equal(tutor.learningSummary(next,ctx).coach,undefined);
 const restored=tutor.verifySession(tutor.signSession(next),'synthetic').session;
 assert.deepEqual(tutor.learningSummary({...restored,done:true},ctx).coach,data.coach);
 const invalid=tutor.finalizeTurn({...data,coach:{...data.coach,quote:'not in the answer'}},session,ctx,line);
 assert.equal(invalid.coach,null);
});
