'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {levelCheckConversations}=require('./conversation-v2/levelChecks.mjs');
const {levelOpenings,levelLocales}=require('./conversation-v2/levelChecksText.mjs');
const {practicalConversations}=require('./conversation-v2/practicalCatalog.mjs');
const {supportLanguages}=require('./conversation-v2/languages.mjs');
const {inAnotherLanguage}=require('./conversation-v2/courseLanguage.mjs');
const {groundedQuote}=require('./conversation-v2/evidence.mjs');
const {languageNotice,languageStatus,mergeRatings}=require('./conversation-v2/levelLanguage.mjs');
const {goalExchange}=require('./conversation-v2/pedagogy.mjs');
const {applyCommand,createSession,sessionView,validateAssessment}=require('./conversation-v2/engine.mjs');
const {createAiEvaluator}=require('./conversation-v2/aiEvaluator.mjs');

const scenarioOf=(language,level)=>levelCheckConversations.find(s=>s.learningLanguage===language&&s.level===level);
const b1=scenarioOf('nb','B1');
const start=(scenario=b1,supportLanguage='ro')=>createSession({scenario,sessionId:'s',ownerId:'o',supportLanguage,mode:'scenario',variantId:'reference',now:1000});
const run=(scenario,session,command,evaluation)=>applyCommand({scenario,session,ownerId:'o',now:1100,evaluation,
 command:{commandId:'c'+session.revision,expectedRevision:session.revision,...command}});
// How an installed app version decides the result.
const oldAppPasses=view=>view.criteria.filter(c=>c.status==='met').length>=5&&view.interactionReady===true;

// A model that claims every goal, each on the newest learner message, and rates it as told.
async function play(lines,{scenario=b1,supportLanguage='ro',rating='at_level',goals=scenario.criteria.length,finish=true,requests=[],report}={}){
 let session=start(scenario,supportLanguage);
 for(const [index,text] of lines.entries()){
  if(session.status!=='active')break;
  const client={chat:{completions:{create:async request=>{
   requests.push(request);
   const name=request.response_format.json_schema.name;
   if(name!=='conversation_v2_assessment')return {choices:[{finish_reason:'stop',message:{content:JSON.stringify({reply:'Vi har et nytt forslag om lørdag. Hva synes du?',focusId:'',usedFactIds:[]})}}]};
   const {transcript,unratedMessages}=JSON.parse(request.messages[1].content),mine=transcript.at(-1),before=transcript.at(-2);
   const learner={messageId:mine.id,quote:mine.text},partner={messageId:before.id,quote:before.text};
   const latest=typeof rating==='function'?rating(index):rating;
   return {choices:[{finish_reason:'stop',message:{content:JSON.stringify({coach:null,languageNotes:[],
    language:unratedMessages.map(messageId=>({messageId,mistakes:[],rating:latest})),exchange:{partner,learner},
    criteria:scenario.criteria.map((c,i)=>i<goals?{id:c.id,status:'met',evidence:[learner],context:[partner]}:{id:c.id,status:'missing',evidence:[],context:[]})})}}]};
  }}}};
  const command={type:'turn',source:'text',text,commandId:'3f2504e0-4f89-41d3-9a0c-0305e82c33'+String(index).padStart(2,'0'),expectedRevision:session.revision};
  const evaluation=await createAiEvaluator({client,settings:{model:'mock'}})({scenario,session,command});
  session=run(scenario,session,command,evaluation);
 }
 if(session.status==='active'&&finish)session=run(scenario,session,{type:'finish'});
 return session;
}
const norwegian=['Toget var forsinket, så vi tok bussen til Bergen i stedet.','Jeg synes torsdag er best fordi rommet er mindre.','Vi kan ringe til resepsjonen dagen før og spørre om rommet.',
 'Jeg er flink til å organisere, og jeg vil lære å lede en gruppe.','Når er det møtet du snakker om?','Jeg lager plakaten, og du snakker med resepsjonen.'];
