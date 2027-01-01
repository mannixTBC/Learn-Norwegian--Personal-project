'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {freeConversations}=require('./conversation-v2/freeCatalog.mjs');
const {createAiEvaluator,warmFreeReply}=require('./conversation-v2/aiEvaluator.mjs');
const {createSession,applyCommand,sessionView,readMemory}=require('./conversation-v2/engine.mjs');
const {createConversationService,createMemoryRepository}=require('./conversation-v2/service.mjs');
const {validateReview,reviewRules}=require('./conversation-v2/review.mjs');
const {explanationLanguage,explanationField,sameWords,separatePlaces,tenseRule,notesRule}=require('./conversation-v2/languageNotes.mjs');
const {countPatterns}=require('./conversation-v2/revisit.mjs');
const {readPatterns}=require('./conversation-v2/memoryPolicy.mjs');

const NOW=Date.now()-1000,tick=()=>new Promise(ok=>setImmediate(ok));
const nb=freeConversations.find(s=>s.learningLanguage==='nb'&&s.level==='A2');
const open=(more={},scenario=nb)=>createSession({scenario,sessionId:'s',ownerId:'o',supportLanguage:'ro',mode:'free',variantId:'reference',now:NOW,...more});
const turn=(id,revision,text,source='text')=>({type:'turn',commandId:id,expectedRevision:revision,text,source});
const apply=(session,command,evaluation,scenario=nb)=>applyCommand({scenario,session,ownerId:'o',command,evaluation,now:NOW});
const note=(quote,suggestion,more={})=>({messageId:'user:a',quote,suggestion,quoteIs:'wrong',kind:'other',explanationInRomanian:'Aici verbul se pune pe a doua poziție, după expresia de timp.',...more});
const written=(languageNotes,more={})=>({coach:null,languageNotes,remember:[],levelNote:'',...more});
const answer=value=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage:{prompt_tokens:5}});
const stream=()=>{const events=[];return {events,mark(){},preview(){},anticipate(){},start(){},more(){},finishSpeech(text){events.push(text);},finish(text){events.push(text);}};};
// Answers each call by the name of its format; records every request.
function model(handlers){
 const calls=[];
 return {calls,client:{chat:{completions:{create:async(request,options)=>{
  const name=request.response_format.json_schema.name;calls.push({name,request,options});
  const value=await handlers[name](request,options);
  if(!request.stream)return answer(value);
  return (async function*(){yield {choices:[{delta:{content:JSON.stringify(value)},finish_reason:'stop'}]};yield {choices:[],usage:{prompt_tokens:3}};})();
 }}}}};
}
const settings={model:'main',streamModel:'fast',splitReply:true};

test('the fast model writes only the reply; corrections come from the main model in one parallel call',async()=>{
 const {calls,client}=model({conversation_v2_reply:()=>({reply:'Så fint!'}),conversation_v2_notes:()=>written([note('jeg var','var jeg')])});
 const usage=[];
 const result=await createAiEvaluator({client,settings,onUsage:row=>usage.push(row),clock:()=>0})({scenario:nb,session:open(),command:turn('a',0,'I går jeg var hjemme.'),stream:stream()});
 assert.deepEqual(calls.map(call=>[call.name,call.request.model]).sort(),[['conversation_v2_notes','main'],['conversation_v2_reply','fast']]);
 assert.equal(usage.length,2);
 assert.deepEqual(result.languageNotes.map(n=>n.suggestion),['var jeg']);
 assert.match(result.languageNotes[0].explanation,/a doua/);
});

test('the default splits the reply; only an explicit false turns it off',()=>{
 const {conversationSettings}=require('./textModel'),before=process.env.CONVERSATION_V2_SPLIT_REPLY;
 try{
  delete process.env.CONVERSATION_V2_SPLIT_REPLY;assert.equal(conversationSettings().splitReply,true);
  process.env.CONVERSATION_V2_SPLIT_REPLY='false';assert.equal(conversationSettings().splitReply,false);
 }finally{if(before===undefined)delete process.env.CONVERSATION_V2_SPLIT_REPLY;else process.env.CONVERSATION_V2_SPLIT_REPLY=before;}
});

