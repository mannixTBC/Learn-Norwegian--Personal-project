'use strict';
// Corrections, goals and feedback language, for every course and support language.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {learningLanguages,supportLanguages,supportedPair}=require('./conversation-v2/languages.mjs');
const {levelCheckConversations}=require('./conversation-v2/levelChecks.mjs');
const {practicalConversations}=require('./conversation-v2/practicalCatalog.mjs');
const {freeConversations}=require('./conversation-v2/freeCatalog.mjs');
const {createAiEvaluator,assessmentFormat,reportFormat}=require('./conversation-v2/aiEvaluator.mjs');
const {createSession}=require('./conversation-v2/engine.mjs');
const {explanationField}=require('./conversation-v2/languageNotes.mjs');
const {inSupport,plainFields,strayWords,withoutQuotes}=require('./conversation-v2/supportText.mjs');

const courses=Object.keys(learningLanguages),supports=Object.keys(supportLanguages);
const pairs=courses.flatMap(learning=>supports.filter(support=>supportedPair(learning,support)).map(support=>[learning,support]));
const levelTest=language=>levelCheckConversations.find(s=>s.learningLanguage===language&&s.level==='A1');
const pharmacy=language=>practicalConversations.find(s=>s.learningLanguage===language&&s.familyId==='v2-pharmacy-pickup');
const open=(scenario,support)=>createSession({scenario,sessionId:'s',ownerId:'o',supportLanguage:support,mode:'scenario',variantId:scenario.variants[0].id,now:Date.now()});
const out=value=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
function evaluator(handlers){
 const calls=[];
 return {calls,run:createAiEvaluator({clock:()=>0,settings:{model:'m'},client:{chat:{completions:{create:async request=>{
  const name=request.response_format.json_schema.name;calls.push({name,request});
  return out(handlers[name]?handlers[name](request):{reply:'Ok.',focusId:'',usedFactIds:[],...('question' in request.response_format.json_schema.schema.properties?{question:''}:{})});
 }}}}})};
}
const say=text=>({type:'turn',commandId:'c',expectedRevision:0,text,source:'text'});
const none=scenario=>scenario.criteria.map(c=>({id:c.id,status:'missing',evidence:[],context:[],declined:false}));

test('situations and level tests ask for corrections with the same fields and rules as free conversation',async()=>{
 for(const [learning,support] of pairs)for(const scenario of [levelTest(learning),pharmacy(learning)]){
  const item=assessmentFormat(scenario,support).json_schema.schema.properties.languageNotes.items;
  assert.ok(item.required.includes('quoteIs')&&item.required.includes(explanationField(support)),learning+'/'+support);
  const {calls,run}=evaluator({conversation_v2_assessment:()=>({coach:null,criteria:none(scenario),languageNotes:[]})});
  await run({scenario,session:open(scenario,support),command:say('Abc def ghi.')});
  const system=calls.find(c=>c.name==='conversation_v2_assessment').request.messages[0].content;
  assert.match(system,/quoteIs: judge the quote again/);assert.match(system,/every usual way to accept a price/);
  assert.match(system,/never makes a criterion missing when the meaning is clear/);
 }
});
test('a correction that the model itself does not call wrong is not shown in a situation',async()=>{
 const scenario=pharmacy('nb'),text='Ja, 90 kroner er greit. Jeg hente medisin.';
 const note=(quote,suggestion,quoteIs)=>({messageId:'user:c',quote,suggestion,quoteIs,kind:'verb_form',explanationInRomanian:'Verbul la prezent primește aici terminația „-r”.'});
 const {run}=evaluator({conversation_v2_assessment:()=>({coach:null,criteria:none(scenario),languageNotes:[note('er greit','går fint','style_only'),note('hente','henter','wrong')]})});
 const result=await run({scenario,session:open(scenario,'ro'),command:say(text)});
 assert.deepEqual(result.languageNotes.map(n=>[n.quote,n.suggestion]),[['hente','henter']]);
 assert.equal(result.languageNotes[0].quoteIs,undefined);
});

