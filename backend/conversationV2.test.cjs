const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {mount,createLiveQuota}=require('./conversationV2');
test('live quota releases the text lease on success and failure without recording audio as text',async()=>{
 for(const fail of [false,true]){
  const events=[],req={};const quota=createLiveQuota(async value=>{assert.equal(value,req);events.push('reserve');if(fail)throw Error('denied');},async(value,usage)=>{assert.equal(value,req);assert.equal(usage,null);events.push('release');});
  if(fail)await assert.rejects(quota(req),/denied/);else await quota(req);
  assert.deepEqual(events,['reserve','release']);
 }
});
test('production mount exposes only the V2 catalog, requires auth and bounds session creation',async()=>{
 process.env.CONVERSATION_V2_ENABLED='true';process.env.VITE_SUPABASE_URL='https://example.supabase.co';process.env.SUPABASE_SERVICE_ROLE_KEY='test-server-key';
 const app=express();let cleanup=0,voiceCleanup=0;
 const client={rpc:(name,args)=>{
   assert.equal(name,'nl_purge_expired_voice_sessions');assert.deepEqual(args,{});
   return {abortSignal:async()=>{voiceCleanup++;return {error:null};}};
 },from:table=>{assert.equal(table,'nl_conversation_v2_sessions');return {delete:()=>({lt:(column,cutoff)=>{assert.equal(column,'expires_at');assert.ok(Date.parse(cutoff)<Date.now()-29*86400000);return {abortSignal:async()=>{cleanup++;return {error:null};}};}})};}};
 const authenticate=(req,res,next)=>{if(!req.headers.authorization)return res.status(401).json({code:'AUTH_REQUIRED'});req.userId='11111111-1111-4111-8111-111111111111';next();};
 assert.equal(mount(app,express,{client,authenticate}),true);
 const server=app.listen(0);await new Promise(r=>server.once('listening',r));const url=`http://127.0.0.1:${server.address().port}/api/conversations/v2`;
 try{
  assert.equal((await fetch(url+'/catalog?supportLanguage=ro')).status,401);
  const response=await fetch(url+'/catalog?supportLanguage=ro',{headers:{Authorization:'test'}});assert.equal(response.status,200);
  const catalog=await response.json();assert.equal(catalog.scenarios.length,247);assert.equal(catalog.scenarios.filter(s=>s.kind==='free').length,6);
  // Every practical family is published with a reference variant and at least one harder one.
  const practical=catalog.scenarios.filter(s=>s.kind==='scenario'&&s.id.startsWith('practice-'));
  for(const id of new Set(practical.map(s=>s.id)))assert.ok(practical.filter(s=>s.id===id).length>=2,id);
  const updated=catalog.scenarios.find(s=>s.version>1);assert.ok(updated);
  assert.ok(catalog.scenarios.filter(s=>s.id===updated.id).every(s=>s.version===updated.version));
  // A session started on the replaced version can still resolve its definition.
  const previous=await fetch(url+`/catalog?supportLanguage=ro&scenarioId=${updated.id}&scenarioVersion=${updated.version-1}`,{headers:{Authorization:'test'}});
  assert.equal(previous.status,200);const pinned=await previous.json();assert.ok(pinned.scenarios.length>=1);assert.ok(pinned.scenarios.every(s=>s.version===updated.version-1));
  // One level on request; an unknown level is rejected.
  const one=await (await fetch(url+'/catalog?supportLanguage=ro&level=B1',{headers:{Authorization:'test'}})).json();
  assert.ok(one.scenarios.length>0&&one.scenarios.length<catalog.scenarios.length&&one.scenarios.every(s=>s.level==='B1'));
  assert.equal((await fetch(url+'/catalog?supportLanguage=ro&level=Z9',{headers:{Authorization:'test'}})).status,400);
  assert.equal((await fetch(url+'/catalog?supportLanguage=ro&scenarioVersion=wrong',{headers:{Authorization:'test'}})).status,400);
  assert.ok(!JSON.stringify(catalog).includes('35 NOK'));
  const {learningLanguages,supportLanguages,supportedPair}=await import('./conversation-v2/languages.mjs');
  for(const learning of Object.keys(learningLanguages))for(const support of Object.keys(supportLanguages)){
   if(!supportedPair(learning,support))continue;
   const result=await fetch(url+`/catalog?learningLanguage=${learning}&supportLanguage=${support}`,{headers:{Authorization:'test'}});
   assert.equal(result.status,200);const rows=(await result.json()).scenarios;
   for(const level of ['A1','A2','B1','B2','C1','C2']){
    const practical=rows.filter(s=>s.kind==='scenario'&&s.level===level);
    assert.ok(new Set(practical.map(s=>s.familyId)).size>=13,`${learning}:${support}/${level}`);
    assert.ok(practical.every(s=>s.learningLanguage===learning&&s.supportLanguage===support));
   }
  }
  for(let i=0;i<11;i++){
   const result=await fetch(url+'/sessions',{method:'POST',headers:{Authorization:'test','Content-Type':'application/json'},body:'{}'});
   assert.equal(result.status,i===10?429:400);
  }
  assert.equal(cleanup,1);assert.equal(voiceCleanup,1);
 }finally{await new Promise(r=>server.close(r));}
});
async function trialHarness({checkReason='available',consumeReason='trial',failure}={}){
 const {createConversationRouter}=await import('./conversation-v2/router.mjs');
 const {createConversationService,createMemoryRepository}=await import('./conversation-v2/service.mjs');
 const {ConversationError}=await import('./conversation-v2/contract.mjs');
 const {freeConversations}=await import('./conversation-v2/freeCatalog.mjs');
 const {practicalConversations}=await import('./conversation-v2/practicalCatalog.mjs');
 const {levelCheckConversations}=await import('./conversation-v2/levelChecks.mjs');
 const pick=list=>list.find(s=>s.learningLanguage==='nb'&&Object.hasOwn(s.locales,'ro'));
 const practical=pick(practicalConversations),free=pick(freeConversations),levelCheck=pick(levelCheckConversations);
 const catalog=[practical,free,levelCheck];
 const calls=[],reasons={check:checkReason,consume:consumeReason},tokens=[];
 const decide=name=>async(req,feature,id)=>{
  calls.push([name,feature,id]);
  if(failure)throw failure;
  return {allowed:reasons[name]!=='used',reason:reasons[name]};
 };
 const access={check:decide('check'),consume:decide('consume'),release:async(req,feature,id)=>{calls.push(['release',feature,id]);}};
 const repository=createMemoryRepository();
 const evaluate=async()=>{calls.push(['evaluate']);throw new ConversationError('AI_PROVIDER_UNAVAILABLE');};
 const router=createConversationRouter({express,enabled:true,catalog,access,
  requireAuth:(req,res,next)=>{req.userId='22222222-2222-4222-8222-222222222222';next();},
  issueLiveToken:async()=>{tokens.push(1);return {value:'live-token',expiresAt:1};},
  serviceForRequest:()=>createConversationService({enabled:true,repository,catalog,evaluate})});
 const app=express();app.use('/v2',router);
 const server=app.listen(0);await new Promise(r=>server.once('listening',r));
 const base=`http://127.0.0.1:${server.address().port}/v2`;
 const post=async(path,body)=>{const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:r.status,body:await r.json()};};
 const sessionBody=(definition,mode)=>({scenarioId:definition.id,scenarioVersion:definition.version,supportLanguage:'ro',mode,variantId:definition.variants[0].id});
 // Creates a session as an account whose trial is still available, then clears the call log.
 const start=async(definition,mode)=>{
  const saved={...reasons},savedFailure=failure;reasons.check='available';failure=undefined;
  const r=await post('/sessions',sessionBody(definition,mode));
  Object.assign(reasons,saved);failure=savedFailure;calls.length=0;assert.equal(r.status,201);return r.body;
 };
 return {calls,reasons,tokens,post,start,sessionBody,practical,free,levelCheck,close:()=>new Promise(r=>server.close(r))};
}
const turn=(session,commandId)=>({commandId,expectedRevision:session.revision,text:'Hei',source:'text'});
test('V2 session creation only checks the trial and never consumes it',async()=>{
 const h=await trialHarness({checkReason:'used'});
 try{
  const denied=await h.post('/sessions',h.sessionBody(h.practical,'scenario'));
  assert.equal(denied.status,402);assert.equal(denied.body.code,'PREMIUM_REQUIRED');assert.equal(denied.body.feature,'situation');
  assert.deepEqual(h.calls.map(c=>c.slice(0,2)),[['check','situation']]);
  h.reasons.check='available';h.calls.length=0;
  const created=await h.post('/sessions',h.sessionBody(h.practical,'scenario'));
  assert.equal(created.status,201);
  assert.deepEqual(h.calls.map(c=>c.slice(0,2)),[['check','situation']]);
  h.reasons.check='used';h.calls.length=0;
  const free=await h.post('/sessions',h.sessionBody(h.free,'free'));
  assert.equal(free.status,402);assert.equal(free.body.feature,'free_dialog');
  h.calls.length=0;
  const level=await h.post('/sessions',h.sessionBody(h.levelCheck,'scenario'));
  assert.equal(level.status,201);assert.deepEqual(h.calls,[]);
  const live=await h.post('/sessions',h.sessionBody(h.free,'live'));
  assert.equal(live.status,201);assert.deepEqual(h.calls,[]);
 }finally{await h.close();}
});
test('featureFor maps modes to trial features and exempts level checks and Live',async()=>{
 const {featureFor}=await import('./conversation-v2/router.mjs');
 assert.equal(featureFor({mode:'scenario'},{}),'situation');
 assert.equal(featureFor({mode:'guided'},{}),'situation');
 assert.equal(featureFor({mode:'free'},{kind:'free'}),'free_dialog');
 assert.equal(featureFor({mode:'live'},{kind:'free'}),null);
 assert.equal(featureFor({mode:'scenario'},{levelCheck:true}),null);
});
test('a free dialogue turn consumes the trial before the evaluator and refunds a failed first turn',async()=>{
 const h=await trialHarness({consumeReason:'trial'});
 try{
  const session=await h.start(h.free,'free');
  const failed=await h.post(`/sessions/${session.id}/turns`,turn(session,'33333333-3333-4333-8333-333333333333'));
  assert.equal(failed.status,503);assert.equal(failed.body.code,'AI_PROVIDER_UNAVAILABLE');
  assert.deepEqual(h.calls,[['consume','free_dialog',session.id],['evaluate'],['release','free_dialog',session.id]]);
  h.reasons.consume='resume';h.calls.length=0;
  const again=await h.post(`/sessions/${session.id}/turns`,turn(session,'44444444-4444-4444-8444-444444444444'));
  assert.equal(again.status,503);assert.equal(again.body.code,'AI_PROVIDER_UNAVAILABLE');
  assert.deepEqual(h.calls,[['consume','free_dialog',session.id],['evaluate']]);
  h.reasons.consume='used';h.calls.length=0;
  const denied=await h.post(`/sessions/${session.id}/turns`,turn(session,'55555555-5555-4555-8555-555555555555'));
  assert.equal(denied.status,402);assert.equal(denied.body.code,'PREMIUM_REQUIRED');assert.equal(denied.body.feature,'free_dialog');
  assert.deepEqual(h.calls,[['consume','free_dialog',session.id]]);
 }finally{await h.close();}
});
test('help and finish on a situation check the trial',async()=>{
 const h=await trialHarness({checkReason:'used'});
 try{
  const session=await h.start(h.practical,'scenario');
  const help=await h.post(`/sessions/${session.id}/help`,{commandId:'66666666-6666-4666-8666-666666666666',expectedRevision:session.revision,kind:'hint'});
  assert.equal(help.status,402);assert.equal(help.body.feature,'situation');
  const finish=await h.post(`/sessions/${session.id}/finish`,{commandId:'77777777-7777-4777-8777-777777777777',expectedRevision:session.revision});
  assert.equal(finish.status,402);assert.equal(finish.body.feature,'situation');
  assert.deepEqual(h.calls,[['check','situation',session.id],['check','situation',session.id]]);
  h.reasons.check='resume';h.calls.length=0;
  const allowed=await h.post(`/sessions/${session.id}/help`,{commandId:'88888888-8888-4888-8888-888888888888',expectedRevision:session.revision,kind:'hint'});
  assert.equal(allowed.status,200);assert.deepEqual(h.calls,[['check','situation',session.id]]);
 }finally{await h.close();}
});
test('example help calls the AI, so it consumes the trial like a turn',async()=>{
 const h=await trialHarness({checkReason:'available',consumeReason:'trial'});
 try{
  const session=await h.start(h.practical,'scenario');
  const example=kind=>({commandId:require('node:crypto').randomUUID(),expectedRevision:session.revision,kind});
  const failed=await h.post(`/sessions/${session.id}/help`,example('example'));
  assert.equal(failed.status,503);assert.equal(failed.body.code,'AI_PROVIDER_UNAVAILABLE');
  assert.deepEqual(h.calls,[['consume','situation',session.id],['evaluate'],['release','situation',session.id]]);
  h.reasons.consume='used';h.calls.length=0;
  const denied=await h.post(`/sessions/${session.id}/help`,example('example'));
  assert.equal(denied.status,402);assert.equal(denied.body.code,'PREMIUM_REQUIRED');assert.equal(denied.body.feature,'situation');
  assert.deepEqual(h.calls,[['consume','situation',session.id]]);
  h.calls.length=0;
  const hint=await h.post(`/sessions/${session.id}/help`,example('hint'));
  assert.equal(hint.status,200);assert.deepEqual(h.calls,[['check','situation',session.id]]);
 }finally{await h.close();}
});
test('the production mount passes access through to the V2 router',async()=>{
 process.env.CONVERSATION_V2_ENABLED='true';process.env.VITE_SUPABASE_URL='https://example.supabase.co';process.env.SUPABASE_SERVICE_ROLE_KEY='test-server-key';
 const {practicalConversations}=await import('./conversation-v2/practicalCatalog.mjs');
 const practical=practicalConversations.find(s=>s.learningLanguage==='nb'&&Object.hasOwn(s.locales,'ro'));
 const calls=[];
 const access={check:async(req,feature)=>{calls.push(['check',feature]);return {allowed:false,reason:'used'};},
  consume:async()=>{throw Error('Unexpected consume');},release:async()=>{}};
 const client={rpc:name=>{
   assert.equal(name,'nl_purge_expired_voice_sessions');
   return {abortSignal:async()=>({error:null})};
 },from:()=>({delete:()=>({lt:()=>({abortSignal:async()=>({error:null})})})})};
 const authenticate=(req,res,next)=>{req.userId='11111111-1111-4111-8111-111111111111';next();};
 const app=express();assert.equal(mount(app,express,{client,authenticate,access}),true);
 const server=app.listen(0);await new Promise(r=>server.once('listening',r));
 try{
  const r=await fetch(`http://127.0.0.1:${server.address().port}/api/conversations/v2/sessions`,{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({scenarioId:practical.id,scenarioVersion:practical.version,supportLanguage:'ro',mode:'scenario',variantId:practical.variants[0].id})});
  assert.equal(r.status,402);assert.deepEqual({...(await r.json()),error:undefined},{code:'PREMIUM_REQUIRED',feature:'situation',error:undefined});
  assert.deepEqual(calls,[['check','situation']]);
 }finally{await new Promise(r=>server.close(r));}
});
test('live-token consumes the Live trial and limits a free call to three minutes',async()=>{
 for(const [reason,trial,maxSeconds] of [['trial',true,180],['retry',true,180],['premium',false,1200]]){
  const h=await trialHarness({consumeReason:reason});
  try{
   const session=await h.start(h.free,'live');
   const r=await h.post(`/sessions/${session.id}/live-token`,{expectedRevision:session.revision});
   assert.equal(r.status,200);assert.equal(r.body.value,'live-token');assert.equal(r.body.trial,trial);assert.equal(r.body.maxSeconds,maxSeconds);
   assert.deepEqual(h.calls,[['consume','live_trial',session.id]]);
  }finally{await h.close();}
 }
 const h=await trialHarness({consumeReason:'used'});
 try{
  const session=await h.start(h.free,'live');
  const r=await h.post(`/sessions/${session.id}/live-token`,{expectedRevision:session.revision});
  assert.equal(r.status,402);assert.equal(r.body.code,'PREMIUM_REQUIRED');assert.equal(r.body.feature,'live_trial');
  assert.equal(h.tokens.length,0);
  // The one-shot claim was not spent, so a later Premium account can still start this call.
  h.reasons.consume='premium';
  const retry=await h.post(`/sessions/${session.id}/live-token`,{expectedRevision:session.revision});
  assert.equal(retry.status,200);assert.equal(h.tokens.length,1);
 }finally{await h.close();}
});
test('an unreachable allowance store answers 503 ACCESS_UNAVAILABLE',async()=>{
 const {AccessUnavailableError}=require('./freeAccess');
 const h=await trialHarness({failure:new AccessUnavailableError()});
 try{
  const created=await h.post('/sessions',h.sessionBody(h.practical,'scenario'));
  assert.equal(created.status,503);assert.equal(created.body.code,'ACCESS_UNAVAILABLE');
  const session=await h.start(h.free,'free');
  const failed=await h.post(`/sessions/${session.id}/turns`,turn(session,'99999999-9999-4999-8999-999999999999'));
  assert.equal(failed.status,503);assert.equal(failed.body.code,'ACCESS_UNAVAILABLE');
  assert.ok(h.calls.every(c=>c[0]!=='evaluate'));
 }finally{await h.close();}
});
test('without access the V2 routes keep working as before',async()=>{
 const {createConversationRouter}=await import('./conversation-v2/router.mjs');
 const {createConversationService,createMemoryRepository}=await import('./conversation-v2/service.mjs');
 const {freeConversations}=await import('./conversation-v2/freeCatalog.mjs');
 const free=freeConversations.find(s=>s.learningLanguage==='nb'&&Object.hasOwn(s.locales,'ro'));
 const repository=createMemoryRepository();
 const router=createConversationRouter({express,enabled:true,catalog:[free],
  requireAuth:(req,res,next)=>{req.userId='22222222-2222-4222-8222-222222222222';next();},
  issueLiveToken:async()=>({value:'live-token',expiresAt:1}),
  serviceForRequest:()=>createConversationService({enabled:true,repository,catalog:[free]})});
 const app=express();app.use('/v2',router);
 const server=app.listen(0);await new Promise(r=>server.once('listening',r));
 const base=`http://127.0.0.1:${server.address().port}/v2`;
 try{
  const created=await fetch(base+'/sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({scenarioId:free.id,scenarioVersion:free.version,supportLanguage:'ro',mode:'live',variantId:free.variants[0].id})});
  assert.equal(created.status,201);const session=await created.json();
  const token=await fetch(base+`/sessions/${session.id}/live-token`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:session.revision})});
  assert.equal(token.status,200);assert.deepEqual(await token.json(),{value:'live-token',expiresAt:1});
 }finally{await new Promise(r=>server.close(r));}
});