const foreign={
 ro:['Călătoria a mers bine, dar trenul a avut întârziere și am luat autobuzul.','Prefer joia, fiindcă sala este mai mică și avem cafea.','As verifica rezervarea cu o zi inainte si as cere o confirmare.','Sunt bun la organizare și vreau să învăț să conduc un grup.'],
 en:['The trip was fine, but the train was late so we took the bus.','I prefer Thursday because the room is smaller.','I would call the reception the day before.','I am good at organising and I want to learn more.'],
 de:['Die Reise war gut, aber der Zug war zu spät und wir haben den Bus genommen.','Ich finde Donnerstag besser, weil der Raum kleiner ist.','Ich würde am Tag vorher anrufen.','Ich kann gut organisieren und möchte mehr lernen.'],
 es:['El viaje fue bien, pero el tren llegó tarde y tomamos el autobús.','Prefiero el jueves porque la sala es más pequeña.','Yo llamaría a la recepción un día antes.','Soy bueno organizando y quiero aprender más.'],
 pl:['Podróż była dobra, ale pociąg się spóźnił i pojechaliśmy autobusem.','Wolę czwartek, ponieważ sala jest mniejsza.','Ja bym zadzwonił do recepcji dzień wcześniej, żeby to sprawdzić.','Jestem dobry w organizowaniu i chcę się tego nauczyć.'],
 lt:['Kelionė buvo gera, bet traukinys vėlavo ir mes važiavome autobusu.','Man labiau tinka ketvirtadienis, nes ten yra mažiau žmonių.','Aš galiu paskambinti dieną prieš tai ir viską patikrinti.','Aš gerai organizuoju ir noriu daugiau išmokti.'],
 uk:['Поїздка була гарна, але потяг запізнився, і ми поїхали автобусом.','Мені більше подобається четвер, бо кімната менша.','Я б зателефонував за день до цього.','Я добре організовую і хочу навчитися більше.'],
 ar:['كانت الرحلة جيدة لكن القطار تأخر فركبنا الحافلة.','أفضل يوم الخميس لأن الغرفة أصغر.','سأتصل بالاستقبال قبل يوم واحد.','أنا جيد في التنظيم وأريد أن أتعلم المزيد.'],
};

test('course texts of every language are never mistaken for another one; every support language is recognised',()=>{
 for(const [language,levels] of Object.entries(levelOpenings)){
  for(const text of Object.values(levels))assert.equal(inAnotherLanguage(text,language),false,text);
  for(const [support,lines] of Object.entries(foreign))if(support!==language)assert.equal(inAnotherLanguage(lines.join(' '),language),true,support+' in '+language);
  for(const [support,{levels:text}] of Object.entries(levelLocales))if(support!==language)
   assert.equal(inAnotherLanguage(Object.values(text).map(row=>row[3]).join(' '),language),true,support+' in '+language);
 }
 for(const text of ['Jeg reise Oslo, men tog stoppe, så jeg ta buss.','Torsdag passe meg, gratis kaffe bra.','Oslo, Bergen, Trondheim, Bodø.','Ja.','Hvor er hotell Continental?'])
  assert.equal(inAnotherLanguage(text,'nb'),false,text);
});

for(const support of Object.keys(supportLanguages))test('a whole test in '+support+' earns no goal and no pass even if the model approves it',async()=>{
 const scenario=b1;
 for(const lines of [foreign[support],Array(scenario.maxTurns).fill(foreign[support]).flat().slice(0,scenario.maxTurns)]){
  const session=await play(lines,{scenario,supportLanguage:support});
  assert.equal(session.status,'completed');
  assert.equal(session.outcome.reason,lines.length>4?'turn_limit':'user_finished');
  assert.equal(session.outcome.task,'partial');
  const view=sessionView(session);
  assert.ok(view.criteria.every(c=>c.status!=='met'));
  assert.deepEqual(view.levelResult,{passed:false,language:'other_language',reason:'other_language'});
  assert.equal(oldAppPasses(view),false);
 }
});

test('a learner who switches to the course language recovers, and Nora asks for it',async()=>{
 const requests=[];
 const session=await play([...foreign.ro.slice(0,2),...norwegian],{requests,goals:6,rating:i=>i<2?'other_language':'at_level'});
 assert.equal(session.outcome.task,'achieved');
 const actors=requests.filter(r=>r.response_format.json_schema.name==='conversation_v2_partner').map(r=>r.messages[0].content);
 assert.match(actors[0],/not in learningLanguage/);
 assert.doesNotMatch(actors[2],/not in learningLanguage/);
});

