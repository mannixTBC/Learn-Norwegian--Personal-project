'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {practicalConversations}=require('./conversation-v2/practicalCatalog.mjs');
const {freeConversations}=require('./conversation-v2/freeCatalog.mjs');
const {learningLanguages,supportLanguages,supportedPair,closings}=require('./conversation-v2/languages.mjs');
const {createAiEvaluator}=require('./conversation-v2/aiEvaluator.mjs');
const {createSession,applyCommand,sessionView}=require('./conversation-v2/engine.mjs');
const {createTurnStream}=require('./conversation-v2/turnStream.mjs');
const {partnerFacts,openQuestions,openClosings}=require('./conversation-v2/practicePartner.mjs');
const {assent,bareAgreement}=require('./conversation-v2/pedagogy.mjs');

const find=(language,family)=>practicalConversations.find(s=>s.learningLanguage===language&&s.familyId==='v2-'+family);
// lines alternate learner, Nora. The goals in met rest on the learner's first line.
function begin(language,family,{lines=[],met=[],variantId='reference',supportLanguage=language==='ro'?'en':'ro',turnCount}={}){
 const scenario=find(language,family);
 const session=createSession({scenario,sessionId:'s',ownerId:'o',supportLanguage,mode:'scenario',variantId,now:1});
 lines.forEach((text,i)=>session.messages.push(i%2?{id:'assistant:c'+i,role:'assistant',text}:{id:'user:c'+i,role:'user',text,source:'text'}));
 session.turnCount=turnCount??lines.length/2;
 session.assessment=session.assessment.map(row=>met.includes(row.id)?{...row,status:'met',evidence:[{messageId:'user:c0',quote:lines[0]}],context:[]}:row);
 return {scenario,session};
}
// judge: {goal:{status,declined,missing,context}} for the latest line; unnamed goals keep their status.
function model(ctx,judge,{partner=()=>({reply:'Ok.',question:'Ja?',focusId:'',usedFactIds:[]}),followUp,closing,raw}={}){
 const calls=[];
 const client={chat:{completions:{create:async(request,options)=>{
  const name=request.response_format.json_schema.name.replace('conversation_v2_','');
  calls.push({name,request,options});
  const nth=calls.filter(c=>c.name===name).length;
  let data;
  if(name==='assessment'){
   const properties=request.response_format.json_schema.schema.properties.criteria.items.properties;
   const key=Object.keys(properties).find(k=>k.startsWith('missingIn'));
   const latest=JSON.parse(request.messages[1].content).transcript.at(-1);
   data={coach:null,languageNotes:[],criteria:ctx.scenario.criteria.map(c=>{
    const row=judge[c.id],old=ctx.session.assessment.find(a=>a.id===c.id);
    if(!row)return {id:c.id,status:old.status,evidence:old.evidence,context:old.context,declined:false,[key]:''};
    return {id:c.id,status:row.status,evidence:row.status==='missing'?[]:row.evidence||[{messageId:latest.id,quote:latest.text}],context:row.context||[],declined:!!row.declined,[key]:row.missing||''};
   })};
  }else if(name==='partner')data=partner(nth,request);
  else if(name==='follow_up'){if(!followUp)throw Error('offline');data=followUp(request);}
  else if(name==='open_closing'){if(!closing)throw Error('offline');data=closing(request);}
  else throw Error(name);
  const content=raw?.(name,nth,data)??JSON.stringify(data);
  if(!request.stream)return {choices:[{finish_reason:'stop',message:{content}}]};
  return (async function*(){for(let i=0;i<content.length;i+=9)yield {choices:[{delta:{content:content.slice(i,i+9)}}]};yield {choices:[{delta:{},finish_reason:'stop'}]};})();
 }}}};
 return {calls,evaluate:createAiEvaluator({client,settings:{model:'mock'}})};
}
async function say(ctx,text,judge,options={}){
 const {calls,evaluate}=model(ctx,judge,options);
 const command={type:'turn',commandId:'now',expectedRevision:ctx.session.revision,text,source:'text'};
 const frames=[];
 const stream=options.stream?{mark(){},start:(_,first)=>frames.push({first,calls:calls.length}),more:(_,part)=>frames.push({part}),preview(){},finishSpeech:(_,reply)=>frames.push({reply})}:undefined;
 const evaluation=await evaluate({...ctx,command,...(stream?{stream}:{})});
 const session=applyCommand({...ctx,ownerId:'o',command,evaluation,now:2});
 return {session,evaluation,calls,frames,reply:evaluation.reply,status:session.assessment.map(c=>c.status),names:calls.map(c=>c.name)};
}

const destination={nb:'Til sentralstasjonen, takk.',en:'To the central station, please.',de:'Zum Hauptbahnhof, bitte.',fr:'À la gare centrale, s’il vous plaît.',es:'A la estación central, por favor.',
 pt:'Para a estação central, por favor.',da:'Til hovedbanegården, tak.',it:'Alla stazione centrale, per favore.',sv:'Till centralstationen, tack.',nl:'Naar het centraal station, alstublieft.'};