test('Nora is not held back by slow corrections, and a failed notes call costs only the notes',async()=>{
 for(const fails of [false,true]){
  let release;const wait=new Promise((ok,no)=>{release=()=>fails?no(Error('timeout')):ok(written([note('jeg var','var jeg')]));});
  const {client}=model({conversation_v2_reply:()=>({reply:'Så fint! Hva gjorde du?'}),conversation_v2_notes:()=>wait});
  const speech=stream(),session=open({memory:{notes:[],level:'',patterns:[{kind:'past_tense',count:2,updatedAt:NOW-1}]}});
  let done=false;const pending=createAiEvaluator({client,settings,clock:()=>0})({scenario:nb,session,command:turn('a',0,'I går jeg var hjemme.'),stream:speech}).finally(()=>{done=true;});
  for(let i=0;i<10;i++)await tick();
  assert.equal(done,false);assert.ok(speech.events.length,'the whole reply is handed to speech before the notes arrive');
  release();const result=await pending;
  assert.equal(result.reply,'Så fint! Hva gjorde du?');assert.equal(result.languageNotes.length,fails?0:1);
  assert.equal(result.notesFailed,fails?true:undefined);
  // Nothing was learned about this answer: the counted mistakes stay as they were.
  if(fails)assert.deepEqual(apply(session,turn('a',0,'I går jeg var hjemme.'),result).patterns,session.patterns);
 }
});

test('a failed reply stops the notes call',async()=>{
 let aborted;
 const {client}=model({conversation_v2_reply:()=>{throw Error('provider');},
  conversation_v2_notes:(_request,{signal})=>new Promise((_ok,no)=>signal.addEventListener('abort',()=>{aborted=true;no(Error('aborted'));}))});
 await assert.rejects(createAiEvaluator({client,settings,clock:()=>0})({scenario:nb,session:open(),command:turn('a',0,'Hei.'),stream:stream()}));
 assert.equal(aborted,true);
});

test('warming uses the same prompt and format as the first split turn, with and without a lead',async()=>{
 for(const leadField of [false,true]){
  const requests=[],client={chat:{completions:{create:async request=>{requests.push(request);return answer({});}}}},session=open();
  await warmFreeReply({client,settings:{...settings,leadField},scenario:nb,session});
  await warmFreeReply({client,settings:{...settings,leadField}});
  const name=leadField?'conversation_v2_reply_lead':'conversation_v2_reply';
  const {calls,client:turns}=model({[name]:()=>({lead:'Hei!',reply:'Så fint!'}),conversation_v2_notes:()=>written([])});
  await createAiEvaluator({client:turns,settings:{...settings,leadField},clock:()=>0})({scenario:nb,session,command:turn('a',0,'Hei.'),stream:stream()});
  const first=calls.find(call=>call.name===name).request;
  assert.equal(requests[0].messages[0].content,first.messages[0].content);
  for(const warm of requests)assert.deepEqual(warm.response_format,first.response_format);
 }
});

test('up to three corrections, one per place, and only what the model itself calls wrong',async()=>{
 const text='I går jeg var på kino og jeg har sett en film veldig god med min kone.';
 const rows=[note('jeg var','var jeg'),note('jeg var på kino','var jeg på kino'),note('min kone','kona mi',{quoteIs:'also_accepted'}),
  note('med','sammen med',{quoteIs:'style_only'}),note('har sett','så'),note('en film veldig god','en veldig god film'),note('kino','kinoen')];
 const {client}=model({conversation_v2_free:()=>({reply:'Så fint!',...written(rows)})});
 const result=await createAiEvaluator({client,settings:{model:'main'},clock:()=>0})({scenario:nb,session:open(),command:turn('a',0,text)});
 assert.deepEqual(result.languageNotes.map(n=>n.suggestion),['var jeg','så','en veldig god film']);
 const session=apply(open(),turn('a',0,text),result);
 assert.equal(sessionView(session).feedback.languageNotes.length,3);
 assert.throws(()=>apply(open(),turn('a',0,text),{reply:'x',criteria:[],languageNotes:[1,2,3,4].map(()=>({messageId:'user:a',quote:'var',suggestion:'er',explanation:'x'}))}),e=>e.code==='INVALID_FEEDBACK');
});

