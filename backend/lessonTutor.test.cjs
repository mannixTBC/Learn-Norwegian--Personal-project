'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
process.env.CHAT_SESSION_SECRET='offline-lesson-test';
const {catalog,languageMiddleware}=require('./languageContext');
const tutor=require('./chatTutor');
const policy=require('./dialoguePolicy');

function withPair(pair,fn){
 const [target,support]=pair.split(':');
 let value;
 languageMiddleware({baseUrl:'/api/chat',get:key=>({'X-NordLingo-Learning-Language':target,'X-NordLingo-Support-Language':support})[key]},
  {set(){},status(){return {json:error=>{throw Error(JSON.stringify(error));}};}},()=>{value=fn(target,support);});
 return value;
}
// The parsed model output of an ordinary, accepted answer.
const answer=(extra={})=>({coach:null,understood:true,intent:'answer',advanceTurn:true,reply:'Så fint.',question:'Hva drikker du om morgenen?',
 questionTranslation:'Ce bei dimineața?',suggestions:[],correction:null,memory:null,correctionConfidence:'none',complete:false,evidence:[],coveredQuestions:[],...extra});
const fix=(original,corrected,explanation='',goalIds=[])=>({correction:{original,corrected,explanation,goalIds},correctionConfidence:'high'});
const note=(message,...args)=>policy.correctionCandidate(answer(fix(...args)),message);
const routine=()=>{const context=tutor.lessonFor({level:'A1',lessonId:9});return {context,session:tutor.newSession(context,'learner').session};};
const turn=(session,context,message,extra)=>{const result=tutor.finalizeTurn(answer(extra),session,context,message);
 return {result,session:result.advanceTurn?tutor.nextSession(session,message,result):tutor.sessionWithAssistantResponse(session,result,message)};};

test('a correction shows the learner their own words, the right form and the reason, whatever is quoted in it',()=>{
 const said='Jeg stå opp klokka sju og jeg ikke jobber hjemme';
 assert.deepEqual(note(said,'stå opp','står opp','Im Präsens endet das Verb auf „-r“: „verbet i presens“.'),
  {original:'stå opp',corrected:'står opp',explanation:'Im Präsens endet das Verb auf „-r“: „verbet i presens“.'});
 assert.equal(note(said,'stå','står','Verbul la prezent se termină în „-r”.').corrected,'står');
 // The model may change case or punctuation while copying; the learner still reads what they said.
 assert.equal(note(said,'„Jeg ikke jobber.“','jeg jobber ikke','„ikke“ steht hinter dem Verb.').original,'jeg ikke jobber');
 assert.equal(note('Ich habe zwei Apfel','zwei Apfel','zwei Äpfel','Pluralul lui „Apfel” primește umlaut.').corrected,'zwei Äpfel');
 assert.equal(note('jeg spiller fotball kamp','fotball kamp','fotballkamp','Substantivele compuse se scriu împreună.').corrected,'fotballkamp');
});
test('a correction is refused when it is not about what the learner said or changes nothing',()=>{
 const said='jeg stå opp klokka sju';
 assert.equal(note(said,'jeg spise brød','jeg spiser brød','Prezent cu -r la acest verb.'),null);
 assert.equal(note(said,'jeg stå opp','verbet i presens','Regula prezentului este aceasta.'),null);
 assert.equal(note(said,'jeg stå opp','Jeg stå opp!','Majusculă la început de propoziție.'),null);
 assert.equal(note(said,'','jeg står opp',''),null);
 assert.equal(note('mitt nummer er 12345678','nummer er 12345678','nummeret er 12345678','Forma articulată este necesară aici.'),null);
 assert.equal(policy.correctionCandidate(answer({...fix('stå','står','Prezentul primește terminația -r.'),correctionConfidence:'uncertain'}),said),null);
 assert.equal(policy.correctionCandidate(answer({correction:'„stå” → „står”',correctionConfidence:'high'}),said),null);
});
test('an explanation that only repeats the two forms is left out, the correction stays',()=>{
 assert.deepEqual(note('jeg stå opp','jeg stå opp','jeg står opp','„jeg stå opp” → „jeg står opp”'),{original:'jeg stå opp',corrected:'jeg står opp',explanation:''});
});