const no={nb:'Nei.',en:'No.',de:'Nein.',fr:'Non.',es:'No.',pt:'Não.',da:'Nej.',it:'No.',sv:'Nej.',nl:'Nee.'};
const sum={nb:'180 kroner',sv:'190 kronor',da:'120 kroner'};
const refusals={nb:'Nei takk, jeg går heller.',en:'No, thank you. That’s too expensive.',de:'Nein, danke. Das ist mir zu teuer.',fr:'Non, merci. C’est trop cher.',es:'No, gracias. Es demasiado caro.',
 pt:'Não, obrigado. É caro demais.',da:'Nej tak. Det er for dyrt.',it:'No, grazie. È troppo caro.',sv:'Nej tack. Det är för dyrt.',nl:'Nee, dank u. Dat is te duur.'};

test('a bare no to another question never cancels the taxi, in any course, whatever the assessor says',async()=>{
 for(const language of Object.keys(learningLanguages)){
  const offer=(sum[language]||'15 euro')+'.';
  for(const [variantId,question,before] of [['complication','Bus?',[]],['reference','Cash?',[offer]]]){
   const ctx=begin(language,'taxi-station',{variantId,met:['goal-1','goal-2'],lines:[destination[language],[...before,question].join(' ')]});
   for(const status of ['contradicted','missing']){
    const result=await say(ctx,no[language],{'goal-3':{status,missing:'acordul'}});
    assert.equal(result.status[2],'missing',language+variantId+status);
    assert.ok(result.names.includes('partner'),language+variantId);
   }
  }
 }
});
test('a Norwegian no is a refusal at once only after the question about the trip itself',async()=>{
 const {earlyPractice}=require('./conversation-v2/practicePolicy.mjs');
 const lead=(line,text)=>{const ctx=begin('nb','taxi-station',{met:['goal-1','goal-2'],lines:[destination.nb,text]});return earlyPractice(ctx.scenario,ctx.session,line).lead;};
 for(const text of ['Det koster cirka 180 kroner. Passer det?','Turen koster 180 kr. Vil du ta turen?','Det blir 180 kroner. Skal vi kjøre?','Det koster 180 kroner.'])assert.match(lead('Nei.',text)||'',/helt i orden/,text);
 for(const text of ['Til busstasjonen, sa du?','Betaler du med kontanter?','Det koster 180 kroner. Betaler du med kort?','Det koster 180 kroner. Vil du ha kvittering?','Har du bagasje?'])assert.equal(lead('Nei.',text),undefined,text);
 assert.match(lead('Nei takk, det er for dyrt.','Betaler du med kort?'),/helt i orden/);
});
test('a refused trip ends the matter politely in every course, without another call or question',async()=>{
 const replies=new Set();
 for(const language of Object.keys(learningLanguages)){
  const ctx=begin(language,'taxi-station',{met:['goal-1','goal-2'],lines:[destination[language],(sum[language]||'15 euro')+'. Ok?']});
  const result=await say(ctx,refusals[language],{'goal-3':{status:'contradicted',declined:true}});
  assert.equal(result.status[2],'contradicted',language);
  assert.deepEqual(result.names,['assessment'],language);
  assert.doesNotMatch(result.reply,/\?/,language);
  replies.add(result.reply);
  // A counter-offer or a question in the same breath gets an answer of its own.
  for(const line of [refusals[language]+' Bus?',refusals[language]+' 10 euro.'])
   assert.ok((await say(ctx,line,{'goal-3':{status:'contradicted',declined:true}})).names.includes('partner'),line);
 }
 // Norwegian and Danish share their first sentence only.
 assert.equal(replies.size,10);
});