test('language below the level blocks the pass on every way to end, and all goals met does not loop',async()=>{
 const broken=Array(12).fill('Jeg reise Oslo, men tog stoppe, så jeg ta buss.').map((text,i)=>text+' '+i);
 const requests=[];
 const all=await play(broken,{rating:'below_level',requests});
 assert.equal(all.outcome.reason,'language_level');
 assert.equal(all.outcome.task,'partial');
 // Three turns make a test long enough; then three chances and no more.
 assert.equal(all.turnCount,6);
 assert.ok(requests.some(r=>/Every topic is covered/.test(r.messages[0].content)));
 for(const session of [all,await play(broken.slice(0,4),{rating:'below_level',goals:5}),await play(Array(3).fill(broken).flat().slice(0,b1.maxTurns),{rating:'below_level',goals:5})]){
  const view=sessionView(session);
  assert.ok(view.criteria.filter(c=>c.status==='met').length>=5);
  assert.deepEqual(view.levelResult,{passed:false,language:'below_level',reason:'below_level'});
  assert.equal(oldAppPasses(view),false);
 }
 // The same learner shows full sentences when invited to: the chances are real.
 const better=await play([...broken.slice(0,3),...norwegian],{rating:i=>i<3?'below_level':'at_level'});
 assert.equal(better.outcome.task,'achieved');
 assert.equal(better.outcome.reason,'criteria_met');
});

test('typical mistakes, short later answers and a missing rating do not block a deserving learner',async()=>{
 const passed=async(lines,options)=>{const view=sessionView(await play(lines,options));assert.ok(view.levelResult.passed);assert.ok(oldAppPasses(view));};
 await passed(norwegian,{goals:5});
 await passed(norwegian,{goals:5,rating:i=>i%2?'at_level':'below_level'});
 await passed([norwegian[0],'Det passer bra for meg.','Ringe til resepsjonen før.','Jeg tar plakaten.'],{goals:5,rating:i=>i?'too_short':'at_level'});
 await passed(['Jeg Maria fra Romania.','Kaffe og smørbrød.','Lørdag klokka elleve.'],{scenario:scenarioOf('nb','A1'),goals:5,rating:'too_short'});
 // Three words or fewer say nothing about a level, whatever the model says.
 assert.equal(languageStatus(b1,[{id:'a',role:'user',text:norwegian[0]},{id:'b',role:'user',text:'Torsdag passe.'},{id:'c',role:'user',text:'Jeg plakat.'}],
  [{messageId:'a',rating:'at_level'},{messageId:'b',rating:'below_level'},{messageId:'c',rating:'below_level'}]),'at_level');
 // Only stubs from B1 up: nothing shows the level.
 const stubs=sessionView(await play(['Det passer bra.','Torsdag er fint.','Jeg tar plakaten.'],{goals:5,rating:'too_short'}));
 assert.equal(stubs.levelResult.reason,'insufficient');
});

test('several certain mistakes in a few words outweigh a lenient rating from B1 up, never at A1 or A2',()=>{
 const rate=(text,mistakes,level)=>mergeRatings([{id:'u',role:'user',text}],[],[{messageId:'u',rating:'at_level',mistakes}],level)[0].rating;
 const wrong=(...words)=>words.map(word=>({wrong:word,right:word+'r'}));
 const telegraphic='Torsdag passe meg, gratis kaffe bra, og jeg like mindre rom.';
 assert.equal(rate(telegraphic,wrong('passe','like'),'B1'),'below_level');
 assert.equal(rate(telegraphic,wrong('passe','like'),'A2'),'at_level');
 assert.equal(rate(telegraphic,wrong('passe'),'B1'),'at_level');
 // The same mistake twice, one that is not in the message and one that corrects nothing.
 assert.equal(rate(telegraphic,[...wrong('passe','passe','reise'),{wrong:'rom',right:'rom'}],'B1'),'at_level');
 assert.equal(rate('Jeg synes torsdag er best fordi rommet er mindre, men hvis de andre ikke kan komme da, kan vi bytte dag hver andre uke.',wrong('synes','andre'),'B1'),'at_level');
});