test('a goal about a form is not credited on the words that got it wrong, other goals and words are',()=>{
 const {context,session}=routine();
 const goals=policy.goalsFor(context),ikke=goals.find(goal=>goal.label.includes('„ikke”')).id;
 const said='nei jeg ikke jobber hjemme men jeg lager ikke mat';
 const progress=(quote,id=ikke,goalIds=[])=>policy.applyEvidence(session,context,answer({...fix('jeg ikke jobber','jeg jobber ikke','„ikke” stă după verb în propoziția principală.',goalIds),evidence:[{id,quote}]}),said).progress;
 assert.deepEqual(progress('jeg ikke jobber hjemme'),{});
 assert.equal(progress('jeg lager ikke mat')[ikke].status,'independent');
 // Saying what you do not do is communicated, unless the model says that this goal is the one missed.
 assert.equal(progress('jeg ikke jobber hjemme','o2').o2.status,'independent');
 assert.deepEqual(progress('jeg ikke jobber hjemme','o1',['o1']),{});
 // An unusable correction must not cost the learner a goal.
 assert.equal(policy.applyEvidence(session,context,answer({...fix('hun ikke spiser','hun spiser ikke','„ikke” stă după verb.',[ikke]),evidence:[{id:ikke,quote:'jeg lager ikke mat'}]}),said).progress[ikke].status,'independent');
});