const lead=ctx=>({'goal-1':{status:'met'},'goal-3':{status:'missing',missing:'ziua și ora alese'},...ctx});
test('the assessor names what is missing: Nora leads to it and the final screen shows it',async()=>{
 for(const supportLanguage of Object.keys(supportLanguages)){
  const ctx=begin('nb','doctor-booking-phone',{supportLanguage});
  const missing={ar:'اليوم والساعة',uk:'день і година'}[supportLanguage]||'ziua și ora';
  const result=await say(ctx,'Jeg vil ha en time.',{'goal-1':{status:'met',missing:'not for a met goal'},'goal-2':{status:'missing',missing},'goal-3':{status:'missing',missing:'goal-3: '+missing}});
  const [assessment,partner]=result.calls.map(c=>c.request);
  assert.ok(Object.hasOwn(assessment.response_format.json_schema.schema.properties.criteria.items.properties,'missingIn'+supportLanguages[supportLanguage]));
  assert.ok(partner.messages[0].content.includes(missing));
  assert.deepEqual(result.session.gaps,{'goal-2':missing});
  const ended=applyCommand({scenario:ctx.scenario,session:result.session,ownerId:'o',command:{type:'finish',commandId:'end',expectedRevision:1},now:3});
  const view=sessionView(ended).feedback;
  assert.deepEqual(view.remaining.map(r=>r.gap),[missing,undefined]);
  assert.ok(!('gaps' in sessionView(ended)));
 }
 // Another script than the support language's is not shown.
 const other=await say(begin('nb','doctor-booking-phone',{supportLanguage:'ar'}),'Hei.',{'goal-2':{status:'missing',missing:'the day'}});
 assert.deepEqual(other.session.gaps,{});
});
test('a session saved before these notes existed, and an assessor that omits them, still work',async()=>{
 const ctx=begin('nb','doctor-booking-phone');
 const result=await say(ctx,'Jeg vil ha en time.',{'goal-1':{status:'met'}},{raw:(name,_,data)=>name==='assessment'
  ?JSON.stringify({...data,criteria:data.criteria.map(({id,status,evidence,context})=>({id,status,evidence,context}))}):JSON.stringify({reply:'Greit. Hvilken dag passer?',usedFactIds:[]})});
 assert.equal(result.reply,'Greit. Hvilken dag passer?');
 delete result.session.gaps;
 const ended=applyCommand({scenario:ctx.scenario,session:result.session,ownerId:'o',command:{type:'finish',commandId:'end',expectedRevision:1},now:3});
 assert.deepEqual(ended.feedback.remaining.map(r=>r.id),['goal-2','goal-3']);
});
test('no dead end while a goal is open: one short call at most, after the first sentence is on its way',async()=>{
 const open={'goal-1':{status:'met'},'goal-2':{status:'missing',missing:'ora'},'goal-3':{status:'missing'}};
 const flat=()=>({reply:'Det er notert.',question:'',focusId:'goal-2',usedFactIds:[]});
 const asked=await say(begin('nb','doctor-booking-phone'),'Jeg vil ha time.',open,{partner:flat,stream:true,followUp:()=>({question:'Når kan du komme?'})});
 assert.equal(asked.reply,'Det er notert. Når kan du komme?');
 assert.deepEqual(asked.names,['assessment','partner','follow_up']);
 assert.deepEqual(asked.frames[0],{first:'Det er notert.',calls:2});
 // An unusable question, a failed call and a turn that is not spoken all get the fixed one.
 for(const [language,options] of [...Object.keys(learningLanguages).map(l=>[l,{stream:true}]),['nb',{}],['nb',{stream:true,followUp:()=>({question:'Kom klokka ni.'})}]]){
  const fixed=await say(begin(language,'doctor-booking-phone'),'Alex Berg.',open,{partner:flat,...options});
  assert.equal(fixed.reply,'Det er notert. '+openQuestions[language]);
  if(!options.stream)assert.deepEqual(fixed.names,['assessment','partner']);
 }
 // The two fields become one reply. A question already asked is not doubled.
 const joined=await say(begin('nb','doctor-booking-phone'),'Jeg vil ha time.',open,{partner:()=>({reply:'Så fint.',question:'Hvilken dag?',focusId:'goal-2',usedFactIds:[]})});
 assert.equal(joined.reply,'Så fint. Hvilken dag?');assert.equal(joined.session.focusId,'goal-2');
 const once=await say(begin('nb','doctor-booking-phone'),'Jeg vil ha time.',open,{partner:()=>({reply:'Så fint. Hvilken dag?',question:'Når?',focusId:'goal-2',usedFactIds:[]})});
 assert.equal(once.reply,'Så fint. Hvilken dag?');
});
test('a declined goal is not pressed: a reply without a question stays as it is',async()=>{
 const ctx=begin('de','shift-swap',{met:['goal-1','goal-2'],lines:['Kannst du am Freitag für mich arbeiten?','Ja, wenn du am Samstag arbeitest.']});
 const result=await say(ctx,'Nein, das möchte ich nicht.',{'goal-3':{status:'contradicted',declined:true,missing:'un motiv'}},{partner:()=>({reply:'Alles klar, kein Problem.',question:'',focusId:'',usedFactIds:[]}),stream:true});
 assert.equal(result.reply,'Alles klar, kein Problem.');
 assert.deepEqual(result.names,['assessment','partner']);
 assert.match(result.calls[1].request.messages[0].content,/"declined":true/);
});