test('sessions from before the ratings: finished ones keep their result, running ones are rated on the next turn',async()=>{
 const legacy=(await play(norwegian,{goals:5}));
 delete legacy.languageRatings;legacy.outcome={...legacy.outcome,language:'not_assessed'};
 const view=sessionView(legacy);
 assert.equal(view.levelResult.passed,true);assert.equal(view.interactionReady,true);
 let active=await play(norwegian.slice(0,3),{goals:5,finish:false});
 delete active.languageRatings;
 // Goals credited earlier on Romanian words are withdrawn.
 const romanian=structuredClone(active);
 romanian.messages.filter(m=>m.role==='user').forEach((m,i)=>{m.text=foreign.ro[i];});
 romanian.assessment.forEach(row=>{if(row.status==='met')row.evidence=[{messageId:romanian.messages.findLast(m=>m.role==='user').id,quote:foreign.ro[2]}];});
 assert.equal(run(b1,structuredClone(active),{type:'finish'}).outcome.task,'achieved');
 let asked;
 const client={chat:{completions:{create:async request=>{
  const name=request.response_format.json_schema.name;
  if(name==='conversation_v2_assessment'){asked=JSON.parse(request.messages[1].content).unratedMessages;
   return {choices:[{finish_reason:'stop',message:{content:JSON.stringify({coach:null,languageNotes:[],exchange:null,language:asked.map(messageId=>({messageId,mistakes:[],rating:'other_language'})),
    criteria:b1.criteria.map(c=>({id:c.id,status:'missing',evidence:[],context:[]}))})}}]};}
  return {choices:[{finish_reason:'stop',message:{content:JSON.stringify({reply:'Hva sa du?',focusId:'',usedFactIds:[]})}}]};}}}};
 const command={type:'turn',source:'text',text:foreign.ro[3],commandId:'next',expectedRevision:romanian.revision};
 const next=run(b1,romanian,command,await createAiEvaluator({client,settings:{model:'mock'}})({scenario:b1,session:romanian,command}));
 assert.equal(asked.length,4);
 assert.equal(next.languageRatings.length,4);
 assert.ok(next.assessment.every(c=>c.status==='missing'));
});

const report=(ratings,summary='Ai povestit clar călătoria.')=>({summary,goals:b1.criteria.map(c=>({id:c.id,comment:'Comentariu.'})),
 skills:['vocabulary','grammar','coherence','register','interaction'].map(id=>({id,rating:ratings[id]||ratings.all,comment:'Observație.'})),recommendations:['Exersează verbele.']});
async function reported(session,answers){
 const requests=[];
 const client={chat:{completions:{create:async request=>{requests.push(request);return {choices:[{finish_reason:'stop',message:{content:JSON.stringify(answers[requests.length-1])}}]};}}}};
 const command={type:'report',commandId:'r',expectedRevision:session.revision};
 const evaluation=await createAiEvaluator({client,settings:{model:'mock'}})({scenario:b1,session,command,task:'report'});
 return {requests,report:sessionView(run(b1,session,command,evaluation)).feedback.report};
}
test('the report agrees with the result and says why the test was not passed and what to do',async()=>{
 const strong=report({all:'strong'}),weak=report({all:'needs_work'});
 const romanian=await reported(await play(foreign.ro),[strong,strong]);
 assert.deepEqual([...new Set(romanian.report.skills.map(s=>s.rating))],['insufficient']);
 assert.ok(romanian.report.summary.startsWith(languageNotice('other_language','ro')));
 assert.equal(romanian.requests.length,2);
 assert.match(romanian.requests[0].messages[1].content,/"passed":false,"language":"other_language"/);
 const broken=await reported(await play(norwegian.slice(0,4),{goals:5,rating:'below_level'}),[strong,strong]);
 const rated=Object.fromEntries(broken.report.skills.map(s=>[s.id,s.rating]));
 assert.equal(rated.grammar,'needs_work');assert.notEqual(rated.vocabulary,'strong');assert.notEqual(rated.coherence,'strong');
 assert.equal(broken.report.notice,languageNotice('below_level','ro'));
 // The saved report is validated twice: the notice stays single and a full-length summary is not lost.
 const full='Ai povestit. '.repeat(69).trim();
 const long=await reported(await play(norwegian.slice(0,4),{goals:5,rating:'below_level'}),[report({all:'needs_work'},full)]);
 assert.equal(long.report.summary,languageNotice('below_level','ro')+' '+full);
 // A corrected second report is used as written, comment and rating together.
 const good=await reported(await play(norwegian,{goals:5}),[weak,report({all:'developing'},'A doua variantă.')]);
 assert.equal(good.report.summary,'A doua variantă.');
 assert.equal((await reported(await play(norwegian,{goals:5}),[strong])).requests.length,1);
 for(const status of ['other_language','below_level','insufficient'])for(const support of Object.keys(supportLanguages))assert.ok(languageNotice(status,support),status+' '+support);
});