test('typed spacing and capitals can be mistakes; dictated ones never are',()=>{
 const typed=text=>({text,source:'text'}),voice=text=>({text,source:'voice'});
 for(const [quote,suggestion,message,same] of [
  ['fotball kamp','fotballkamp',typed('Jeg skal på fotball kamp.'),false],
  ['hund','Hund',typed('Ich habe einen hund.'),false],
  ['lets','let\'s',typed('Yes lets go'),false],
  ['jeg liker','Jeg liker',typed('jeg liker te'),true],
  ['jeg liker','Jeg liker',typed('Hei! jeg liker te'),true],
  ['Ja jeg liker te','Ja, jeg liker te.',typed('Ja jeg liker te'),true],
  ['fotball kamp','fotballkamp',voice('jeg skal på fotball kamp'),true],
  ['hund','Hund',voice('ich habe einen hund'),true],
  ['2 barn','3 barn',voice('jeg har 2 barn'),true],
  ['jeg var','var jeg',voice('i går jeg var hjemme'),false],
 ])assert.equal(sameWords(quote,suggestion,message),same,`${quote} -> ${suggestion}`);
});

const finished=(text,source='text')=>{
 const session=apply(open(),turn('a',0,text,source),{reply:'Så fint!',criteria:[],languageNotes:[]});
 return apply(session,{type:'finish',commandId:'end',expectedRevision:1});
};
const review=corrections=>({summary:'Ai vorbit despre fotbal.',strength:null,corrections,next:'Povestește despre meci.'});
const fix=(quote,suggestion,rule='x')=>({rule,messageId:'user:a',quote,suggestion,explanation:'Se scrie altfel.'});
test('a review whose only corrections are spacing or capitals is delivered',()=>{
 const rows=[fix('fotball kamp','fotballkamp')];
 assert.deepEqual(validateReview(finished('Jeg skal på fotball kamp.'),review(rows)).corrections.map(c=>c.suggestion),['fotballkamp']);
 assert.deepEqual(validateReview(finished('jeg skal på fotball kamp','voice'),review(rows)).corrections,[]);
 // Quotes the learner never wrote are still refused when nothing else is left.
 assert.throws(()=>validateReview(finished('Jeg skal på kamp.'),review(rows)),e=>e.code==='INVALID_REPORT');
});
test('a review has one entry per rule',()=>{
 const session=finished('I går jeg var hjemme. I dag jeg er på jobb. Jeg har en katt fin.');
 const rows=[fix('jeg var','var jeg','verb second'),fix('jeg er','er jeg','Verb-second'),fix('en katt fin','en fin katt','adjective order')];
 const result=validateReview(session,review(rows));
 assert.deepEqual(result.corrections.map(c=>c.suggestion),['var jeg','en fin katt']);
 assert.ok(result.corrections.every(c=>!('rule' in c)));
});