test('an open goal is not handed to the model as missing, and earlier answers in another language are left out',async()=>{
 const scenario=levelTest('nb'),session=open(scenario,'ro');
 session.messages.push({id:'user:a',role:'user',text:'Hei. Jeg heter Alex og jeg bor i Oslo.',source:'text'},{id:'assistant:a',role:'assistant',text:'Hva gjør du om dagen?'},
  {id:'user:b',role:'user',text:'Lucrez de la opt la patru si sambata joc fotbal',source:'text'},{id:'assistant:b',role:'assistant',text:'Si det på norsk, takk.'});
 session.assessment[0]={id:'goal-1',status:'met',evidence:[{messageId:'user:a',quote:'Jeg heter Alex'}],context:[]};
 session.languageRatings=[{messageId:'user:a',rating:'at_level'},{messageId:'user:b',rating:'other_language'}];
 const spoken='Jeg jobbe fra klokka atte til fire';
 const {calls,run}=evaluator({conversation_v2_assessment:()=>({coach:null,language:[{messageId:'user:c',mistakes:[],rating:'at_level'}],exchange:null,latestSays:'They work from eight to four.',latestShows:['goal-3'],
  criteria:none(scenario).map(({declined,...row})=>row.id==='goal-3'?{...row,status:'met',evidence:[{messageId:'user:c',quote:spoken}]}:row),languageNotes:[]})});
 const result=await run({scenario,session,command:say(spoken)});
 const {messages}=calls.find(c=>c.name==='conversation_v2_assessment').request;
 assert.match(messages[0].content,/"previous":\[\{"id":"goal-1","status":"met"\}\]/);
 const sent=JSON.parse(messages[1].content);
 assert.deepEqual(sent.transcript.map(m=>m.id),['opening','user:a','assistant:a','assistant:b','user:c']);assert.deepEqual(sent.unratedMessages,['user:c']);
 assert.deepEqual(result.criteria.filter(c=>c.status==='met').map(c=>c.id),['goal-1','goal-3']);
});

const example={nb:'verbet',da:'sætningen',sv:'meningen',de:'Satz',nl:'werkwoord',en:'sentence',fr:'adjectif',es:'oración',it:'frase',pt:'palavra'};
const good={ro:'După subiect, verbul are forma corectă „{0}”, iar propoziția este clară.',en:'After the subject the verb has the form “{0}”, so the rest is clear.',de:'Nach dem Subjekt hat das Verb die Form „{0}“, und der Rest ist klar.',
 es:'Después del sujeto el verbo tiene la forma «{0}» y lo demás está claro.',pl:'Po podmiocie czasownik ma formę „{0}”, a reszta jest jasna.',lt:'Po veiksnio veiksmažodis turi formą „{0}“, o visa kita aišku.',
 uk:'Після підмета дієслово має форму «{0}», а решта зрозуміла.',ar:'بعد الفاعل يأخذ الفعل الصيغة «{0}» والباقي واضح.'};
test('course-language words are found outside quotation marks only, in every pair',()=>{
 for(const [learning,support] of pairs){
  const text=good[support].replace('{0}',example[learning]);
  assert.deepEqual(strayWords(text,support,learning),[],learning+'/'+support+': '+text);
  // A word that the two languages share is nobody's mistake.
  if(support==='es'&&['it','pt'].includes(learning))continue;
  const mixed=withoutQuotes(text)+' '+example[learning];
  assert.ok(strayWords(mixed.toLowerCase(),support,learning).length>=1,learning+'/'+support+': '+mixed);
 }
});
test('the fields of a report carry the support language and come back under their plain names',()=>{
 for(const support of supports){
  const schema=reportFormat(levelTest('nb'),support).json_schema.schema.properties;
  assert.ok(schema[inSupport('summary',support)]&&schema[inSupport('recommendations',support)]&&schema.goals.items.properties[inSupport('comment',support)]);
  assert.deepEqual(plainFields({[inSupport('summary',support)]:'a',skills:[{id:'x',[inSupport('comment',support)]:'b'}]}),{summary:'a',skills:[{id:'x',comment:'b'}]});
 }
});
const report=(scenario,comment)=>({summaryInRomanian:'Ai spus cum te cheamă și unde locuiești.',goals:scenario.criteria.map(c=>({id:c.id,commentInRomanian:c.id==='goal-3'?comment:'Este clar.'})),
 skills:['vocabulary','grammar','coherence','register','interaction'].map(id=>({id,rating:'developing',commentInRomanian:'Este clar.'})),recommendationsInRomanian:['Exersează ora.']});