const talk=[{id:'opening',role:'assistant',text:'Hei! Hvordan gikk reisen?'},{id:'u1',role:'user',text:'Toget  var «forsinket» – vi tok bussen.'},
 {id:'a1',role:'assistant',text:'Vi kan møtes tirsdag i biblioteket eller torsdag i rom 2.'},{id:'u2',role:'user',text:'Jeg velger torsdag, for rommet er mindre.'},
 {id:'a2',role:'assistant',text:'Fint, da sier vi torsdag.'},{id:'u3',role:'user',text:'Ja.'}];
test('one bad quotation, context or row costs only itself and never invents credit',()=>{
 assert.deepEqual(groundedQuote(talk,{messageId:'u1',quote:'toget var "forsinket" - vi tok bussen'},'user'),{messageId:'u1',quote:'Toget  var «forsinket» – vi tok bussen'});
 assert.deepEqual(groundedQuote(talk,{messageId:'a1',quote:'Jeg velger torsdag'},'user'),{messageId:'u2',quote:'Jeg velger torsdag'});
 for(const bad of [{messageId:'u1',quote:'Jeg tok flyet hjem'},{messageId:'a1',quote:'Vi kan møtes tirsdag'},{messageId:'nope',quote:'Ja'},{messageId:'u2',quote:' '},{messageId:'u2'},null])
  assert.equal(groundedQuote(talk,bad,'user'),null);
 const long='Vi foreslår lengre åpningstider fordi mange jobber. '.repeat(20).trim();
 assert.ok(groundedQuote([{id:'u',role:'user',text:long}],{messageId:'u',quote:long},'user').quote.length<=600);
 const scenario={criteria:[{id:'trip'},{id:'choose',requiresPartnerContext:true},{id:'plan',requiresPartnerContext:true},{id:'skill'},{id:'ask'}]};
 const rows=validateAssessment(scenario,talk,[
  // A later line of Nora's and an invented quotation next to real ones.
  {id:'trip',status:'met',evidence:[{messageId:'u1',quote:'vi tok bussen'},{messageId:'u1',quote:'vi tok drosje'}],context:[{messageId:'a2',quote:'torsdag'}]},
  {id:'choose',status:'met',evidence:[{messageId:'u2',quote:'Jeg velger torsdag'}],context:[{messageId:'a1',quote:'torsdag i rom 2'},{messageId:'a2',quote:'Fint'}]},
  // Agreement without an earlier offer, and a claim on Nora's words.
  {id:'plan',status:'met',evidence:[{messageId:'u2',quote:'rommet er mindre'}],context:[{messageId:'a2',quote:'da sier vi torsdag'}]},
  {id:'skill',status:'met',evidence:[{messageId:'a1',quote:'Vi kan møtes tirsdag'}],context:[]}]);
 assert.deepEqual(rows.map(r=>r.status),['met','met','missing','missing','missing']);
 assert.deepEqual(rows[0].evidence,[{messageId:'u1',quote:'vi tok bussen'}]);
 assert.deepEqual(rows[1].context,[{messageId:'a1',quote:'torsdag i rom 2'}]);
});