test('agreement is recognized in all ten courses, and never when it carries content',()=>{
 for(const yes of ['Ja, det høres bra ut!','Greit, takk','Yes, that’s fine.','Sounds good, thank you','Genau.','Prima, danke!','Ja, einverstanden','D’accord.','Oui, ça marche','Vale','Vale, me parece bien','Sí, claro','Tudo bem','Sim, pode ser','Ja, det er en aftale','Det lyder godt','Sì, va bene.','Va bene, grazie','Ja, det låter bra.','Självklart','Ja, dat is goed','Prima!','Akkoord','OK, perfect'])
  assert.ok(assent(yes)&&bareAgreement(yes),yes);
 for(const more of ['Ja, på onsdag','Vale, el jueves','Sì, ma non venerdì','Nein','Non','No, gracias','Oui, à 10 heures','Ja, 180 kroner','Certo che no','Klar, ich komme um acht','Prima Idee, aber zu spät',''])
  assert.ok(!assent(more)&&!bareAgreement(more),more);
 // An answer about how one is stays usable as evidence; as an answer to a plan it adds nothing.
 for(const well of ['Fine, thanks','Bra, takk','Gut, danke'])assert.ok(!assent(well)&&bareAgreement(well),well);
});
test('from B2 a bare yes to Nora’s plan does not prove the agreement; below it does, and own terms always do',async()=>{
 const run=(family,language,yes,plan,extra)=>{
  const ctx=begin(language,family,{met:['goal-1','goal-2'],lines:['Bare én funksjon er mulig.',plan]});
  return say(ctx,yes,{'goal-3':{status:'met',context:[{messageId:'assistant:c1',quote:plan}],...extra}});
 };
 const plan='Vi gjør det slik på mandag.';
 for(const [language,yes] of [['it','Sì, va bene.'],['sv','Ja, det låter bra.'],['de','Genau, prima.'],['es','Vale.'],['fr','D’accord.']]){
  const late=await run('client-scope',language,yes,plan);
  assert.equal(late.status[2],'missing',language);assert.equal(late.session.status,'active');
  assert.ok(late.session.gaps['goal-3']);
  assert.equal((await run('damaged-lamp',language,yes,plan)).status[2],'met',language);
  assert.equal((await run('client-scope',language,yes,plan,{evidence:[{messageId:'user:now',quote:yes},{messageId:'user:c0',quote:'Bare én funksjon er mulig.'}]})).status[2],'met',language);
 }
 assert.equal((await run('client-scope','nb','Ja, søk på fredag og resten på mandag.',plan)).status[2],'met');
});

test('in a reversed situation the solutions stay hidden until the learner has offered one',async()=>{
 const reversed=practicalConversations.filter(s=>s.interaction==='reversed');
 assert.ok(reversed.length>=70);
 for(const scenario of reversed)for(const variant of scenario.variants){
  const before=partnerFacts(scenario,variant.facts,[{id:'goal-2',status:'missing'}]),after=partnerFacts(scenario,variant.facts,[{id:'goal-2',status:'met'}]);
  assert.equal(before.acceptance,undefined);
  assert.ok(after.acceptance.length>20,scenario.id+variant.id);
  assert.ok(before.facts[0].text.length>40&&!/(?:^|\. )(?:Accept|What the learner can offer)/.test(before.facts[0].text),scenario.id+variant.id);
  // Nothing is lost between the two parts, the address form included.
  assert.equal([...before.facts[0].text,...after.acceptance].filter(c=>/\S/.test(c)).length,[...variant.facts[0].text].filter(c=>/\S/.test(c)).length);
 }
 const ctx=begin('fr','hotel-guest-noise',{variantId:'complication'});
 const result=await say(ctx,'Bonsoir. Quel est le problème ?',{'goal-1':{status:'met'},'goal-2':{status:'missing',missing:'o soluție'}});
 assert.doesNotMatch(result.calls[1].request.messages[0].content,/earplugs/);
 assert.match(result.calls[0].request.messages[0].content,/earplugs/);
});