test('a longer question is new, the same question behind a greeting is not',()=>{
 const {context,session}=routine();
 const ask=question=>turn(session,context,'Jeg står opp klokka sju.',{question}).result.question;
 assert.equal(ask('Når står du opp i helgen?'),'Når står du opp i helgen?');
 assert.equal(ask('Hvorfor står du opp klokka sju?'),'Hvorfor står du opp klokka sju?');
 for(const repeated of ['Når står du opp?','Og når står du opp?','Hei, når står du opp?'])assert.notEqual(ask(repeated),repeated);
});
test('a dialogue whose follow-ups extend earlier questions keeps going while goals are open',()=>{
 let {context,session}=routine();
 const questions=['Hva spiser du til frokost?','Jobber du hjemme?','Hva gjør du hjemme?','Hva gjør du hjemme før du tar bussen?'];
 for(const [index,question] of questions.entries())({session}=turn(session,context,'Jeg gjør noe nummer '+index,{question,coveredQuestions:[{index:Math.min(index,2),quote:'Jeg gjør noe'}]}));
 assert.equal(session.done,false);assert.equal(session.lastQuestion,questions[3]);
});
test('with an objective still open Nora may return once to an earlier question instead of ending',()=>{
 let {context,session}=routine();
 const all=[0,1,2].map(index=>({index,quote:'Jeg spiser'}));
 const say=(question,evidence=[])=>{const next=turn(session,context,'Jeg spiser.',{question,coveredQuestions:all,evidence});session=next.session;return next.result;};
 assert.equal(say('Hva spiser du?').question,'Hva spiser du?');
 assert.equal(say('Når står du opp?').question,'Når står du opp?');
 assert.equal(say('Hva spiser du?').question,'Hva spiser du?');
 assert.equal(say('Når står du opp?').done,true,'not a third time');
 ({context,session}=routine());say('Hva spiser du?');
 assert.equal(say('Når står du opp?',['o0','o1','o2'].map(id=>({id,quote:'Jeg spiser'}))).done,true,'nothing left to come back for');
 ({context,session}=routine());say('Hva spiser du?');
 assert.equal(say('Hva spiser du?').done,true,'never the question just answered');
});
test('a reply that also carries the question keeps its reaction',()=>{
 const {context,session}=routine();
 const reply=text=>turn(session,context,'Jeg står opp klokka sju.',{reply:text}).result.reply;
 assert.equal(reply('Klokka sju er tidlig. Hva drikker du om morgenen?'),'Klokka sju er tidlig.');
 assert.equal(reply('Bra! Klokka sju er tidlig. Du er flink. Da får du god tid til frokost om morgenen.'),'Bra! Klokka sju er tidlig.');
 assert.equal(reply('Hva drikker du om morgenen?'),'Takk for svaret.');
 withPair('fr:ro',()=>{const {context,session}=routine();
  assert.equal(turn(session,context,'Je me lève à sept heures.',{reply:'Sept heures, c’est tôt ! Tu bois quoi ?',question:'Tu bois quoi le matin ?'}).result.reply,'Sept heures, c’est tôt !');});
});
test('a scene Nora has closed is not reopened with a question that is already settled',()=>{
 let {context,session}=routine();
 ({session}=turn(session,context,'Jeg står opp klokka sju og drikker kaffe.',{evidence:[{id:'o0',quote:'Jeg står opp klokka sju'},{id:'o1',quote:'drikker kaffe'}]}));
 const open=turn(session,context,'Ha det!',{reply:'Ha det bra!',question:null,complete:true});
 assert.equal(open.session.done,false,'an objective is still missing');
 const closed=turn(session,context,'Jeg jobber ikke hjemme.',{reply:'Ha det bra!',question:null,complete:true,evidence:[{id:'o2',quote:'Jeg jobber ikke hjemme'}]});
 assert.equal(closed.session.done,true);assert.equal(closed.result.question,null);
 assert.equal(policy.learningSummary(closed.session,context).complete,false,'the missing criterion is still reported');
});
test('a question settled by an earlier answer is not asked again',()=>{
 let {context,session}=routine();
 ({session}=turn(session,context,'Jeg står opp klokka sju og spiser brød.',{question:'Hva gjør du etterpå?'}));
 const next=turn(session,context,'Jeg tar bussen.',{question:null,coveredQuestions:[{index:1,quote:'spiser brød'},{index:2,quote:'aldri sagt'}]});
 assert.equal(next.result.question,context.lesson.conversationPrompts[2][0]);
});
test('asking exactly Nora\'s question counts when the lesson teaches that question, not as an echo',()=>{
 const context=tutor.lessonFor({level:'A1',lessonId:14});
 const session={...tutor.newSession(context,'learner').session,lastQuestion:'Hvor er melken?',askedQuestions:['Hvor er melken?']};
 const good=turn(session,context,'Hvor er melken?',{evidence:[{id:'o0',quote:'Hvor er melken'}]});
 assert.equal(good.result.advanceTurn,true);assert.equal(good.session.progress.o0.status,'independent');
 // The model must first say whose line it is, and only when the words are the same.
 const schema=message=>tutor.buildCompletionRequest(context,session,message).response_format.json_schema.schema;
 assert.deepEqual(schema('hvor er melken').properties.askedForGoal.enum,['o0','o1','o2','none']);
 assert.equal(schema('Jeg leter etter melk.').properties.askedForGoal,undefined);
 const parsed=sceneRole=>tutor.parseCompletion({choices:[{finish_reason:'stop',message:{content:JSON.stringify({...answer({intent:'repeat',advanceTurn:false}),sceneRole,askedForGoal:'o0'})}}]});
 assert.equal(tutor.finalizeTurn(parsed('learner'),session,context,'Hvor er melken?').progress.o0.status,'independent');
 assert.equal(tutor.finalizeTurn(parsed('nora'),session,context,'Hvor er melken?').advanceTurn,false);
 assert.equal(tutor.finalizeTurn({...parsed('learner'),askedForGoal:'c0'},session,context,'Hvor er melken?').advanceTurn,false);
 const echo=turn(session,context,'Hvor er melken?',{});
 assert.equal(echo.result.advanceTurn,false);assert.match(echo.result.reply,/repetat întrebarea/);
 assert.equal(turn({...session,progress:good.session.progress},context,'Hvor er melken?',{evidence:[{id:'o0',quote:'Hvor er melken'}]}).result.advanceTurn,false);
});