test('unusable quotations are asked for once more, and the turn survives a failed second answer',async()=>{
 const scenario=practicalConversations.find(s=>s.id==='practice-nb-study-partner');
 for(const second of ['bad','provider','good']){
  const session=createSession({scenario,sessionId:'p',ownerId:'o',supportLanguage:'ro',mode:'scenario',variantId:'reference',now:1000});
  const command={type:'turn',source:'text',text:'Jeg heter Liv og jeg bor i Oslo.',commandId:'one',expectedRevision:0};
  let asked=0;
  const client={chat:{completions:{create:async request=>{
   if(request.response_format.json_schema.name!=='conversation_v2_assessment')return {choices:[{finish_reason:'stop',message:{content:JSON.stringify({reply:'Hyggelig! Hva lærer du?',focusId:'',usedFactIds:[]})}}]};
   asked++;
   if(asked===2&&second==='provider')throw new Error('down');
   const quote=asked===2&&second==='good'?'Jeg heter Liv':'Mitt navn er Liv';
   return {choices:[{finish_reason:'stop',message:{content:JSON.stringify({coach:null,languageNotes:[],criteria:scenario.criteria.map((c,i)=>i?{id:c.id,status:'missing',evidence:[],context:[]}:{id:c.id,status:'met',evidence:[{messageId:'user:one',quote}],context:[]})})}}]};}}}};
  const result=run(scenario,session,command,await createAiEvaluator({client,settings:{model:'mock'}})({scenario,session,command}));
  assert.equal(asked,2);
  assert.equal(result.assessment[0].status,second==='good'?'met':'missing',second);
  assert.equal(result.turnCount,1);
 }
});

test('a met reaction goal proves the exchange when the model misses it; assents and monologues do not',()=>{
 const row=(id,messageId,quote)=>({id,status:'met',evidence:[{messageId,quote}],context:[]});
 assert.equal(goalExchange(talk,[row('goal-2','u2','Jeg velger torsdag')],['goal-2']).partner.messageId,'a1');
 assert.equal(goalExchange(talk,[row('goal-1','u2','Jeg velger torsdag')],['goal-2']),null);
 assert.equal(goalExchange(talk,[row('goal-2','u3','Ja.')],['goal-2']),null);
 assert.equal(goalExchange(talk,[row('goal-2','u1','vi tok bussen')],['goal-2']),null);
 assert.equal(goalExchange(talk,[1,2,3,4].map(n=>row('goal-'+n,'u2','Jeg velger torsdag')),['goal-2']),null);
 for(const s of levelCheckConversations)assert.ok(s.reactionGoals.length&&s.reactionGoals.every(id=>s.criteria.some(c=>c.id===id)),s.id);
});

const rated=(level,course,rows)=>languageStatus(scenarioOf(course,level),rows.map(([text],i)=>({id:'u'+i,role:'user',text})),rows.map(([,rating='at_level'],i)=>({messageId:'u'+i,rating})));
const terse=['Olga, aus Rumänien.','Ja, Mann und zwei Kinder.','Arbeit Montag bis Freitag. Samstag frei.','Einen Kaffee, bitte.','Links bei der Schule?','Samstag um elf, gut.'].map(text=>[text]);
const help='Sorry, I did not understand what you said, can you say it again more slowly please? I am a beginner and I do not know all the words.';
test('one long question for help does not outweigh short good answers, but a mostly foreign test still fails',()=>{
 for(let at=1;at<6;at++)for(const rating of ['other_language','at_level'])
  assert.equal(rated('A1','de',[...terse.slice(0,at),[help,rating],...terse.slice(at)]),'at_level');
 // The same between replies too brief to be rated.
 assert.equal(rated('A1','de',[...terse.slice(0,3).map(([text])=>[text,'too_short']),[help,'other_language']]),'at_level');
 const brief=[['Olga, from Romania.'],['Yes, two children.'],['Work every day.'],['The coffee, please.'],['Is it left?']];
 // Short foreign replies: recognised together when the model misses them, counted when it does not.
 assert.ok(brief.every(([text])=>!inAnotherLanguage(text,'de')));
 assert.equal(rated('A1','de',[...brief,terse[5]]),'other_language');
 assert.equal(rated('A1','de',[...brief.slice(0,4).map(([text])=>[text,'other_language']),...terse.slice(4)]),'other_language');
 // Half of the replies, one of the others too brief to be rated. A single question between two replies is not half a test.
 assert.equal(rated('A1','de',[['Ich bin Dana.','too_short'],[foreign.ro[0],'other_language'],[foreign.ro[1],'other_language'],terse[3],[foreign.ro[2],'other_language'],terse[5]]),'other_language');
 assert.equal(rated('A1','de',[terse[0],[help]]),'at_level');
 assert.equal(rated('A1','de',[[help],[foreign.en[0]],[foreign.en[1]],[foreign.en[2]],...terse.slice(4)]),'other_language');
});