test('an unreadable partner answer is asked for once more, streaming or not',async()=>{
 const open={'goal-1':{status:'met'},'goal-2':{status:'missing'}};
 for(const stream of [true,false]){
  const good=()=>({reply:'Så fint.',question:'Hvilken dag?',focusId:'goal-2',usedFactIds:[]});
  const result=await say(begin('nb','doctor-booking-phone'),'Jeg vil ha time.',open,{stream,partner:good,raw:(name,nth)=>name==='partner'&&nth===1?'oops {':undefined});
  assert.equal(result.reply,'Så fint. Hvilken dag?');
  assert.deepEqual(result.names,['assessment','partner','partner']);
  await assert.rejects(say(begin('nb','doctor-booking-phone'),'Jeg vil ha time.',open,{stream,partner:good,raw:name=>name==='partner'?'oops {':undefined}),{code:'INVALID_AI_OUTPUT'});
 }
});
test('words already heard are kept when the answer breaks off, continued once or closed with a question',async()=>{
 const open={'goal-1':{status:'met'},'goal-2':{status:'missing'}},cut='{"reply":"Legen er her i morgen. Da er';
 const continued=await say(begin('nb','doctor-booking-phone'),'Jeg vil ha time.',open,{stream:true,partner:()=>({reply:'Det passer fint.',question:'Hvilken dag?',focusId:'goal-2',usedFactIds:[]}),raw:(name,nth)=>name==='partner'&&nth===1?cut:undefined});
 assert.equal(continued.reply,'Legen er her i morgen. Det passer fint. Hvilken dag?');
 assert.deepEqual(continued.frames.filter(f=>f.first).map(f=>f.first),['Legen er her i morgen.']);
 assert.match(continued.calls[2].request.messages[0].content,/already spoken was "Legen er her i morgen\."/);
 const salvaged=await say(begin('nb','doctor-booking-phone'),'Jeg vil ha time.',open,{stream:true,raw:name=>name==='partner'?cut:undefined});
 assert.equal(salvaged.reply,'Legen er her i morgen. '+openQuestions.nb);
 assert.equal(salvaged.status[0],'met');
});
test('a free reply is retried and salvaged by the same rule, and a refusal is not repeated',async()=>{
 const scenario=freeConversations.find(s=>s.learningLanguage==='nb');
 const session=createSession({scenario,sessionId:'f',ownerId:'o',supportLanguage:'ro',mode:'free',variantId:scenario.variants[0].id,now:1});
 const run=async(answers,settings={})=>{
  let n=0;const first=[];
  const evaluate=createAiEvaluator({settings:{model:'mock',...settings},client:{chat:{completions:{create:async request=>{
   const answer=answers[Math.min(n++,answers.length-1)];
   if(!request.stream)return {choices:[{finish_reason:'stop',message:answer.refusal?answer:{content:answer}}]};
   return (async function*(){if(answer.refusal){yield {choices:[{delta:answer,finish_reason:'stop'}]};return;}for(let i=0;i<answer.length;i+=5)yield {choices:[{delta:{content:answer.slice(i,i+5)}}]};yield {choices:[{finish_reason:'stop'}]};})();
  }}}}});
  const stream={mark(){},start:(_,text)=>first.push(text),more(){},preview(){},finishSpeech(){}};
  const result=await evaluate({scenario,session,stream,command:{type:'turn',commandId:'c',expectedRevision:0,text:'Hei!',source:'text'}}).catch(error=>error);
  return {result,first,n};
 };
 const whole=JSON.stringify({reply:'Så fint! Hva liker du?',coach:null,languageNotes:[],remember:[],levelNote:''});
 const retried=await run(['{"rep',whole]);
 assert.equal(retried.result.reply,'Så fint! Hva liker du?');assert.equal(retried.n,2);
 const kept=await run(['{"reply":"Hei på deg! Jeg']);
 assert.equal(kept.result.reply,'Hei på deg!');assert.deepEqual(kept.first,['Hei på deg!']);assert.equal(kept.n,2);
 const refused=await run([{refusal:'no'}]);
 assert.equal(refused.result.code,'AI_REFUSAL');assert.equal(refused.n,1);
 // The quick model has its own fallback, which already is the one retry.
 assert.equal((await run(['oops'],{streamModel:'quick'})).n,2);
});

test('the turn limit says that the rest stays open and answers the last question when it can',async()=>{
 const lines=['Jeg vil ha time.','Når kan du komme?'],judge={'goal-3':{status:'missing',missing:'ora'}};
 for(const language of Object.keys(learningLanguages)){
  const ctx=()=>begin(language,'doctor-booking-phone',{lines,met:['goal-1'],turnCount:9});
  const fixed=await say(ctx(),'?',judge);
  assert.equal(fixed.session.outcome.reason,'turn_limit');
  assert.equal(fixed.reply,openClosings[language]);assert.notEqual(fixed.reply,closings[language]);assert.doesNotMatch(fixed.reply,/\?/);
  assert.equal(fixed.session.feedback.remaining.at(-1).gap,'ora');
 }
 const ctx=()=>begin('nb','doctor-booking-phone',{lines,met:['goal-1'],turnCount:9});
 const answered=await say(ctx(),'Er det ledig på tirsdag?',judge,{closing:()=>({reply:'Ja, tirsdag klokka 09.30 er ledig.'})});
 assert.equal(answered.reply,'Ja, tirsdag klokka 09.30 er ledig. '+openClosings.nb);
 // It is written beside the assessment, not after it.
 assert.deepEqual(answered.names,['open_closing','assessment']);
 for(const [reply,kept] of [['Vil du ha tirsdag?',''],['',''],['Tirsdag klokken 09.30 er ledig. Hvilket tidspunkt passer?','Tirsdag klokken 09.30 er ledig. ']])
  assert.equal((await say(ctx(),'Er det ledig?',judge,{closing:()=>({reply})})).reply,kept+openClosings.nb);
 // Resolved with the very last reply: the usual closing line in character.
 const resolved=await say(begin('nb','doctor-booking-phone',{lines,met:['goal-1','goal-2'],turnCount:9}),'Tirsdag klokka 9.30, takk.',{'goal-3':{status:'met',context:[{messageId:'assistant:c1',quote:'Når kan du komme?'}]}},
  {closing:()=>({reply:'Resten tar vi senere.'}),partner:()=>({reply:'Da ses vi tirsdag.',focusId:'',usedFactIds:[]})});
 assert.equal(resolved.reply,'Da ses vi tirsdag.');assert.equal(resolved.session.outcome.reason,'criteria_met');
});