const aboutTheText=/dialog|\b(?:Lars|Mihai|Ana|Anna|Tom|Marc|Carlos|Lucas)\b|диалоз|діалоз|حوار/iu;
for(const pair of catalog.releasedPairs)test('lesson questions are for the learner, not about the printed dialogue '+pair,()=>{
 withPair(pair,(target,support)=>{
  const rows=require('./lessonPrompts.json');let replaced=0;
  for(const level of ['A1','A2'])for(let lessonId=1;lessonId<=24;lessonId++){
   const {lesson,direction}=tutor.lessonFor({level,lessonId});
   for(const [question,translation] of lesson.conversationPrompts)assert.doesNotMatch(question+' '+translation,aboutTheText,lesson.uid);
   if(!rows[lesson.uid])continue;
   for(const index of Object.keys(rows[lesson.uid]).filter(key=>key!=='byCourse')){
    const row=rows[lesson.uid].byCourse?.[target]?.[index]||rows[lesson.uid][index];replaced++;
    assert.deepEqual(lesson.conversationPrompts[index],[row[target],row[support]],lesson.uid);
    assert.ok(row[target].split(/\s+/).length<=12&&/[?？]$/.test(row[target]),row[target]);
   }
   // The scenario given to the model must not keep the old opening either.
   const scenario=direction.scenario?.norwegian||direction.scenario;
   assert.equal(scenario,lesson.conversationPrompts[0][0],lesson.uid);
  }
  assert.equal(replaced,23);
  // The shop assistant and the shop do not speak the customer's line.
  for(const [level,lessonId] of [['A1',14],['A2',5],['A2',23]]){
   const {lesson}=tutor.lessonFor({level,lessonId});
   assert.ok(!lesson.dialogue.some(line=>line[1].includes(lesson.conversationPrompts[0][0])),lesson.uid);
  }
 });
});

test('an active dialogue is renewed, up to two hours, also when its token is from before this release',()=>{
 const minute=60_000,{context}=routine(),{session}=tutor.newSession(context,'learner',0);
 assert.equal(session.expires,15*minute);
 assert.equal(tutor.renewSession(session,14*minute).expires,29*minute);
 assert.equal(tutor.renewSession(session,119*minute).expires,120*minute);
 const {started,...old}=session;
 assert.equal(tutor.renewSession(old,10*minute).started,0);
 assert.equal(tutor.renewSession(old,10*minute).expires,25*minute);
 assert.throws(()=>tutor.verifySession(tutor.signSession(session),'learner',16*minute),/expirat/);
 assert.equal(tutor.verifySession(tutor.signSession(tutor.renewSession(session,14*minute)),'learner',16*minute).session.id,session.id);
 assert.throws(()=>tutor.verifySession(tutor.signSession(tutor.renewSession(session,119*minute)),'learner',121*minute),/expirat/);
});

// The real router, with accounts, quota and the provider replaced.
const calls=[],usage=[];let charged=0,refunded=0,replies=[];
const stub=(path,exports)=>{const id=require.resolve(path);require.cache[id]={id,filename:id,loaded:true,exports};};
stub('./middleware/authSupabaseUser',{requireAuth:(req,res,next)=>{req.userId=req.get('x-user')||'learner';next();}});
stub('./chatUsage',{consumeChatQuota:async req=>{charged++;return req.chatQuotaResult={allowed:true,remaining:20-charged};},
 refundChatQuota:async req=>{refunded++;req.chatQuotaResult=null;},recordChatUsage:async(req,value)=>{usage.push(value);}});
stub('./openai',{isOpenAIConfigured:()=>true,getOpenAI:()=>({chat:{completions:{create:async(request,options)=>{
 calls.push({request,options});const next=replies.length>1?replies.shift():replies[0];
 await new Promise(resolve=>setTimeout(resolve,5));
 if(next instanceof Error)throw next;
 return {choices:[{finish_reason:'stop',message:{content:typeof next==='string'?next:JSON.stringify(next)},...(next.choice||{})}],usage:{prompt_tokens:10,completion_tokens:2,total_tokens:12}};
}}}})});
const app=express();app.use(express.json());app.use('/api/chat',require('./routes/chat'));
const {inProcessFetch}=require('./testSupport');
const post=async(path,body,user='learner')=>{const response=await inProcessFetch(app)('/api/chat/'+path,{method:'POST',headers:{'Content-Type':'application/json','x-user':user},body:JSON.stringify(body)});
 return {status:response.status,body:await response.json()};};
const open=async()=>(await post('start',{level:'A1',lessonId:9})).body.sessionToken;
const reset=(...next)=>{calls.length=usage.length=0;charged=refunded=0;replies=next;};
const expiresAt=token=>JSON.parse(Buffer.from(token.split('.')[0],'base64url')).expires;