test('an explanation already in the support language is kept without a second call; a foreign one is rewritten, and a good one never lost',async()=>{
 const foreign='Verbet står på andre plass etter et tidsuttrykk, og derfor kommer det før subjektet.';
 const text='I går jeg var hjemme og min bror bor i Oslo.';
 for(const [explanation,second,expected] of [
  ['Verbul stă pe a doua poziție după expresia de timp.',0,/^Verbul stă/],
  [foreign,1,/^Rescris/],[foreign,'fails',/nu este disponibilă/],['V2.','fails',/^V2\.$/],
 ]){
  const {calls,client}=model({conversation_v2_reply:()=>({reply:'Så fint!'}),
   conversation_v2_notes:()=>written([note('jeg var','var jeg',{explanationInRomanian:explanation}),note('min bror','broren min')]),
   conversation_v2_explanations:request=>{if(second==='fails')throw Error('timeout');return {explanations:JSON.parse(request.messages[1].content).explanations.map(()=>'Rescris în română.')};}});
  const result=await createAiEvaluator({client,settings,clock:()=>0})({scenario:nb,session:open(),command:turn('a',0,text),stream:stream()});
  assert.equal(calls.filter(call=>call.name==='conversation_v2_explanations').length,second?1:0);
  assert.match(result.languageNotes[0].explanation,expected);
  assert.match(result.languageNotes[1].explanation,/a doua poziție/,'a good explanation beside a bad one stays');
 }
});
test('the language of an explanation is recognized in all eight support languages',()=>{
 const samples={ro:'Verbul se pune pe a doua poziție când propoziția începe cu „i går”.',en:'The verb comes before the subject when the sentence begins with “i går”.',
  de:'Das Verb steht an der zweiten Stelle, wenn der Satz mit „i går” beginnt.',es:'El verbo va antes del sujeto cuando la frase empieza con «i går».',
  pl:'Czasownik jest na drugim miejscu, gdy zdanie zaczyna się od „i går”.',lt:'Veiksmažodis yra antroje vietoje, kai sakinys prasideda „i går“.',
  uk:'Дієслово стоїть на другому місці, коли речення починається з «i går».',ar:'يأتي الفعل في الموضع الثاني عندما تبدأ الجملة بـ «i går».'};
 for(const [support,text] of Object.entries(samples)){
  assert.equal(explanationLanguage(text,support,'nb'),'support',support);
  assert.equal(explanationLanguage('Verbet står på andre plass når setningen begynner med «i går», og det er en regel.',support,'nb'),'other',support);
  assert.ok(explanationField(support).startsWith('explanationIn'));
 }
});