test('from B1 up 40% of the replies in another language block the pass; one question for help never does',()=>{
 const own=norwegian.map(text=>[text]),romanian=foreign.ro.map(text=>[text,'other_language']);
 const status=(level,...rows)=>rated(level,'nb',rows);
 for(const level of ['B1','B2','C1','C2']){
  assert.equal(status(level,own[0],romanian[1],own[2],romanian[3],own[5]),'other_language');
  assert.equal(status(level,own[0],romanian[1],own[2]),'at_level');
  assert.equal(status(level,romanian[0],own[0]),'at_level');
  // More replies in the course language make it good, wherever the foreign ones are.
  assert.equal(status(level,romanian[0],romanian[1],...own.slice(0,4)),'at_level');
 }
 assert.equal(status('A1',own[0],romanian[1],own[2],romanian[3],own[5]),'at_level');
 assert.equal(status('A2',own[0],romanian[1],own[2],romanian[3],own[5]),'at_level');
});

test('a neighbouring language is named as another language, on the word of the model and the word list together',()=>{
 const swedish=['Resan gick bra, men vi var tvungna att ändra planen eftersom tåget var inställt.','Jag tycker att torsdag är bäst, för rummet är mindre.','Jag skulle ringa receptionen och fråga om rummet är ledigt.'];
 assert.equal(rated('B1','nb',swedish.map(text=>[text,'other_language'])),'other_language');
 assert.equal(rated('B1','nb',swedish.map(text=>[text,'at_level'])),'at_level');
 // The model alone may be wrong about a valid Norwegian or Danish text.
 assert.equal(rated('B1','nb',norwegian.slice(0,3).map(text=>[text,'other_language'])),'below_level');
 const danish=['Rejsen gik fint, men toget blev aflyst, så vi måtte tage bussen.','Jeg synes tirsdag er bedst, fordi der er mere plads.','Hvornår er mødet, og hvad skal jeg have med?'];
 assert.equal(rated('B1','da',danish.map(text=>[text,'other_language'])),'below_level');
});

test('article, gender, preposition and order slips never turn a complete B1 or B2 sentence into below level',()=>{
 const rate=(course,text,mistakes,level='B1')=>mergeRatings([{id:'u',role:'user',text}],[],[{messageId:'u',rating:'at_level',mistakes:mistakes.map(([wrong,right])=>({wrong,right}))}],level,course)[0].rating;
 for(const [course,text,mistakes] of [
  ['de','Ich mache die Plakat bis Freitag und du bestätigst die Raum.',[['die Plakat','das Plakat'],['die Raum','den Raum']]],
  ['de','Wir können eine Tag vorher zu der Rezeption anrufen.',[['eine Tag','einen Tag'],['zu der Rezeption','bei der Rezeption']]],
  ['de','Dann wir haben die Bus genommen.',[['wir haben','haben wir'],['die Bus','den Bus']]],
  ['nb','Vi kan ringe til resepsjon og spørre om rom.',[['ringe til resepsjon','ringe resepsjonen'],['om rom','om rommet']]],
  ['fr','Je veux apprendre parler et réserver le salle.',[['apprendre parler','apprendre à parler'],['le salle','la salle']]],
 ])for(const level of ['B1','B2'])assert.equal(rate(course,text,mistakes,level),'at_level',text);
 // Verbs left uninflected or out still count, also next to a small slip.
 assert.equal(rate('nb','Vi reservere rom tidlig, og jeg sende bekreftelse dagen før.',[['reservere','reserverer'],['sende','sender']]),'below_level');
 assert.equal(rate('nb','Jeg flink organisere, og jeg ønske lære lede samtale.',[['Jeg flink','Jeg er flink'],['jeg ønske','jeg ønsker']]),'below_level');
 assert.equal(rate('de','Ich machen die Plakat, du fragen Raum.',[['Ich machen die Plakat','Ich mache das Plakat'],['du fragen','du fragst']]),'below_level');
 // Missing articles are what makes a C1 text elementary.
 assert.equal(rate('en','We have problem with system and supplier.',[['have problem','have a problem'],['with system','with the system']],'C1'),'below_level');
});

