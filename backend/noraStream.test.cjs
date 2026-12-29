'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {randomUUID}=require('node:crypto');
const {createTurnStream,streamedCompletion,firstField}=require('./conversation-v2/turnStream.mjs');
const {createAiEvaluator}=require('./conversation-v2/aiEvaluator.mjs');
const {createConversationService,createMemoryRepository}=require('./conversation-v2/service.mjs');
const {practicalConversations}=require('./conversation-v2/practicalCatalog.mjs');
const {freeConversations}=require('./conversation-v2/freeCatalog.mjs');
const {levelCheckConversations}=require('./conversation-v2/levelChecks.mjs');

function destination(){
 const frames=[];
 const res=Object.assign(new EventEmitter(),{set(){},write(s){this.headersSent=true;frames.push(JSON.parse(s));},end(s){if(s)this.write(s);this.writableEnded=true;},json(value){this.end(JSON.stringify(value));}});
 return {frames,res};
}
const tick=()=>new Promise(r=>setImmediate(r));
const audio=async({text})=>({audio:Buffer.from(text)});
test('incremental JSON never reads a partial escape or a feedback field',async()=>{
 const expected='Han sa "hei". Hva nå?';
 assert.equal(firstField('{"reply":"Han sa \\"he','reply'),undefined);
 assert.equal(firstField('{"coach":{"reply":"NEI"}}','reply'),undefined);
 const raw=JSON.stringify({reply:expected,coach:{reply:'hidden'}});
 for(let i=0;i<=raw.length;i++){
  async function* tokens(){
   for(const content of [raw.slice(0,i),raw.slice(i)])yield {choices:[{delta:{content}}]};
   yield {choices:[{finish_reason:'stop'}]};
   yield {choices:[],usage:{completion_tokens:5}};
  }
  const first=[];
  const r=await streamedCompletion(tokens(),'reply',s=>first.push(s));
  assert.equal(r.usage.completion_tokens,5);assert.deepEqual(first,[expected]);
 }
});
test('Android SSE flushes complete frames without waiting for the end of the HTTP response',async()=>{
 const {res}=destination(),events=[];
 res.set=fields=>assert.match(fields['Content-Type'],/^text\/event-stream/);
 res.write=frame=>{
  assert.ok(frame.startsWith('data: ')&&frame.endsWith('\n\n'));
  events.push(JSON.parse(frame.slice(6)));res.headersSent=true;
 };
 const stream=createTurnStream(res,audio,true);
 stream.start('nb','Hei!');await tick();
 assert.deepEqual(events.map(e=>e.type),['text','audio']);assert.ok(!res.writableEnded);
 await stream.result({revision:2});assert.equal(events.at(-1).body.revision,2);
});
test('ordered speech even when the second segment arrives first, then a single committed result',async()=>{
 const {res,frames}=destination();let release;
 const gate=new Promise(ok=>{release=ok;});
 const stream=createTurnStream(res,async({text})=>{if(text==='A.')await gate;return audio({text});});
 stream.start('nb','A.');stream.finishSpeech('nb','A. B.');const end=stream.result({revision:1});
 await tick();assert.deepEqual(frames.map(x=>x.type),['text','text']);
 release();await end;assert.deepEqual(frames.filter(x=>x.audio).map(x=>x.text),['A.','B.']);
 assert.equal(frames.at(-1).body.revision,1);
});
test('no stale audio after failure or disconnect, no extra provider call on JSON replay',async()=>{
 for(const mode of ['error','close','no audio','replay']){
  const {res,frames}=destination();
  const s=createTurnStream(res,async()=>{throw Error('no TTS');});
  if(mode!=='replay')s.start('nb','Hei.');
  if(mode==='error'){s.fail(Error('internal'));assert.equal(frames.at(-1).code,'V2_UNAVAILABLE');}
  else if(mode==='close')res.emit('close');
  else await s.result({revision:1});
  await tick();assert.equal(frames.some(x=>x.audio),false);
  if(mode==='replay')assert.deepEqual(frames,[{revision:1}]);
 }
});
function harness(scenario,model,extra={}){
 const ownerId=randomUUID(),id=randomUUID();
 const svc=createConversationService({enabled:true,catalog:[scenario],repository:createMemoryRepository(),
  evaluate:createAiEvaluator({client:{chat:{completions:{create:model}}},settings:{model:'offline',...extra}})});
 const start=()=>svc.start({ownerId,sessionId:id,mode:scenario.kind==='free'?'free':'scenario',supportLanguage:'ro',
  scenarioId:scenario.id,scenarioVersion:scenario.version,variantId:scenario.variants[0].id});
 const command={type:'turn',source:'voice',commandId:randomUUID(),expectedRevision:0,text:'Jeg heter Liv. Hva slags språk lærer du?'};
 const send=(stream,gate)=>svc.dispatch(id,ownerId,command,gate,stream);
 return {send,start,command};
}
const answer=data=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(data)}}]});
test('free speech starts before coaching, same utterance in transcript, no replay audio',async()=>{
 const scenario=freeConversations.find(s=>s.learningLanguage==='nb');
 const {res,frames}=destination(),stream=createTurnStream(res,audio);
 let free;const wait=new Promise(ok=>{free=ok;});let calls=0;
 const h=harness(scenario,async function* (request){
  calls++;
  yield {choices:[{delta:{content:'{"reply":"Jeg lærer norsk. Hva'}}]};
  await wait;
  yield {choices:[{delta:{content:' med deg?","coach":null,"languageNotes":[],"remember":[],"levelNote":""}'},finish_reason:'stop'}]};
 });
 await h.start();const pending=h.send(stream);
 await tick();assert.equal(frames.find(f=>f.audio).text,'Jeg lærer norsk.');
 assert.ok(!frames.some(f=>f.type==='result'));
 free();const saved=await pending;await stream.result(saved);
 assert.equal(saved.messages.at(-1).text,'Jeg lærer norsk. Hva med deg?');
 const replay=destination(),copy=createTurnStream(replay.res,audio);
 await copy.result(await h.send(copy));assert.equal(calls,1);assert.equal(replay.frames[0].revision,1);
});
test('practice streams only after gate and never grants progress in advance',async()=>{
 const scenario=practicalConversations.find(s=>s.id==='practice-nb-study-partner');
 const {res,frames}=destination(),stream=createTurnStream(res,audio);
 let go;const wait=new Promise(ok=>{go=ok;});
 const h=harness(scenario,async req=>{
  if(req.response_format.json_schema.name==='conversation_v2_partner'){
   assert.match(req.messages[0].content,/spokenPrefix/);
   return answer({reply:'Vil du sitte sammen?',focusId:'goal-3',usedFactIds:[]});
  }
  await wait;
  return answer({criteria:scenario.criteria.map((c,i)=>({id:c.id,status:i?'missing':'met',context:[],evidence:i?[]:[{messageId:'m1',quote:'Jeg heter Liv.'}]})),coach:null,languageNotes:[]});
 });
 await h.start();await assert.rejects(h.send(stream,async()=>{throw Error('denied');}),/denied/);
 assert.equal(frames.length,0);
 const pending=h.send(stream);await tick();
 assert.equal(frames.find(f=>f.audio).text,'Jeg lærer norsk.');
 assert.ok(frames.every(f=>!f.body));go();
 const saved=await pending;await stream.result(saved);
 assert.equal(saved.messages.at(-1).text,'Jeg lærer norsk. Vil du sitte sammen?');
 assert.deepEqual(saved.criteria.map(c=>c.status),['met','met','missing']);
});
test('a level check never streams a preview even if the client requests one',async()=>{
 const scenario=levelCheckConversations.find(s=>s.learningLanguage==='nb');
 const {res,frames}=destination();
 const h=harness(scenario,async req=>req.response_format.json_schema.name==='conversation_v2_partner'?
  answer({reply:'Hvordan går det?',usedFactIds:[]}):answer({criteria:scenario.criteria.map(c=>({id:c.id,status:'missing',context:[],evidence:[]})),coach:null,languageNotes:[],exchange:null}));
 await h.start();const s=createTurnStream(res,audio);
 await s.result(await h.send(s));assert.equal(frames.length,1);assert.equal(frames[0].revision,1);
});
test('streaming model fallback retries once before any sound and keeps the correct provenance',async()=>{
 const scenario=freeConversations.find(s=>s.learningLanguage==='nb');
 for(const unavailable of [true,false]){
  const {res,frames}=destination(),s=createTurnStream(res,audio);
  const models=[];
  const h=harness(scenario,async function*(request){
    models.push(request.model);
    if(unavailable&&request.model==='quick')throw Error('offline');
    yield {choices:[{delta:{content:'{"reply":"Jeg lærer norsk.","coach":null,"languageNotes":[],"remember":[],"levelNote":""}'},finish_reason:'stop'}]};
  },{streamModel:'quick'});
  await h.start();await s.result(await h.send(s));
  assert.deepEqual(models,unavailable?['quick','offline']:['quick']);
  assert.equal(frames.filter(f=>f.audio).length,1);
  assert.equal(frames.at(-1).body.messages.at(-1).text,'Jeg lærer norsk.');
 }
});
test('a late or unsafe practice opening cannot replace assessment or append stale speech',async()=>{
 const scenario=practicalConversations.find(s=>s.id==='practice-nb-study-partner');
 for(const unsafe of [true,false]){
  const {res,frames}=destination(),s=createTurnStream(res,audio);
  const calls=[];
  const h=harness(scenario,async req=>{
   const name=req.response_format.json_schema.name;calls.push([name,req.model]);
   if(name==='conversation_v2_opening'){
    if(!unsafe)await tick();
    return answer({lead:unsafe?'Ja, vi har en avtale.':'Du lærer også engelsk.'});
   }
   if(name==='conversation_v2_partner'){
    return (async function*(){yield {choices:[{delta:{content:'{"reply":"Hva heter du?","focusId":"goal-1","usedFactIds":[]}'},finish_reason:'stop'}]};})();
   }
   return answer({criteria:scenario.criteria.map(c=>({id:c.id,status:'missing',context:[],evidence:[]})),coach:null,languageNotes:[]});
  },{streamModel:'quick'});
  h.command.text='Hei.';
  await h.start();await s.result(await h.send(s));
  assert.deepEqual(calls,[['conversation_v2_opening','quick'],['conversation_v2_assessment','offline'],['conversation_v2_partner','offline']]);
  assert.deepEqual(frames.filter(f=>f.audio).map(f=>f.text),['Hva heter du?']);
  assert.ok(frames.at(-1).body.criteria.every(c=>c.status==='missing'));
 }
});
test('a driver may only repeat the verified fare and may never start driving early',()=>{
 const {earlyPractice}=require('./conversation-v2/practicePolicy.mjs');
 const scenario=practicalConversations.find(s=>s.id==='practice-nb-taxi-station');
 const state={variantId:'reference',assessment:[{id:'goal-1',status:'met',evidence:[]}],messages:[{id:'opening',role:'assistant',text:'Hei!'}]};
 const line='Kjør meg til sentralstasjonen for 120 kroner.';
 assert.equal(earlyPractice(scenario,state,line).lead,undefined);
 state.messages.push({id:'fare',role:'assistant',text:'Turen til sentralstasjonen koster 180 kroner.'});
 assert.equal(earlyPractice(scenario,state,line).lead,'Turen koster cirka 180 kroner.');
 assert.equal(earlyPractice(scenario,state,'Er det 120 kroner?').lead,undefined);
 assert.equal(earlyPractice(scenario,state,'Kjør meg til sentralstasjonen for 180 kroner.').lead,'Til sentralstasjonen for cirka 180 kroner.');
});
test('every further sentence is handed out once, in order, wherever the tokens split',async()=>{
 const reply='Jeg liker kaffe. Den koster 25.50 kr kl. 8. Han sa "ja"! Hva med deg?';
 const raw=JSON.stringify({reply,coach:{reply:'hidden. Not this.'}});
 for(let i=0;i<=raw.length;i++)for(const step of [0,7]){
  async function* tokens(){
   const cuts=step?[raw.slice(0,i),...raw.slice(i).match(new RegExp(`.{1,${step}}`,'gsu'))||[]]:[raw.slice(0,i),raw.slice(i)];
   for(const content of cuts)yield {choices:[{delta:{content}}]};
   yield {choices:[{finish_reason:'stop'}]};
  }
  const parts=[];
  await streamedCompletion(tokens(),'reply',s=>parts.push(s),s=>parts.push(s));
  assert.equal(parts.join(' '),reply);
  assert.ok(parts.every(part=>/[.!?]"?$/u.test(part)&&!/\d\.$/u.test(part.replace(/kl\. 8\.$/u,''))),parts.join('|'));
 }
});
test('free speech continues sentence by sentence before the reply is complete',async()=>{
 const scenario=freeConversations.find(s=>s.learningLanguage==='nb');
 const {res,frames}=destination(),stream=createTurnStream(res,audio);
 let free;const wait=new Promise(ok=>{free=ok;});
 const h=harness(scenario,async function* (){
  yield {choices:[{delta:{content:'{"reply":"Jeg lærer norsk. Det er gøy. Jeg leser hver dag. Hva'}}]};
  await wait;
  yield {choices:[{delta:{content:' med deg?","coach":null,"languageNotes":[],"remember":[],"levelNote":""}'},finish_reason:'stop'}]};
 });
 await h.start();const pending=h.send(stream);
 await tick();await tick();
 assert.deepEqual(frames.filter(f=>f.audio).map(f=>f.text),['Jeg lærer norsk.','Det er gøy. Jeg leser hver dag.']);
 assert.ok(!frames.some(f=>f.type==='result'));
 free();const saved=await pending;await stream.result(saved);
 assert.deepEqual(frames.filter(f=>f.audio).map(f=>f.text),['Jeg lærer norsk.','Det er gøy. Jeg leser hver dag.','Hva med deg?']);
 assert.equal(saved.messages.at(-1).text,'Jeg lærer norsk. Det er gøy. Jeg leser hver dag. Hva med deg?');
 assert.equal(frames.filter(f=>f.type==='text').at(-1).text,saved.messages.at(-1).text);
});
test('nothing is spoken after the first question, and the spoken text is the saved reply',async()=>{
 const scenario=freeConversations.find(s=>s.learningLanguage==='nb');
 const {res,frames}=destination(),stream=createTurnStream(res,audio);
 const h=harness(scenario,async function* (){
  for(const content of ['{"reply":"Så fint! Hva liker du? ','Liker du kaffe? Jeg liker te.','","coach":null,"languageNotes":[],"remember":[],"levelNote":""}'])yield {choices:[{delta:{content}}]};
  yield {choices:[{finish_reason:'stop'}]};
 });
 await h.start();const saved=await h.send(stream);await stream.result(saved);
 assert.equal(saved.messages.at(-1).text,'Så fint! Hva liker du?');
 assert.equal(frames.filter(f=>f.audio).map(f=>f.text).join(' '),'Så fint! Hva liker du?');
});
test('at most two sentences are synthesized at once, and one failed synthesis is tried again',async()=>{
 const {res,frames}=destination();let open=0,most=0,failed=false;
 const stream=createTurnStream(res,async({text})=>{
  open++;most=Math.max(most,open);await tick();open--;
  if(text==='C.'&&!failed){failed=true;throw Error('busy');}
  return audio({text});
 });
 stream.start('nb','A.');for(const part of ['B.','C.','D.','E.'])stream.more('nb',part);
 await stream.result({revision:1});
 assert.equal(most,2);
 assert.deepEqual(frames.filter(f=>f.audio).map(f=>f.text),['A.','B.','C.','D.','E.']);
});
test('the model starts while the quota is reserved, and a refused quota speaks nothing and stops the model',async()=>{
 const {createAiEvaluatorForRequest}=require('./conversation-v2/aiIntegration.mjs');
 const scenario=freeConversations.find(s=>s.learningLanguage==='nb');
 for(const refused of [false,true]){
  const {res,frames}=destination(),stream=createTurnStream(res,audio,false,Date.now()-5);
  const order=[];let grant,aborted=false;
  const quota=new Promise((ok,no)=>{grant=()=>refused?no(Object.assign(Error('quota'),{status:429})):ok();});
  const ownerId=randomUUID(),id=randomUUID();
  const svc=createConversationService({enabled:true,catalog:[scenario],repository:createMemoryRepository(),
   evaluate:createAiEvaluatorForRequest({enabled:true,getSettings:()=>({model:'offline'}),recordUsage:async()=>({recorded:true}),
    consumeQuota:async()=>{order.push('quota');await quota;},
    getClient:()=>({chat:{completions:{create:async function*(request,options){
     order.push('model');
     yield {choices:[{delta:{content:'{"reply":"Jeg lærer norsk. Hva'}}]};
     await tick();await tick();order.push('spoken:'+frames.length);grant();await tick();await tick();
     aborted=options.signal.aborted;
     yield {choices:[{delta:{content:' med deg?","coach":null,"languageNotes":[],"remember":[],"levelNote":""}'},finish_reason:'stop'}]};
    }}}})})({userId:ownerId})});
  await svc.start({ownerId,sessionId:id,mode:'free',supportLanguage:'ro',scenarioId:scenario.id,scenarioVersion:scenario.version,variantId:scenario.variants[0].id});
  const command={type:'turn',source:'voice',commandId:randomUUID(),expectedRevision:0,text:'Jeg heter Liv. Hva slags språk lærer du?'};
  const pending=svc.dispatch(id,ownerId,command,undefined,stream);
  if(refused){
   await assert.rejects(pending,e=>e.code==='V2_QUOTA_EXCEEDED');
   assert.equal(frames.length,0);assert.equal(aborted,true);
  }else{
   const saved=await pending;await stream.result(saved);
   assert.deepEqual(frames.filter(f=>f.audio).map(f=>f.text),['Jeg lærer norsk.','Hva med deg?']);
   const timing=frames.find(f=>f.audio).timing;
   assert.ok(['quota','model','sentence','voice'].every(stage=>Number.isInteger(timing[stage])),JSON.stringify(timing));
   assert.equal(frames.filter(f=>f.timing).length,1);
  }
  assert.deepEqual(order,['quota','model','spoken:0']);
 }
});
test('the reply appears while it is written, never past its first question and never from a second attempt',async()=>{
 const scenario=freeConversations.find(s=>s.learningLanguage==='nb');
 const {res,frames}=destination(),stream=createTurnStream(res,audio);
 let call=0;
 const h=harness(scenario,async function* (){
  const parts=call++?['{"reply":"Noe helt annet. Hva nå?","coach":null,"languageNotes":[],"remember":[],"levelNote":""}']
   :['{"reply":"Jeg','  lærer\\nnorsk. Det er',' gøy. Hva med deg? Liker du',' te? Ja.","coach":null,"languageNotes":[],"remember":[],"levelNote":""}'];
  for(const content of parts)yield {choices:[{delta:{content}}]};
  yield {choices:[{finish_reason:'stop'}]};
 });
 await h.start();const saved=await h.send(stream);await stream.result(saved);
 const texts=frames.filter(f=>f.type==='text').map(f=>f.text);
 assert.equal(texts[0],'Jeg');
 assert.ok(texts.includes('Jeg lærer norsk. Det er'));
 assert.ok(texts.every((text,i)=>!i||text.startsWith(texts[i-1])),texts.join('|'));
 assert.equal(texts.at(-1),'Jeg lærer norsk. Det er gøy. Hva med deg?');
 assert.equal(frames.filter(f=>f.audio).map(f=>f.text).join(' '),texts.at(-1));
});

test('the first sentence is spoken while it is written, and the usual voice takes over whenever that cannot be used',async()=>{
 const {createTurnStream}=await import('./conversation-v2/turnStream.mjs');
 const run=async({written,first,fail=false})=>{
  const {res,frames}=destination(),pushed=[],rendered=[];let finished,cancelled=0;
  const open=()=>({push:text=>pushed.push(text),cancel:()=>{cancelled++;},
   finish:async rest=>{finished=rest;if(fail)throw Error('voice');return Buffer.from('wav');}});
  const stream=createTurnStream(res,async({text})=>{rendered.push(text);return {audio:Buffer.from('mp3')};},false,Date.now(),()=>{},open);
  for(const part of written)stream.anticipate('nb',part);
  stream.start('nb',first);stream.finishSpeech('nb',first);await stream.result({done:true});
  return {pushed,finished,cancelled,rendered,audio:frames.filter(f=>f.type==='audio')};
 };
 // Whole words only, in groups, and never past the end of the sentence.
 const ahead=await run({written:['Om','Om kvelden li','Om kvelden liker jeg','Om kvelden liker jeg å lese en b','Om kvelden liker jeg å lese en bok. Je'],first:'Om kvelden liker jeg å lese en bok.'});
 assert.deepEqual(ahead.pushed,['Om kvelden liker ','jeg å lese en ']);
 assert.equal(ahead.finished,'bok.');
 assert.deepEqual(ahead.rendered,[]);
 assert.deepEqual(ahead.audio.map(f=>[f.text,f.format,f.audio]),[['Om kvelden liker jeg å lese en bok.','wav',Buffer.from('wav').toString('base64')]]);
 // The sentence was complete in the text already handed over: nothing is left to add.
 const whole=await run({written:['Det er veldig fint. Hva '],first:'Det er veldig fint.'});
 assert.deepEqual([whole.pushed,whole.finished,whole.rendered],[['Det er veldig fint. '],'',[]]);
 // A different sentence than the one begun: that speech is dropped, not played.
 const other=await run({written:['Om kvelden liker jeg '],first:'Jeg leser en bok.'});
 assert.equal(other.cancelled,1);assert.deepEqual(other.rendered,['Jeg leser en bok.']);
 assert.deepEqual(other.audio.map(f=>[f.text,f.format]),[['Jeg leser en bok.',undefined]]);
 // The early voice fails: the sentence is still heard.
 const failed=await run({written:['Om kvelden liker jeg '],first:'Om kvelden liker jeg å lese.',fail:true});
 assert.deepEqual(failed.rendered,['Om kvelden liker jeg å lese.']);assert.equal(failed.audio.length,1);
 // A short sentence is never begun ahead.
 const short=await run({written:['Ja, det '],first:'Ja, det er bra.'});
 assert.deepEqual([short.pushed,short.rendered],[[],['Ja, det er bra.']]);
});

test('speech begun ahead sends the text in order on one context and returns a playable file',async()=>{
 const {EventEmitter}=require('node:events');
 const {openLessonSpeech}=require('./lessonSpeech');
 const saved={key:process.env.CARTESIA_API_KEY,voice:process.env.CARTESIA_FEMALE_VOICE_ID};
 process.env.CARTESIA_API_KEY='test-key';process.env.CARTESIA_FEMALE_VOICE_ID='voice-1';
 try{
  const sockets=[];
  class Socket extends EventEmitter{constructor(url,options){super();this.url=url;this.options=options;this.sent=[];sockets.push(this);}
   send(data){this.sent.push(JSON.parse(data));}close(){this.closed=true;this.emit('close');}}
  const speech=openLessonSpeech({voice:'nora',locale:'no-NO',Socket});
  speech.push('Om kvelden ');
  const [socket]=sockets;assert.equal(socket.sent.length,0);
  assert.equal(socket.options.headers['X-API-Key'],'test-key');assert.ok(!socket.url.includes('test-key'));
  socket.emit('open');speech.push('liker jeg ');const audio=speech.finish('å lese.');
  assert.deepEqual(socket.sent.map(m=>[m.transcript,m.continue]),[['Om kvelden ',true],['liker jeg ',true],['å lese.',false]]);
  assert.equal(new Set(socket.sent.map(m=>m.context_id)).size,1);
  assert.deepEqual(socket.sent[0].output_format,{container:'raw',encoding:'pcm_s16le',sample_rate:24000});
  const samples=Buffer.alloc(480,1);
  socket.emit('message',Buffer.from(JSON.stringify({type:'chunk',data:samples.subarray(0,200).toString('base64')})));
  socket.emit('message',Buffer.from(JSON.stringify({type:'chunk',data:samples.subarray(200).toString('base64')})));
  socket.emit('message',Buffer.from(JSON.stringify({type:'done',done:true})));
  const file=await audio;
  assert.equal(file.toString('ascii',0,4),'RIFF');assert.equal(file.readUInt32LE(40),480);assert.equal(file.readUInt32LE(24),24000);assert.equal(file.length,524);
  assert.equal(socket.closed,true);
  // A provider error rejects without the provider's text, and closes the connection.
  const broken=openLessonSpeech({voice:'nora',Socket}),second=sockets[1];
  second.emit('open');const lost=broken.finish('Hei.');
  second.emit('message',Buffer.from(JSON.stringify({type:'error',message:'secret detail'})));
  await assert.rejects(lost,error=>!/secret/.test(error.message));assert.equal(second.closed,true);
  delete process.env.CARTESIA_API_KEY;assert.equal(openLessonSpeech({voice:'nora',Socket}),null);
 }finally{
  for(const [name,value] of [['CARTESIA_API_KEY',saved.key],['CARTESIA_FEMALE_VOICE_ID',saved.voice]])if(value===undefined)delete process.env[name];else process.env[name]=value;
 }
});

test('a split turn asks for the reply alone, reviews the message beside it and saves both',async()=>{
 const scenario=freeConversations.find(s=>s.learningLanguage==='nb');
 for(const mode of ['both','review fails','off']){
  const {res,frames}=destination(),stream=createTurnStream(res,audio);
  const calls=[];let free;const wait=new Promise(ok=>{free=ok;});
  const h=harness(scenario,function(request){
   const name=request.response_format.json_schema.name;calls.push({name,request});
   if(name==='conversation_v2_notes'){
    if(mode==='review fails')return Promise.reject(Error('provider'));
    return Promise.resolve(answer({coach:null,languageNotes:[{messageId:request.messages[1].content.match(/user:[0-9a-f-]+/)[0],quote:'Hva slags språk',suggestion:'Hvilket språk',explanation:'Aici se folosește „hvilket”, pentru că substantivul este neutru.'}],remember:[],levelNote:''}));
   }
   return (async function*(){
    yield {choices:[{delta:{content:'{"reply":"Jeg lærer norsk. Det er gøy.'}}]};
    await wait;
    yield {choices:[{delta:{content:mode==='off'?' Og du?","coach":null,"languageNotes":[],"remember":[],"levelNote":""}':' Og du?"}'},finish_reason:'stop'}]};
   })();
  },mode==='off'?{}:{splitReply:true});
  await h.start();const pending=h.send(stream);
  await tick();await tick();
  const names=calls.map(c=>c.name);
  if(mode==='off')assert.deepEqual(names,['conversation_v2_free']);
  else{
   // Both calls are under way before the reply has ended.
   assert.deepEqual([...names].sort(),['conversation_v2_notes','conversation_v2_reply']);
   const reply=calls.find(c=>c.name==='conversation_v2_reply').request,notes=calls.find(c=>c.name==='conversation_v2_notes').request;
   assert.ok(reply.stream&&!notes.stream);
   assert.ok(!/languageNotes|levelNote|remember copy/.test(reply.messages[0].content));
   assert.ok(/languageNotes/.test(notes.messages[0].content)&&/Write no reply/.test(notes.messages[0].content));
   assert.equal(reply.messages[1].content,notes.messages[1].content);
  }
  assert.deepEqual(frames.filter(f=>f.audio).map(f=>f.text),['Jeg lærer norsk.']);
  free();const saved=await pending;await stream.result(saved);
  assert.equal(saved.messages.at(-1).text,'Jeg lærer norsk. Det er gøy. Og du?');
  assert.deepEqual(frames.filter(f=>f.audio).map(f=>f.text),['Jeg lærer norsk.','Det er gøy. Og du?']);
  const count=JSON.stringify(saved).split('Hvilket språk').length-1;
  assert.equal(count>0,mode==='both',mode);
 }
});

test('a lead written first is spoken the moment it closes, and is saved with its continuation as one reply',async()=>{
 const scenario=freeConversations.find(s=>s.learningLanguage==='nb');
 const rest='"coach":null,"languageNotes":[],"remember":[],"levelNote":""}';
 for(const [mode,parts,spoken,saved] of [
  ['plain',['{"lead":"Jeg lærer',' norsk."',',"reply":"Det er gøy. Hva',' med deg?",'+rest],['Jeg lærer norsk.','Det er gøy.','Hva med deg?'],'Jeg lærer norsk. Det er gøy. Hva med deg?'],
  ['repeated',['{"lead":"Så fint!",','"reply":"Så fint! Hva liker du?",'+rest],['Så fint!','Hva liker du?'],'Så fint! Hva liker du?'],
  ['empty',['{"lead":"Det høres bra ut.",','"reply":"",'+rest],['Det høres bra ut.'],'Det høres bra ut.'],
 ]){
  const {res,frames}=destination(),stream=createTurnStream(res,audio);
  let free,request;const wait=new Promise(ok=>{free=ok;});
  const h=harness(scenario,async function*(r){
   request=r;
   yield {choices:[{delta:{content:parts[0]}}]};
   if(mode==='plain'){yield {choices:[{delta:{content:parts[1]}}]};await wait;}
   for(const part of parts.slice(mode==='plain'?2:1,-1))yield {choices:[{delta:{content:part}}]};
   yield {choices:[{delta:{content:parts.at(-1)},finish_reason:'stop'}]};
  },{leadField:true});
  await h.start();const pending=h.send(stream);
  await tick();await tick();
  assert.equal(request.response_format.json_schema.name,'conversation_v2_free_lead');
  assert.deepEqual(Object.keys(request.response_format.json_schema.schema.properties).slice(0,2),['lead','reply']);
  assert.ok(/Write lead FIRST/.test(request.messages[0].content));
  // Spoken although no word of the continuation has been written yet.
  if(mode==='plain')assert.deepEqual(frames.filter(f=>f.audio).map(f=>f.text),['Jeg lærer norsk.']);
  free();const result=await pending;await stream.result(result);
  assert.equal(result.messages.at(-1).text,saved,mode);
  assert.deepEqual(frames.filter(f=>f.audio).map(f=>f.text),spoken,mode);
  assert.equal(frames.filter(f=>f.type==='text').at(-1).text,result.messages.at(-1).text,mode);
 }
});
test('a turn begun before its reservation shows and spends nothing until admitted, and is dropped when refused, changed or already saved',async()=>{
 const {createAiEvaluatorForRequest}=require('./conversation-v2/aiIntegration.mjs');
 const scenario=freeConversations.find(s=>s.learningLanguage==='nb');
 for(const mode of ['admitted','busy','changed','replay','off']){
  const {res,frames}=destination(),stream=createTurnStream(res,audio,false,Date.now()-5);
  const order=[];let admit,aborted=0,calls=0;
  const ownerId=randomUUID(),id=randomUUID(),memory=createMemoryRepository();
  const repository={...memory,commitReleasesLease:true,
   reserve:()=>new Promise((ok,no)=>{admit=async()=>{
    order.push('reserved');const snapshot=await memory.read(id);
    if(mode==='busy')return no(Object.assign(new Error('SESSION_BUSY'),{code:'SESSION_BUSY'}));
    if(mode==='changed')snapshot.memory={notes:[],level:'A1',levelUpdatedAt:1};
    ok(mode==='replay'?{replay:true,snapshot}:{token:'t',snapshot});};
    if(mode==='off')admit();}),
   commit:(session,owner,revision,next)=>memory.compareAndSwap(session,revision,next),release:async()=>{}};
  const svc=createConversationService({enabled:true,catalog:[scenario],repository,earlyEvaluation:mode!=='off',
   evaluate:createAiEvaluatorForRequest({enabled:true,getSettings:()=>({model:'offline'}),recordUsage:async()=>({recorded:true}),
    consumeQuota:async()=>{order.push('quota');},
    getClient:()=>({chat:{completions:{create:async function*(request,options){
     order.push('model');const first=++calls===1;
     yield {choices:[{delta:{content:'{"reply":"Jeg lærer norsk. Hva'}}]};
     await tick();await tick();
     if(first&&mode!=='off'){order.push('shown:'+frames.length);admit();await tick();await tick();await tick();}
     if(options.signal.aborted){aborted++;throw new Error('aborted');}
     yield {choices:[{delta:{content:' med deg?","coach":null,"languageNotes":[],"remember":[],"levelNote":""}'},finish_reason:'stop'}]};
    }}}})})({userId:ownerId})});
  await svc.start({ownerId,sessionId:id,mode:'free',supportLanguage:'ro',scenarioId:scenario.id,scenarioVersion:scenario.version,variantId:scenario.variants[0].id});
  const command={type:'turn',source:'voice',commandId:randomUUID(),expectedRevision:0,text:'Jeg heter Liv. Hva slags språk lærer du?'};
  const sent=svc.dispatch(id,ownerId,command,undefined,stream);
  if(mode==='busy'){
   await assert.rejects(sent,{code:'SESSION_BUSY'});
   assert.deepEqual(order,['model','shown:0','reserved']);assert.equal(aborted,1);assert.equal(frames.length,0);
  }else if(mode==='replay'){
   await sent;
   assert.deepEqual(order,['model','shown:0','reserved']);assert.equal(aborted,1);assert.equal(frames.length,0);
  }else if(mode==='changed'){
   const view=await sent;
   // Stopped, then evaluated again on the session the reservation returned.
   assert.deepEqual(order,['model','shown:0','reserved','quota','model']);assert.equal(aborted,1);
   await stream.result(view);assert.deepEqual(frames.filter(f=>f.audio).map(f=>f.text),['Jeg lærer norsk.','Hva med deg?']);
  }else if(mode==='admitted'){
   const view=await sent;
   assert.deepEqual(order,['model','shown:0','reserved','quota']);assert.equal(aborted,0);assert.equal(calls,1);
   await stream.result(view);assert.deepEqual(frames.filter(f=>f.audio).map(f=>f.text),['Jeg lærer norsk.','Hva med deg?']);
  }else{
   await sent;
   assert.deepEqual(order,['reserved','quota','model']);
  }
 }
});
test('opening a conversation warms the reply model once per quiet spell, with no learner text, and only when switched on',async()=>{
 const {createAiEvaluatorForRequest}=require('./conversation-v2/aiIntegration.mjs');
 for(const on of [true,false]){
  const requests=[],timings=[];
  const factory=createAiEvaluatorForRequest({enabled:true,getSettings:()=>({model:'slow',streamModel:'quick',leadField:true,warmOnOpen:on}),
   consumeQuota:async()=>{},recordUsage:async()=>({recorded:true}),onTiming:event=>timings.push(event),
   getClient:()=>({chat:{completions:{create:async(request,options)=>{requests.push({request,options});return {choices:[]};}}}})});
  assert.equal(factory.warm(),on);
  assert.equal(factory.warm(),false);
  await tick();await tick();
  assert.equal(requests.length,on?1:0);
  if(!on)continue;
  const {request,options}=requests[0];
  assert.equal(request.model,'quick');assert.equal(request.max_completion_tokens,1);assert.equal(request.store,false);
  assert.equal(request.response_format.json_schema.name,'conversation_v2_free_lead');
  assert.deepEqual(request.messages.map(m=>m.content),['Reply in JSON.','Hei']);
  assert.equal(options.maxRetries,0);
  assert.deepEqual(timings.map(t=>[t.stage,t.success]),[['conversation_v2_warm',true]]);
 }
 // A failing provider is reported and never thrown.
 const timings=[];
 const failing=createAiEvaluatorForRequest({enabled:true,getSettings:()=>({model:'m',warmOnOpen:true}),consumeQuota:async()=>{},recordUsage:async()=>({}),
  onTiming:event=>timings.push(event),getClient:()=>({chat:{completions:{create:async()=>{throw new Error('down');}}}})});
 assert.equal(failing.warm(),true);await tick();await tick();
 assert.deepEqual(timings.map(t=>t.success),[false]);
});
test('a conversation that the link has read warms the model with the very instructions its first turn sends',async()=>{
 const {createAiEvaluatorForRequest}=require('./conversation-v2/aiIntegration.mjs');
 const {createSession}=require('./conversation-v2/engine.mjs');
 const scenario=freeConversations.find(s=>s.learningLanguage==='nb');
 const session=createSession({scenario,ownerId:randomUUID(),sessionId:randomUUID(),supportLanguage:'ro',mode:'free',variantId:scenario.variants[0].id,now:Date.now()});
 const requests=[],timings=[];
 const factory=createAiEvaluatorForRequest({enabled:true,getSettings:()=>({model:'slow',streamModel:'quick',leadField:true,warmOnOpen:true,streamTier:'priority'}),
  consumeQuota:async()=>{},recordUsage:async()=>({recorded:true}),onTiming:event=>timings.push(event),
  getClient:()=>({chat:{completions:{create:async request=>{requests.push(request);return {choices:[]};}}}})});
 // The quiet-spell limit of the general warming does not hold back a conversation's own.
 assert.equal(factory.warm(),true);
 assert.equal(factory.warm({scenario,session}),true);
 await tick();await tick();await tick();
 assert.equal(requests.length,2);
 const warm=requests[1];
 assert.equal(warm.model,'quick');assert.equal(warm.max_completion_tokens,1);assert.equal(warm.service_tier,'priority');
 assert.equal(warm.response_format.json_schema.name,'conversation_v2_free_lead');
 assert.equal(warm.messages[1].content,'{"transcript":[]}');
 assert.deepEqual(timings.map(t=>[t.stage,!!t.session,t.success]),[['conversation_v2_warm',false,true],['conversation_v2_warm',true,true]]);
 // The first turn's own request begins with exactly the same instructions and format.
 const {res}=destination(),stream=createTurnStream(res,audio);
 let turn;
 const h=harness(scenario,function(request){
  turn??=request;
  return (async function*(){yield {choices:[{delta:{content:'{"lead":"Det høres fint ut.","reply":"Hva heter du?","coach":null,"languageNotes":[],"remember":[],"levelNote":""}'},finish_reason:'stop'}]};})();
 },{leadField:true,streamModel:'quick'});
 await h.start();await h.send(stream);
 assert.equal(turn.model,'quick');
 assert.equal(turn.messages[0].content,warm.messages[0].content);
 assert.deepEqual(turn.response_format,warm.response_format);
 assert.ok(warm.messages[0].content.length>2000);
});
test('an opening written by a separate small call is spoken first when it is ready first, and the reply continues it',async()=>{
 const scenario=freeConversations.find(s=>s.learningLanguage==='nb');
 const rest='"coach":null,"languageNotes":[],"remember":[],"levelNote":""}';
 for(const [mode,opening,spoken,saved] of [
  ['small first','Så koselig!',['Så koselig!','Hva heter hunden?'],'Så koselig! Hva heter hunden?'],
  ['reply first','Så koselig!',['Det høres fint ut.','Hva heter hunden?'],'Det høres fint ut. Hva heter hunden?'],
  ['refused','Hva heter den?',['Det høres fint ut.','Hva heter hunden?'],'Det høres fint ut. Hva heter hunden?'],
  ['silent','',['Det høres fint ut.','Hva heter hunden?'],'Det høres fint ut. Hva heter hunden?'],
 ]){
  const {res,frames}=destination(),stream=createTurnStream(res,audio);
  const requests=[];let free;const wait=new Promise(ok=>{free=ok;});
  const h=harness(scenario,function(r){
   requests.push(r);
   if(r.response_format.json_schema.name==='conversation_v2_opening')return (async()=>{
    if(mode==='reply first')await wait;
    return {choices:[{finish_reason:'stop',message:{content:JSON.stringify({lead:opening})}}]};})();
   return (async function*(){
    if(mode!=='reply first'){await tick();await tick();await tick();}
    yield {choices:[{delta:{content:'{"lead":"Det høres fint ut.",'}}]};
    await tick();
    yield {choices:[{delta:{content:'"reply":"Hva heter hunden?",'+rest},finish_reason:'stop'}]};
   })();
  },{leadField:true,leadModel:'tiny'});
  await h.start();const pending=h.send(stream);
  const result=await pending;free();await stream.result(result);
  const small=requests.find(r=>r.response_format.json_schema.name==='conversation_v2_opening');
  assert.equal(small.model,'tiny',mode);assert.equal(small.max_completion_tokens,40,mode);
  assert.equal(small.messages.at(-1).content,h.command.text,mode);
  assert.deepEqual(frames.filter(f=>f.audio).map(f=>f.text),spoken,mode);
  assert.equal(result.messages.at(-1).text,saved,mode);
  assert.equal(frames.filter(f=>f.type==='text').at(-1).text,saved,mode);
 }
 // Without a model named for it, no separate call is made.
 const {res}=destination(),stream=createTurnStream(res,audio);const names=[];
 const h=harness(scenario,async function*(r){names.push(r.response_format.json_schema.name);
  yield {choices:[{delta:{content:'{"lead":"Så fint!","reply":"Hva liker du?",'+rest},finish_reason:'stop'}]};},{leadField:true});
 await h.start();await stream.result(await h.send(stream));
 assert.deepEqual(names,['conversation_v2_free_lead']);
});
test('a live turn sends each sentence in parts as the voice makes them, in order, and falls back when the voice gives nothing',async()=>{
 const {res,frames}=destination();
 const speeches=[];
 const open=({onChunk})=>{
  const speech={pushed:[],onChunk,push(text){this.pushed.push(text);},cancel(){this.cancelled=true;},
   finish(text){this.text=this.pushed.join('')+text;return new Promise((ok,no)=>{this.ok=ok;this.no=no;});}};
  speeches.push(speech);return speech;
 };
 open.rate=24000;
 let prepared=0;
 const stream=createTurnStream(res,audio,false,Date.now()-5,()=>{},open,true,()=>{prepared++;});
 assert.equal(prepared,1);
 // The first sentence is handed to the voice while it is still being written.
 stream.anticipate('nb','Det høres veldig ');
 assert.equal(speeches.length,1);assert.deepEqual(speeches[0].pushed,['Det høres veldig ']);
 speeches[0].onChunk(Buffer.from('a1'));
 await tick();
 // Nothing is heard before the sentence itself is known.
 assert.equal(frames.filter(f=>f.type==='pcm').length,0);
 stream.start('nb','Det høres veldig fint ut.');
 await tick();
 assert.equal(speeches[0].text,'Det høres veldig fint ut.');
 let pcm=frames.filter(f=>f.type==='pcm');
 assert.equal(pcm.length,1);assert.equal(pcm[0].text,'Det høres veldig fint ut.');assert.equal(pcm[0].rate,24000);
 assert.equal(Buffer.from(pcm[0].data,'base64').toString(),'a1');assert.ok(Number.isInteger(pcm[0].timing.voice));
 // The second sentence's audio arrives early and waits for the first to end.
 stream.more('nb','Hva liker du?');
 assert.equal(speeches.length,2);assert.equal(speeches[1].text,'Hva liker du?');
 speeches[1].onChunk(Buffer.from('b1'));speeches[0].onChunk(Buffer.from('a2'));
 await tick();
 assert.deepEqual(frames.filter(f=>f.type==='pcm').map(f=>Buffer.from(f.data,'base64').toString()),['a1','a2']);
 speeches[0].ok({streamed:4});await tick();await tick();
 speeches[1].onChunk(Buffer.from('b2'));speeches[1].ok({streamed:4});await tick();await tick();
 // A third sentence the voice fails on before any sound is rendered the usual way.
 stream.more('nb','Fortell mer.');
 speeches[2].no(new Error('down'));
 await stream.result({revision:1});
 const order=frames.filter(f=>['pcm','pcm-end','audio'].includes(f.type)).map(f=>f.type==='pcm'?Buffer.from(f.data,'base64').toString():f.type+':'+f.text);
 assert.deepEqual(order,['a1','a2','pcm-end:Det høres veldig fint ut.','b1','b2','pcm-end:Hva liker du?','audio:Fortell mer.']);
 assert.equal(frames.filter(f=>f.type==='pcm'&&f.text).length,2);
 assert.equal(frames.filter(f=>f.timing).length,1);
 assert.equal(frames.at(-1).type,'result');
 // Without the app asking for it, nothing changes: whole files as before.
 const plain=destination(),old=createTurnStream(plain.res,audio,false,Date.now(),()=>{},open,false,()=>{throw new Error('unused');});
 old.start('nb','Hei.');await old.result({revision:1});
 assert.deepEqual(plain.frames.filter(f=>f.type==='pcm'),[]);assert.equal(plain.frames.filter(f=>f.audio).length,1);
});