test('goals about the learner accept their own story in every course, and the fruit seller does not name the right number',()=>{
 for(const scenario of practicalConversations){
  for(const c of scenario.criteria)assert.doesNotMatch(c.meaning,/using (?:the|a) (?:fictional|brief)/,scenario.id);
  if(scenario.familyId==='v2-market-fruit')assert.match(scenario.variants.find(v=>v.id==='complication').facts[0].text,/Do not mention the number/);
 }
 const own={ro:/a ta/,en:/your own/,de:/eigene/,es:/la tuya/,pl:/własne/,lt:/savo/,uk:/власний/,ar:/خبرتك الحقيقية/};
 for(const language of Object.keys(learningLanguages)){
  const scenario=find(language,'job-interview-care');
  assert.match(scenario.criteria[0].meaning,/learner's own/);
  for(const support of Object.keys(supportLanguages).filter(s=>supportedPair(language,s)))assert.match(scenario.locales[support].criteria['goal-1'],own[support]);
 }
});

test('an opening spoken before the assessment never decides, and never knows the solution, in any course',async()=>{
 const opened=async(language,family,first,variantId='reference')=>{
  const ctx=begin(language,family,{variantId}),frames=[],prompts=[];
  const evaluate=createAiEvaluator({settings:{model:'mock',streamModel:'quick',streamTier:'standard'},client:{chat:{completions:{create:async request=>{
   const name=request.response_format.json_schema.name.replace('conversation_v2_','');
   prompts.push({name,text:request.messages.map(m=>m.content).join('\n')});
   if(name==='assessment')await new Promise(done=>setTimeout(done,20));
   const properties=request.response_format.json_schema.schema.properties;
   const data=name==='opening'?{lead:first}:name==='assessment'?{coach:null,languageNotes:[],criteria:ctx.scenario.criteria.map(c=>({id:c.id,status:'missing',evidence:[],context:[]}))}
    :Object.fromEntries(Object.keys(properties).map(k=>[k,k==='reply'?'Ok?':k==='usedFactIds'?[]:'']));
   const content=JSON.stringify(data);
   return request.stream?(async function*(){yield {choices:[{delta:{content}}]};yield {choices:[{finish_reason:'stop'}]};})():{choices:[{finish_reason:'stop',message:{content}}]};
  }}}}});
  await evaluate({...ctx,command:{type:'turn',commandId:'c',expectedRevision:0,text:'Hotel 305.',source:'text'},stream:{mark(){},start:(_,text)=>frames.push(text),more(){},preview(){},finishSpeech(){}}});
  return {first:frames[0],prompts};
 };
 for(const [language,decides,neutral] of [['nb','Ja, det går fint.','Epler er alltid gode.'],['en','Yes, that works fine.','These shoes are popular.'],['de','Nein, das geht nicht.','Die Schuhe sind beliebt.'],['fr','D’accord, je comprends bien.','Ces chaussures sont populaires.'],
  ['es','Vale, lo hacemos así.','Estos zapatos son populares.'],['pt','Sim, pode ser assim.','Estes sapatos são populares.'],['da','Nej, det går ikke.','Skoene er meget populære.'],['it','Va bene, facciamo così.','Queste scarpe sono popolari.'],['sv','Ja, det går bra.','Skorna är mycket populära.'],['nl','Nee, dat kan niet.','Deze schoenen zijn populair.']]){
  assert.notEqual((await opened(language,'doctor-booking-phone',decides)).first,decides,language);
  assert.equal((await opened(language,'doctor-booking-phone',neutral)).first,neutral,language);
 }
 const {prompts}=await opened('fr','hotel-guest-noise','La fête continue encore.');
 const opening=prompts.find(p=>p.name==='opening');
 assert.ok(opening);assert.doesNotMatch(opening.text,/Accept /);
});

const {sentences,lastQuestion,newQuestion,lastAnswer,takeGaps}=require('./conversation-v2/practicePartner.mjs');
test('the learner asks: Nora only invites them, and the server never shortens what she says',async()=>{
 for(const scenario of practicalConversations){
  const ctx=begin(scenario.learningLanguage,scenario.familyId.slice(3)),prompt=(await say(ctx,'Ok.',{})).calls.find(c=>c.name==='partner')?.request.messages[0].content;
  assert.equal(/asksYou in assessment marks/.test(prompt),scenario.interaction!=='reversed',scenario.familyId);
 }
 // Every part of an answer is kept, and so is an invitation that names the subject.
 const line='Dag, hoe hoog is de huur en zit elektriciteit erbij in?',question='Wat wilt u weten over de borg?';
 for(const reply of ['De huur is 900 euro per maand; elektriciteit is niet inbegrepen.','De huur is 900 euro per maand. Elektriciteit is niet inbegrepen.','De huur: 900 euro – zonder elektriciteit.'])for(const stream of [false,true]){
  const result=await say(begin('nl','flat-viewing'),line,{'goal-1':{status:'met'},'goal-2':{status:'missing',missing:'întrebarea despre garanție'}},{stream,partner:()=>({reply,question,focusId:'goal-2',usedFactIds:['constraints']})});
  assert.equal(result.reply,reply+' '+question);assert.equal(result.session.status,'active');
 }
 // Never asking leaves the goal open: only the turn limit or the learner ends the conversation.
 const open=await say(begin('de','pharmacy-pickup',{met:['goal-1','goal-3'],lines:['Alex Berg.','Eine Tablette morgens. Es kostet 8 Euro.']}),'Ja. Kann ich mit Karte zahlen?',{},{partner:()=>({reply:'Das weiß ich nicht.',question:'Was möchten Sie zur Einnahme wissen?',focusId:'goal-2',usedFactIds:[]})});
 assert.equal(open.session.status,'active');assert.equal(open.reply,'Das weiß ich nicht. Was möchten Sie zur Einnahme wissen?');
});
test('a yes to terms the learner brought is an agreement from B2, a claimed term they never said is not',async()=>{
 const plan='7400 kroner og to år mere, det kan jeg gå med til. Er det i orden?';
 // Half of the offer had been said before it: one shared amount alone is not enough.
 const run=(ownTerm,own='Jeg foreslår 7400, hvis jeg skriver under på to år mere.')=>{const ctx=begin('da','rent-increase',{met:['goal-1','goal-2'],lines:[own,plan]});
  return say(ctx,'Ja, det er fint, tak.',{'goal-3':{status:'met',context:[{messageId:'assistant:c1',quote:plan}]}},{raw:(name,_,data)=>name==='assessment'?JSON.stringify({...data,criteria:data.criteria.map(c=>({...c,ownTerm:c.id==='goal-3'?ownTerm:''}))}):undefined});};
 for(const term of ['7400','7400, hvis jeg skriver under på to år mere'])assert.equal((await run(term)).status[2],'met',term);
 for(const term of ['','Ja','det kan jeg gå med til','7200 kroner'])assert.equal((await run(term)).status[2],'missing',term);
 // The model left the term out: two terms of the offer in the learner's earlier words count.
 assert.equal((await run('','Hvad med 7400 kroner og to år mere?')).status[2],'met');
 assert.equal((await run('','Huslejen er for høj for mig, så vi må finde noget andet.')).status[2],'missing');
 const format=(await run('')).calls[0].request.response_format.json_schema.schema.properties.criteria.items;
 assert.ok(format.required.includes('ownTerm'));
 const low=(await say(begin('nb','doctor-booking-phone'),'Hei.',{})).calls[0].request.response_format.json_schema.schema.properties.criteria.items;
 assert.ok(!('ownTerm' in low.properties));
});
test('the follow-up adds a question only, and only a new one',async()=>{
 assert.deepEqual(sentences('Kl. 9.30 er ledig. Dr. Berg er her, f.eks. i morgen. ¿Vale? ¡Sí!'),['Kl. 9.30 er ledig.','Dr. Berg er her, f.eks. i morgen.','¿Vale?','¡Sí!']);
 for(const [value,question] of [['Det er notert. Når kan du komme?','Når kan du komme?'],['Vale, ¿qué día le viene bien?','Vale, ¿qué día le viene bien?'],['Muy bien. ¿Le va bien a las 9.30?','¿Le va bien a las 9.30?'],
  ['Passt es um 9.30 Uhr bei Dr. Berg?','Passt es um 9.30 Uhr bei Dr. Berg?'],['D’accord. Quel jour vous convient ?','Quel jour vous convient ?'],['Kom klokka ni.',''],['Når? Hvor?','Hvor?'],[undefined,'']])assert.equal(lastQuestion(value),question,value);
 assert.equal(newQuestion('Når kan du komme i morgen?','Greit. Når kan du komme?'),'Når kan du komme i morgen?');
 assert.equal(newQuestion('Hvordan kan du komme hit?','Jeg vet ikke hvordan du kan komme hit.'),'');
 const open={'goal-1':{status:'met'},'goal-2':{status:'missing',missing:'ora'},'goal-3':{status:'missing'}},flat=()=>({reply:'Mandag er full.',question:'',focusId:'goal-2',usedFactIds:[]});
 for(const [question,end] of [['Mandag er full. Når kan du komme?','Når kan du komme?'],['Er mandag full?',openQuestions.nb]])
  assert.equal((await say(begin('nb','doctor-booking-phone'),'Jeg vil ha time.',open,{partner:flat,stream:true,followUp:()=>({question})})).reply,'Mandag er full. '+end);
});
test('on the last turn an answer without a source in her facts becomes that she does not know',async()=>{
 const taxi=()=>begin('es','taxi-station',{met:['goal-1','goal-2'],lines:[destination.es,'Cuesta unos 15 euros. ¿Le parece bien?'],turnCount:9}),open={'goal-3':{status:'missing'}};
 const end=async closing=>(await say(taxi(),'¿Hay una cafetería?',open,{closing:()=>closing})).reply.replace(' '+openClosings.es,'');
 assert.equal(await end({asks:true,source:'',reply:'Sí, hay una cafetería.'}),'Eso no lo sé.');
 assert.equal(await end({asks:true,source:'There is a café.',reply:'Sí, hay una cafetería.'}),'Eso no lo sé.');
 assert.equal(await end({asks:true,source:'takes about ten minutes',reply:'Unos diez minutos.'}),'Unos diez minutos.');
 assert.equal(await end({asks:false,source:'',reply:'De nada.'}),'De nada.');
 for(const language of Object.keys(learningLanguages))assert.doesNotMatch(lastAnswer({asks:true,source:'x',reply:'Ja.'},language,['y']),/^Ja|\?|^$/);
 assert.equal(lastAnswer({asks:true,source:'a'.repeat(300),reply:'Ja.'},'nb',['a'.repeat(400)]),'Det vet jeg ikke.');
});
test('words already heard survive the end of the time for the turn',async()=>{
 for(const [language,family] of [['nb','doctor-booking-phone'],['es','bakery-loaf']]){
  let now=0;const ctx=begin(language,family);
  const calls={};
  const client={chat:{completions:{create:async(request,options)=>{
   const name=request.response_format.json_schema.name;
   if(name.endsWith('partner')&&!request.stream){now=26000;throw Object.assign(Error('timeout'),{name:'APIConnectionTimeoutError'});}
   if(name.endsWith('partner'))return (async function*(){yield {choices:[{delta:{content:'{"reply":"Ok, hotel. Da er'}}]};yield {choices:[{finish_reason:'stop'}]};})();
   return calls.client.chat.completions.create(request,options);
  }}}};
  const assessment=JSON.stringify({coach:null,languageNotes:[],criteria:ctx.scenario.criteria.map(c=>({id:c.id,status:'missing',evidence:[],context:[]}))});
  calls.client={chat:{completions:{create:async()=>({choices:[{finish_reason:'stop',message:{content:assessment}}]})}}};
  const spoken=[],command={type:'turn',commandId:'c',expectedRevision:0,text:'Hotel 305.',source:'text'};
  const result=await createAiEvaluator({client,settings:{model:'mock'},clock:()=>now})({...ctx,command,stream:{mark(){},start:(_,t)=>spoken.push(t),more(){},preview(){},finishSpeech(){}}});
  assert.deepEqual(spoken,['Ok, hotel.']);
  assert.equal(result.reply,'Ok, hotel. '+openQuestions[language]);
 }
});
test('a turned down trip is not announced for another time at the end',async()=>{
 for(const language of Object.keys(learningLanguages)){
  const ctx=begin(language,'taxi-station',{met:['goal-1','goal-2'],lines:[destination[language],(sum[language]||'15 euro')+'. Ok?'],turnCount:9});
  const ended=await say(ctx,refusals[language],{'goal-3':{status:'contradicted',declined:true}});
  assert.equal(ended.reply,closings[language]);
 }
});
test('a gap in another language than the support language is not shown',()=>{
 const gap=(value,support,learning)=>takeGaps({criteria:[{id:'goal-1',['missingIn'+supportLanguages[support]]:value}]},support,learning)['goal-1'].missing;
 for(const [value,support,learning] of [['accettazione del piano e data della verifica','de','it'],['reden voor de sollicitatie en beschikbaarheid in het weekend','uk','nl'],['the day and the time of the visit','ro','nb'],['the day and the time','ar','nb']])assert.equal(gap(value,support,learning),'',value);
 for(const [value,support,learning] of [['confirmarea comenzii de pâine','ro','nl'],['confirmarea cursei','ro','it'],['Tag und Uhrzeit','de','nl'],['día y hora','es','pt'],['potwierdzenie ilości i ceny','pl','nb'],['день і година','uk','en'],['the day and time','en','nb'],['diena ir laikas','lt','sv']])assert.equal(gap(value,support,learning),value);
});
test('Nora is told which goals are the learner\'s question, which details are hers to give, and how to invite in the course language',async()=>{
 const {assessmentFor,partnerRules}=await import('./conversation-v2/practicePartner.mjs');
 const catalog=[...new Map(Object.values(await import('./conversation-v2/practicalCatalog.mjs')).flat(9).filter(s=>s?.id&&s.criteria).map(s=>[s.id,s])).values()];
 const marks=id=>{const s=catalog.find(x=>x.id===id);return assessmentFor(s,s.criteria.map(c=>({id:c.id,status:'missing'})),{}).map(c=>c.asksYou?'asks':c.youTell?'tell':'');};
 assert.deepEqual(marks('practice-es-language-school-room'),['','asks','tell']);
 // An arrival time is the learner's own choice: Nora has to ask for it.
 assert.deepEqual(marks('practice-nb-pool-opening'),['','asks','']);
 const forms={nb:'Hva vil du vite om',en:'What would you like to know about',de:'Was möchten Sie über',fr:'Que voulez-vous savoir sur',es:'¿Qué desea saber sobre',pt:'O que deseja saber sobre',da:'Hvad vil du gerne vide om',it:'Che cosa desidera sapere su',sv:'Vad vill du veta om',nl:'Wat wilt u weten over'};
 for(const [language,form] of Object.entries(forms))assert.ok(partnerRules(catalog.find(s=>s.id===`practice-${language}-language-school-room`),{}).includes(form),language);
 const reversed=catalog.find(s=>s.interaction==='reversed');
 assert.ok(!partnerRules(reversed,{}).includes('asksYou'));
});