// One turn on a session with every goal but one met; answers: what the model returns, in order.
async function answered(scenario,session,text,answers){
 let calls=0;
 const client={chat:{completions:{create:async request=>{
  const name=request.response_format.json_schema.name,out=value=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
  if(name!=='conversation_v2_assessment')return out({reply:'Den er grei. Hva gjør vi da?',focusId:'',usedFactIds:[]});
  const {transcript}=JSON.parse(request.messages[1].content),rows=answers[Math.min(calls++,answers.length-1)](transcript);
  return out({coach:null,languageNotes:[],...(scenario.levelCheck?{exchange:null,language:[]}:{}),
   criteria:scenario.criteria.map(c=>({id:c.id,status:'missing',evidence:[],context:[],...rows[c.id]}))});}}}};
 const command={type:'turn',source:'text',text,commandId:'3f2504e0-4f89-41d3-9a0c-0305e82c3399',expectedRevision:session.revision};
 const evaluation=await createAiEvaluator({client,settings:{model:'mock'}})({scenario,session,command});
 return {calls,criteria:evaluation.criteria};
}
test('a cancellation quoted inexactly is asked for again and then withdraws the credit, in level tests and situations',async()=>{
 const practical=practicalConversations.find(s=>s.learningLanguage==='nb');
 const cancel='Nei, vent, jeg vil avlyse alt sammen likevel.';
 for(const scenario of [b1,practical]){
  const session=start(scenario),id=scenario.criteria[0].id;
  session.messages.push({id:'user:1',role:'user',text:norwegian[1]},{id:'assistant:1',role:'assistant',text:'Fint, da sier vi torsdag.'});
  session.turnCount=1;
  session.assessment[0]={id,status:'met',evidence:[{messageId:'user:1',quote:norwegian[1]}],context:[{messageId:'opening',quote:session.messages[0].text}]};
  const says=(quote,at=-1)=>transcript=>({[id]:{status:'contradicted',evidence:[{messageId:transcript.filter(m=>m.role==='user').at(at).id,quote}]}});
  const status=async(...answers)=>{const {calls,criteria}=await answered(scenario,session,cancel,answers);return [calls,criteria.find(c=>c.id===id).status];};
  const inexact=says('Jeg ønsker å avbestille det hele');
  assert.deepEqual(await status(says('jeg vil avlyse alt sammen')),[1,'contradicted'],scenario.id);
  assert.deepEqual(await status(inexact,says('jeg vil avlyse alt sammen')),[2,'contradicted'],scenario.id);
  assert.deepEqual(await status(inexact,inexact),[2,'contradicted'],scenario.id);
  // Not repeated, or about words from before the credit: the credit stays.
  assert.deepEqual(await status(inexact,()=>({})),[2,'met'],scenario.id);
  const early=says('Jeg ønsker å avbestille det hele',0);
  assert.deepEqual(await status(early,early),[2,'met'],scenario.id);
 }
});

test('a word left over from an invented quotation does not carry a goal',async()=>{
 const session=start(b1),id=b1.criteria[3].id;
 const claim=(...quotes)=>transcript=>({[id]:{status:'met',evidence:quotes.map(quote=>({messageId:transcript.at(-1).id,quote}))}});
 const text='Nei. Jeg er flink til å organisere.';
 const after=async(...answers)=>{const {calls,criteria}=await answered(b1,session,text,answers);return [calls,criteria.find(c=>c.id===id).status];};
 assert.deepEqual(await after(claim('Nei','Jeg vil lære å lede en stor gruppe')),[2,'missing']);
 assert.deepEqual(await after(claim('Nei','Jeg vil lære å lede en stor gruppe'),claim('Jeg er flink til å organisere')),[2,'met']);
 assert.deepEqual(await after(claim('Jeg er flink til å organisere','Jeg vil lære å lede en stor gruppe')),[1,'met']);
});