test('a repeated kind of mistake is counted without the learner\'s words, and only while memory is on',()=>{
 const text='I går jeg var hos Kari i Bergen.',evaluation={reply:'Så fint!',criteria:[],languageNotes:[{messageId:'user:a',quote:'jeg var hos Kari',suggestion:'var jeg hos Kari',explanation:'Verb.',kind:'main_clause_word_order'}],memory:{notes:[],level:''}};
 const memory=sessionView({...apply(open(),turn('a',0,text),evaluation)}).memory;
 assert.deepEqual(memory.patterns,[{kind:'main_clause_word_order',count:1,updatedAt:NOW}]);
 assert.ok(!/Kari|Bergen/.test(JSON.stringify(memory)));
 const off=apply(open({memory:{notes:[],level:'',disabled:true}}),turn('a',0,text),evaluation);
 assert.equal(off.patterns,undefined);assert.equal(sessionView(off).memory.patterns,undefined);
 assert.deepEqual(readMemory({notes:[],level:'',patterns:[{kind:'Kari',count:1,updatedAt:NOW},{kind:'perfect_auxiliary',count:99,updatedAt:NOW},{kind:'perfect_auxiliary',count:2,updatedAt:NOW-91*86400000},{kind:'verb_construction',count:2,updatedAt:NOW},{kind:'past_tense',count:2,updatedAt:NOW,text:'Kari'}]},NOW),
  {notes:[],level:'',patterns:[{kind:'past_tense',count:2,updatedAt:NOW}]});
 assert.throws(()=>readMemory({notes:[],level:'',other:1},NOW),e=>e.code==='INVALID_MEMORY');
 assert.deepEqual(readPatterns('x',NOW,1),[]);
});
test('nothing steers Nora inside a conversation, whatever was corrected or remembered',async()=>{
 const memory={notes:[],level:'',patterns:[{kind:'past_tense',count:5,updatedAt:NOW-1}]};
 const {calls,client}=model({conversation_v2_reply:()=>({reply:'Så fint!'}),conversation_v2_notes:()=>written([note('jeg var','var jeg',{kind:'main_clause_word_order'})])});
 let session=open({memory});
 for(const [id,line] of [['a','I går jeg var hjemme.'],['b','Han har mistet jobben, og jeg er veldig lei meg.'],['c','Kan vi snakke om noe annet?']]){
  const command=turn(id,session.revision,line);
  session=apply(session,command,await createAiEvaluator({client,settings,clock:()=>0})({scenario:nb,session,command,stream:stream()}));
 }
 const replies=calls.filter(call=>call.name==='conversation_v2_reply').map(call=>call.request.messages);
 assert.deepEqual(replies.map(messages=>messages.map(m=>m.role).join()),['system,user','system,user','system,user']);
 assert.ok(replies.every(messages=>messages[0].content===replies[0][0].content&&!/main_clause|past_tense|difficult/.test(JSON.stringify(messages))));
});
const past=count=>({notes:[],level:'',patterns:[{kind:'past_tense',count,updatedAt:NOW-5}]});
test('a mistake that recurred in earlier conversations chooses the opening only sometimes',()=>{
 const variant=nb.variants[0],start=count=>Array.from({length:300},(_,i)=>open({sessionId:'id-'+i*7919,memory:past(count)}));
 assert.ok(start(1).every(session=>!session.revisited));
 const sessions=start(2),chosen=sessions.filter(session=>session.revisited);
 assert.ok(chosen.length>60&&chosen.length<140,String(chosen.length));
 assert.ok(chosen.every(session=>variant.practises.past_tense.includes(session.messages[0].text)));
 // Every opening of the level still occurs.
 assert.equal(new Set(sessions.map(session=>session.messages[0].text)).size,variant.openings.length);
 for(const s of freeConversations)for(const lines of Object.values(s.variants[0].practises))assert.ok(lines.length&&lines.every(line=>s.variants[0].openings.includes(line)));
});
test('the count goes down only when the answer to that opening used the form correctly',async()=>{
 const targeted=Array.from({length:50},(_,i)=>open({sessionId:'x'+i,memory:past(3)})).find(session=>session.revisited);
 for(const [practised,count] of [['used_right',2],['not_used',3],['used_wrong',3]]){
  const {calls,client}=model({conversation_v2_reply:()=>({reply:'Så fint! Og du?'}),conversation_v2_notes:()=>written([],{practised})});
  const evaluate=createAiEvaluator({client,settings,clock:()=>0});
  let session=targeted;
  for(const id of ['a','b']){
   const command=turn(id,session.revision,'Bra, takk.');
   session=apply(session,command,await evaluate({scenario:nb,session,command,stream:stream()}));
  }
  assert.equal(session.patterns[0].count,count,practised);
  // Asked only while the opening is being answered.
  assert.deepEqual(calls.filter(call=>call.name==='conversation_v2_notes').map(call=>'practised' in call.request.response_format.json_schema.schema.properties),[true,false]);
 }
});
test('servers from before the counts can load a session: its memory has only the keys they know',()=>{
 const evaluation={reply:'Så fint!',criteria:[],languageNotes:[{messageId:'user:a',quote:'jeg var',suggestion:'var jeg',explanation:'x',kind:'main_clause_word_order'}],memory:{notes:[],level:''}};
 const created=open({memory:past(2)}),session=apply(created,turn('a',0,'I går jeg var hjemme.'),evaluation);
 for(const value of [created,session])assert.ok(Object.keys(value.memory).every(key=>['notes','level','levelUpdatedAt'].includes(key)));
 assert.deepEqual(session.patterns.map(row=>row.kind).sort(),['main_clause_word_order','past_tense']);
 // Forgetting the memory removes snapshot.memory: the counts end with it.
 const {memory,...forgotten}=session;
 assert.equal(sessionView(forgotten).memory,null);
 assert.deepEqual(apply(forgotten,turn('b',1,'Hei.'),{...evaluation,languageNotes:[]}).patterns,[]);
});
test('two corrections overlap by their place in the message, not by their letters',async()=>{
 const message='Jeg liker å bo i Bergen, men i helgen jeg er på hytta.';
 for(const [quotes,separate] of [[['liker','i'],true],[['i','i'],true],[['i','i','i'],false],[['jeg er','er'],false],[['i helgen jeg er','i'],true],[['er','jeg er på'],false]])
  assert.equal(separatePlaces(message,quotes),separate,quotes.join());
 const {client}=model({conversation_v2_free:()=>({reply:'Fint!',...written([note('liker','elsker'),note('i','på'),note('liker å','elsker å')])})});
 const result=await createAiEvaluator({client,settings:{model:'main'},clock:()=>0})({scenario:nb,session:open(),command:turn('a',0,message)});
 assert.deepEqual(result.languageNotes.map(n=>n.suggestion),['elsker','på']);
});
test('a notes answer whose body stalls costs only the notes (real SDK, local server)',async()=>{
 const http=require('node:http'),OpenAI=require('openai').default||require('openai');
 const server=http.createServer((request,response)=>{let sent='';request.on('data',part=>{sent+=part;});request.on('end',()=>{
  if(JSON.parse(sent).response_format.json_schema.name==='conversation_v2_notes'){response.writeHead(200,{'content-type':'application/json'});response.write('{"choices":[');return;}
  response.writeHead(200,{'content-type':'text/event-stream'});
  response.end('data: '+JSON.stringify({choices:[{delta:{content:'{"reply":"Så fint!"}'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
 });});
 await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 try{
  const client=new OpenAI({apiKey:'test',baseURL:`http://127.0.0.1:${server.address().port}/v1`}),started=Date.now();
  const result=await createAiEvaluator({client,settings:{...settings,notesTimeoutMs:300}})({scenario:nb,session:open(),command:turn('a',0,'Hei.'),stream:stream()});
  assert.equal(result.reply,'Så fint!');assert.equal(result.notesFailed,true);assert.ok(Date.now()-started<5000);
 }finally{server.closeAllConnections();server.close();}
});
test('a state that still holds may stay in the present; what counts as ongoing depends on the language',()=>{
 for(const [language,ongoing] of [['de',true],['es',true],['nl',true],['en',false],['nb',false],['sv',false],['da',false]]){
  assert.equal(/The same holds for something that has gone on/.test(tenseRule(language)),ongoing,language);
  assert.ok(notesRule(language,'x','ro').includes(tenseRule(language)));
  assert.ok(reviewRules('x','Romanian',language).includes(tenseRule(language)));
 }
});

test('coach is asked for once, for app versions that still show it',async()=>{
 const {calls,client}=model({conversation_v2_free:()=>({reply:'Så fint!',...written([])})});
 const evaluate=createAiEvaluator({client,settings:{model:'main'},clock:()=>0}),session=open();
 await evaluate({scenario:nb,session,command:turn('a',0,'Hei.')});
 await evaluate({scenario:nb,session:{...session,feedback:{coach:{messageId:'opening'},languageNotes:[]}},command:turn('b',0,'Hei.')});
 const asked=calls.map(call=>'coach' in call.request.response_format.json_schema.schema.properties);
 assert.deepEqual(asked,[true,false]);
});

test('a finished call with a stored transcript gets the same review, judged as speech; an active or empty one does not',async()=>{
 const {calls,client}=model({conversation_v2_free_review:()=>review([{...fix('jeg var','var jeg'),messageId:'u1'},{...fix('fotball kamp','fotballkamp','y'),messageId:'u1'}])});
 const service=createConversationService({enabled:true,repository:createMemoryRepository(),catalog:freeConversations,evaluate:createAiEvaluator({client,settings:{model:'main'}})});
 const command=(type,commandId,expectedRevision,more={})=>({type,commandId,expectedRevision,...more});
 for(const id of ['call','silent']){
  await service.start({ownerId:'o',sessionId:id,scenarioId:nb.id,scenarioVersion:nb.version,supportLanguage:'ro',mode:'live',variantId:'reference'});
  await service.dispatch(id,'o',command('liveStart','go',0));
 }
 await service.dispatch('call','o',command('liveTranscript','t',1,{messages:[{id:'a1',role:'assistant',text:'Hei!',order:0},{id:'u1',role:'user',text:'i går jeg var på fotball kamp',order:1}]}));
 await assert.rejects(service.dispatch('call','o',command('report','early',2)),e=>e.code==='SESSION_ACTIVE');
 await service.dispatch('call','o',command('finish','end',2));
 const done=await service.dispatch('call','o',command('report','r',3));
 assert.deepEqual(done.feedback.review.corrections.map(c=>c.suggestion),['var jeg']);
 assert.match(calls[0].request.messages[1].content,/"source":"voice"/);
 await service.dispatch('silent','o',command('finish','end',1));
 await assert.rejects(service.dispatch('silent','o',command('report','r',2)),e=>e.code==='UNSUPPORTED_MODE');
});
