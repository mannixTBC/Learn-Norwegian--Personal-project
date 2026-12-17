const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const express=require('express');
const owner=randomUUID(),other=randomUUID();
test('Live reconciles cancellation before and during reserve and bills calls already connected',async()=>{
 const {createConversationRouter}=await import('./conversation-v2/router.mjs');
 const {freeConversations}=await import('./conversation-v2/freeCatalog.mjs');
 const {createConversationService,createMemoryRepository}=await import('./conversation-v2/service.mjs');
 const catalog=freeConversations,svc=createConversationService({enabled:true,repository:createMemoryRepository(),catalog});
 const scenario=catalog[0],routes={},rows=new Map(),issued=[],trials=new Set();
 const router={use(){},get(){},post(path,fn){routes[path]=fn;},delete(){}};
 const entered=Promise.withResolvers(),resume=Promise.withResolvers();
 let blocked;
 const issue=Object.assign(async(_req,s,_def,_seconds,confirm)=>{
  await confirm();issued.push(s.id);return {transport:'realtime-server',sdp:'v=0\r\n'};
 },{serverNegotiated:true,end:async()=>{}});
 createConversationRouter({enabled:true,express:{Router:()=>router,json:()=>()=>{}},requireAuth(){},catalog,
  serviceForRequest:()=>svc,issueLiveToken:issue,
  access:{consume:async(_req,_key,id)=>{trials.add(id);return {allowed:true,reason:'trial'};},release:async(_req,_key,id)=>trials.delete(id)},
  async meterVoice(_req,id,action){
   if(action==='reserve'){
    if(id===blocked){entered.resolve();await resume.promise;}
    rows.set(id,{maxSeconds:180,durationSeconds:null});
   }
   const row=rows.get(id);
   if(!row)return {missing:true};
   if(action==='connect')row.connected=true;
   if(action==='cancel'&&!row.connected&&row.durationSeconds===null){
    row.durationSeconds=0;return {...row,releaseTrial:true};
   }
   if(action==='finish'&&row.durationSeconds===null)row.durationSeconds=17;
   return {...row};
  }});
 const open=async()=> (await svc.start({sessionId:randomUUID(),ownerId:owner,scenarioId:scenario.id,
  scenarioVersion:scenario.version,supportLanguage:'ro',mode:'live',variantId:'reference'})).id;
 const post=(id,action)=>routes['/sessions/:id/live-'+(action?'usage':'token')](
  {params:{id},userId:owner,body:action?{action}:{expectedRevision:0,sdp:'v=0\r\n'}},
  {json:value=>value},err=>{throw err});
 const early=await open();
 await post(early,'cancel');await post(early,'cancel');
 await assert.rejects(post(early),{code:'INVALID_LIVE_STATE'});
 assert.equal(rows.size,0);
 blocked=await open();
 const pending=post(blocked);
 await entered.promise;
 await post(blocked,'cancel');resume.resolve();
 await assert.rejects(pending,{code:'INVALID_LIVE_STATE'});
 assert.equal(rows.get(blocked).durationSeconds,0);
 assert.deepEqual(issued,[]);
 const lost=await open();await post(lost);await post(lost,'cancel');await post(lost,'cancel');
 assert.equal(rows.get(lost).durationSeconds,0);assert.equal(trials.size,0);
 const connected=await open();await post(connected);await post(connected,'connect');await post(connected,'cancel');
 assert.equal(rows.get(connected).durationSeconds,17);
 assert.deepEqual([...trials],[connected]);
});
test('negotiation consumes exactly the reserved seconds and settlement waits for provider hangup',async t=>{
 const {createConversationRouter}=await import('./conversation-v2/router.mjs');
 const {createLiveTokenIssuer}=await import('./conversation-v2/live.mjs');
 const {freeConversations}=await import('./conversation-v2/freeCatalog.mjs');
 const {createConversationService,createMemoryRepository}=await import('./conversation-v2/service.mjs');
 const scenario=freeConversations[0],service=createConversationService({enabled:true,repository:createMemoryRepository(),catalog:freeConversations});
 const sessionId=randomUUID();
 const session=await service.start({sessionId,ownerId:owner,scenarioId:scenario.id,scenarioVersion:scenario.version,supportLanguage:'ro',mode:'live',variantId:'reference',memory:{disabled:true,level:'',notes:[]}});
 assert.equal(session.memory.disabled,true);
 const events=[];let saved,wait,hangupOK=false;
 const deadlines={
  async save(id,time,user,key){saved={call_id:id,user,key};},
  async lookup(user,key){return saved?.user===user&&saved.key===key?saved:null;},
  async remove(){saved=null;},
 };
 const issueLiveToken=createLiveTokenIssuer({enabled:true,getApiKey:()=> 'local-test',consumeQuota:async()=>events.push('quota'),deadlines,
  schedule:(_,ms)=>{wait=ms;},fetcher:async url=>{
   if(url.endsWith('/hangup')){events.push('hangup');return {ok:hangupOK};}
   return new Response('v=0\r\no=answer',{headers:{Location:'/v1/realtime/calls/rtc_test'}});
  }});
 const app=express();
 app.use(createConversationRouter({express,enabled:true,requireAuth:(req,res,next)=>{req.userId=owner;next();},catalog:freeConversations,
  serviceForRequest:()=>service,issueLiveToken,access:{consume:async()=>({allowed:true,reason:'premium'})},
  meterVoice:async(req,id,action)=>{events.push(action);return {maxSeconds:42,durationSeconds:null};}}));
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 t.after(()=>server.close());
 const post=(route,body)=>fetch('http://127.0.0.1:'+server.address().port+'/sessions/'+session.id+'/'+route,
  {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const probe=await post('live-token',{expectedRevision:0,transport:'livekit'});
 assert.deepEqual(await probe.json(),{transport:'realtime-server'});assert.deepEqual(events,[]);
 const result=await post('live-token',{expectedRevision:0,sdp:'v=0\r\no=offer'});
 const answer=await result.json();
 assert.equal(answer.maxSeconds,42);assert.equal(answer.value,undefined);
 assert.ok(wait<=42000&&wait>39000);
 await issueLiveToken.end(other,sessionId);
 assert.deepEqual(events,['reserve','quota','feedback']);
 assert.equal((await post('live-usage',{action:'finish'})).ok,false);
 assert.ok(saved);assert.ok(!events.includes('finish'));
 hangupOK=true;
 assert.equal((await post('live-usage',{action:'finish'})).ok,true);
 assert.equal(saved,null);assert.deepEqual(events.slice(-2),['hangup','finish']);
});

test('a streamed turn reads its session while the account is checked, and only for the confirmed owner',async()=>{
 const express=require('express');
 const {mountConversationV2}=await import('./conversation-v2/mount.mjs');
 const {freeConversations}=await import('./conversation-v2/freeCatalog.mjs');
 const owner='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222',id='33333333-3333-4333-8333-333333333333';
 for(const scenario of [{claimed:owner,stream:true,reads:[owner]},{claimed:other,stream:true,reads:[other,owner]},
   {claimed:null,stream:true,reads:[owner]},{claimed:owner,stream:false,reads:[owner]}]){
  const events=[];
  const client={rpc:(name,args)=>{events.push(args.p_operation+':'+args.p_owner);return Promise.resolve({data:null,error:null});}};
  const app=express();
  mountConversationV2(app,{enabled:true,express,client,catalog:freeConversations,verifiedOwner:async()=>scenario.claimed,
   requireAuth:(req,res,next)=>setTimeout(()=>{events.push('auth');req.userId=owner;next();},30)});
  const server=app.listen(0);await new Promise(r=>server.once('listening',r));
  try{
   const response=await fetch(`http://127.0.0.1:${server.address().port}/api/conversations/v2/sessions/${id}/turns`,{method:'POST',
    headers:{'Content-Type':'application/json',...(scenario.stream?{Accept:'text/event-stream','X-NordLingo-Turn-Stream':'1'}:{})},
    body:JSON.stringify({commandId:'c1',expectedRevision:0,text:'Hei',source:'text'})});
   // The session does not exist: the turn is refused the same way with or without the early read.
   assert.equal(response.status,404);await response.text();
   assert.deepEqual(events.filter(e=>e.startsWith('read:')),scenario.reads.map(o=>'read:'+o));
   // Only a streamed turn with a locally proven identity reads before the account check ends.
   assert.equal(events[0]==='read:'+scenario.claimed,scenario.stream&&!!scenario.claimed);
  }finally{await new Promise(r=>server.close(r));}
 }
});