test('the same turn sent twice, together or later, is evaluated and charged once',async()=>{
 reset(answer());const sessionToken=await open(),body={sessionToken,message:'Jeg står opp klokka sju.'};
 const [first,second]=await Promise.all([post('turn',body),post('turn',body)]);
 const third=await post('turn',body);
 assert.equal(first.status,200);assert.deepEqual(second.body,first.body);assert.deepEqual(third.body,first.body);
 assert.equal(calls.length,1);assert.equal(charged,1);
 await post('turn',{...body,message:'Jeg står opp klokka åtte.'});
 assert.equal(charged,2,'another answer to the same question is a new turn');
 assert.equal((await post('turn',body,'someone-else')).status,401,'a stored reply is not served to another account');
});
test('a turn that failed can be sent again',async()=>{
 reset(new Error('upstream'));const body={sessionToken:await open(),message:'Jeg står opp klokka sju.'};
 assert.equal((await post('turn',body)).status,502);
 assert.equal(refunded,1);assert.equal(calls.length,1,'a provider error is not repeated by itself');
 replies=[answer()];
 assert.equal((await post('turn',body)).body.turn,1);
});
test('an unusable model answer gets one more attempt under the same charge',async()=>{
 reset('{"understood":tr',answer());
 const reply=await post('turn',{sessionToken:await open(),message:'Jeg står opp klokka sju.'});
 assert.equal(reply.status,200);assert.equal(reply.body.turn,1);
 assert.equal(calls.length,2);assert.equal(charged,1);assert.equal(refunded,0);
 assert.deepEqual(usage.map(value=>value.total_tokens),[24],'both attempts are accounted for');
 assert.ok(calls[1].request.max_completion_tokens>calls[0].request.max_completion_tokens);
 assert.ok(calls[0].options.timeout+calls[1].options.timeout<=30_000&&calls[1].options.timeout<=15_000);
 reset('not json');
 assert.equal((await post('turn',{sessionToken:await open(),message:'Jeg spiser brød.'})).status,502);
 assert.equal(calls.length,2,'never a third attempt');assert.equal(charged,1);assert.equal(refunded,1);
});
test('no second attempt once the time is spent',async()=>{
 reset('not json');const sessionToken=await open(),now=Date.now;let shift=0;
 const {push}=calls;calls.push=(...values)=>{shift=22_000;return push.apply(calls,values);};
 Date.now=()=>now()+shift;
 try{assert.equal((await post('turn',{sessionToken,message:'Jeg spiser ost.'})).status,502);assert.equal(calls.length,1);}
 finally{Date.now=now;calls.push=push;}
});
test('every accepted reply renews the session the app stores',async()=>{
 reset(answer());const sessionToken=await open(),now=Date.now;
 Date.now=()=>now()+10*60_000;
 try{
  const spoken=await post('turn',{sessionToken,message:'Jeg står opp klokka sju.'});
  const repeated=await post('turn',{sessionToken,message:'Repetă'});
  for(const reply of [spoken,repeated])assert.ok(expiresAt(reply.body.sessionToken)-expiresAt(sessionToken)>9*60_000);
 }finally{Date.now=now;}
});
test('repeating the question that opened the lesson never earns a goal',()=>{
 const {context,session}=routine();
 const goal=policy.goalsFor(context).find(item=>item.kind==='objective').id;
 const {result}=turn(session,context,session.lastQuestion,{sceneRole:'learner',askedForGoal:goal,evidence:[{id:goal,quote:session.lastQuestion}]});
 assert.equal(result.intent,'repeat');
 assert.equal(result.advanceTurn,false);
 assert.ok(!(result.evidence||[]).length);
});
test('a missing accent is not shown as a mistake, another letter still is',()=>{
 assert.equal(note('mi mama esta en casa','mi mama esta en casa','mi mamá está en casa','Lipsesc accentele pe ultimele silabe.'),null);
 assert.equal(note('je suis alle a Paris','alle a','allé à','Participiul se scrie cu accent aici.'),null);
 assert.equal(note('mi mama estan en casa','mama estan','mamá está','Subiectul la singular cere verbul la singular.').corrected,'mamá está');
 assert.equal(note('zwei Apfel','zwei Apfel','zwei Äpfel','Pluralul lui „Apfel” primește umlaut.').corrected,'zwei Äpfel');
 assert.equal(note('jeg gar hjem','gar','går','Verbul „gå” se scrie cu å.').corrected,'går');
});
test('a question that comes back says what is still missing, in every support language',()=>{
 for(const support of Object.keys(require('./conversation-v2/languages.mjs').supportLanguages)){
  const pair=(support==='de'?'nb':'de')+':'+support;
  withPair(pair,()=>{
   const context=tutor.lessonFor({level:'A1',lessonId:1});let session=tutor.newSession(context,'learner').session;
   const [first,second]=context.lesson.conversationPrompts.map(([question])=>question);
   const say=question=>{const next=turn(session,context,'Mir gut.',{reply:'Gut.',question,coveredQuestions:[0,1,2].map(index=>({index,quote:'Mir gut'}))});session=next.session;return next.result;};
   assert.equal(say('Und was machst du heute?').reply,'Gut.','a new question needs no explanation: '+pair);
   const back=say(first);
   const missing=policy.goalsFor(context).find(goal=>goal.kind==='objective').label.replace(/[.!?]+$/u,'');
   assert.equal(back.question,first);assert.notEqual(first,second);
   assert.ok(back.reply.startsWith('Gut.\n')&&back.reply.endsWith(missing+'.'),pair+': '+back.reply);
  });
 }
});
test('a wrong form that keeps a goal open is shown at once, any other mistake waits for the end',()=>{
 const context=tutor.lessonFor({level:'A1',lessonId:1}),session=tutor.newSession(context,'learner').session;
 const form=policy.goalsFor(context).find(goal=>goal.label.includes('„Jeg heter”')).id;
 const say=(message,...args)=>turn(session,context,message,{reply:'Hyggelig å møte deg.',question:'Hva liker du?',...fix(...args),evidence:[{id:'o1',quote:message}]});
 const shown=say('Jeg hete Alex','Jeg hete','Jeg heter Alex.','Verbul la prezent primește terminația „-r”.',[form]).result;
 assert.equal(shown.reply,'Hyggelig å møte deg.\nReține: „Jeg heter Alex”.');
 assert.equal(shown.progress.o1.status,'independent','the name itself was said');assert.equal(shown.progress[form],undefined);
 assert.equal(say('Jeg heter Alex og liker et bok','et bok','en bok','Substantivul „bok” nu este neutru aici.').result.reply,'Hyggelig å møte deg.');
 // Nothing is added to the last reply: the final feedback says it.
 const last=turn(session,context,'Jeg hete Alex',{reply:'Ha det bra.',question:null,...fix('Jeg hete','Jeg heter','Verbul la prezent primește terminația „-r”.',[form])});
 if(last.result.done)assert.equal(last.result.reply,'Ha det bra.');
});
test('an answer to something else gets the meaning of the question that stands, help and a repetition do not',()=>{
 for(const support of ['ro','en','de','es','pl','lt','uk','ar'])withPair('nb:'+support,()=>{
  const context=tutor.lessonFor({level:'A1',lessonId:1}),session=tutor.newSession(context,'learner').session;
  const say=intent=>turn(session,context,'Jeg er litt trøtt.',{intent,advanceTurn:false,reply:'Jeg skjønner.'}).result;
  const meaning=context.lesson.conversationPrompts[0][1],other=say('other');
  assert.equal(other.question,context.lesson.conversationPrompts[0][0]);
  assert.ok(other.reply.startsWith('Jeg skjønner.\n')&&other.reply.includes(meaning),support+': '+other.reply);
  assert.equal(say('help').reply,'Jeg skjønner.');assert.equal(say('repeat').reply,'Jeg skjønner.');
 });
});
test('a line in the support language is shown and never reaches the text that the voice reads',()=>{
 for(const support of ['ro','en','de','es','pl','lt','uk','ar'])withPair('nb:'+support,()=>{
  const context=tutor.lessonFor({level:'A1',lessonId:1}),session=tutor.newSession(context,'learner').session;
  const result=turn(session,context,'Jeg er litt trøtt.',{intent:'other',advanceTurn:false,reply:'Jeg skjønner.'}).result;
  assert.ok(result.hint&&result.reply.endsWith('\n'+result.hint),support);
  const said=value=>value.history.at(-1).content;
  assert.equal(said(tutor.sessionWithAssistantResponse(session,result,'Jeg er litt trøtt.')),'Jeg skjønner. '+result.question);
  const next=tutor.nextSession(session,'Jeg hete Alex.',{...result,advanceTurn:true,done:false});
  assert.equal(said(next),'Jeg skjønner. '+result.question);
  assert.equal(said(tutor.nextSession(session,'Hei.',{reply:'Hei!',question:'Hva heter du?'})),'Hei! Hva heter du?');
 });
});