const finished=scenario=>{const session=open(scenario,'ro');session.messages.push({id:'user:a',role:'user',text:'Jeg jobbe fra åtte til fire.',source:'text'});
 return {...session,turnCount:3,status:'completed',outcome:{task:'not_achieved',language:'at_level'}};};
test('a report with stray words is written once more; when that fails or does not help the first one stays',async()=>{
 const scenario=levelTest('nb'),first='Verbet primește terminația „-r”.';
 const read=async handler=>{const {calls,run}=evaluator({conversation_v2_level_report:()=>report(scenario,first),conversation_v2_explanations:handler});
  const result=await run({scenario,session:finished(scenario),command:{type:'report',commandId:'r',expectedRevision:0},task:'report'});
  return {comment:result.report.goals.find(g=>g.id==='goal-3').comment,calls:calls.map(c=>c.name)};};
 const cleaned=await read(request=>{assert.deepEqual(JSON.parse(request.messages[1].content),{texts:[{text:first,foreign:['Verbet']}]});return {explanations:['Verbul primește terminația „-r”.']};});
 assert.equal(cleaned.comment,'Verbul primește terminația „-r”.');assert.equal(cleaned.calls.length,2);
 assert.equal((await read(()=>({explanations:['Verbet får „-r”.']}))).comment,first);
 assert.equal((await read(()=>({explanations:[]}))).comment,first);
 assert.equal((await read(()=>{throw Error('down');})).comment,first);
});
test('the review of a free conversation is cleaned in the same way',async()=>{
 const scenario=freeConversations.find(s=>s.learningLanguage==='nb'&&s.level==='A2');
 const session={...createSession({scenario,sessionId:'s',ownerId:'o',supportLanguage:'ro',mode:'free',variantId:'reference',now:Date.now()}),status:'completed'};
 session.messages.push({id:'user:a',role:'user',text:'I går jeg var hjemme.',source:'text'});
 const {run}=evaluator({conversation_v2_free_review:()=>({summaryInRomanian:'Ai povestit despre ieri.',strength:null,nextInRomanian:'Povestește despre weekend.',
  corrections:[{rule:'word order',messageId:'user:a',quote:'jeg var',suggestion:'var jeg',explanationInRomanian:'După timp, verbet stă înaintea subiectului.'}]}),
  conversation_v2_explanations:()=>({explanations:['După timp, verbul stă înaintea subiectului.']})});
 const {review}=await run({scenario,session,command:{type:'report',commandId:'r',expectedRevision:0},task:'report'});
 assert.equal(review.corrections[0].explanation,'După timp, verbul stă înaintea subiectului.');assert.equal(review.next,'Povestește despre weekend.');
});
test('another wording is shown without the sentence that introduces it',async()=>{
 const {groundedCoach}=await import('./conversation-v2/pedagogy.mjs');
 const messages=[{id:'u1',role:'user',text:'Hvordan tar jeg tablettene?'}];
 const shown=alternative=>groundedCoach(messages,{messageId:'u1',quote:'Hvordan tar jeg tablettene?',strength:'Clar.',alternative,practice:'Întreabă.'})?.alternative;
 const phrase='Hvordan skal jeg ta tablettene?';
 for(const text of [phrase,`En annen naturlig måte å spørre på er: «${phrase}»`,`Man kann auch sagen: „${phrase}“`,`You can also say: "${phrase}".`])assert.equal(shown(text),phrase);
 assert.equal(shown('Jeg vil ha to ting: brød og melk.'),'Jeg vil ha to ting: brød og melk.');
 assert.equal(shown('Du kan si: «Hvordan tar jeg tablettene?»'),undefined);
});
