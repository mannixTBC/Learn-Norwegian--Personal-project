import {randomUUID} from 'node:crypto';
import {createTurnStream} from './turnStream.mjs';
import {check, text, ConversationError, publicScenario} from './contract.mjs';
import {validateCommand} from './engine.mjs';
import {supportedPair} from './languages.mjs';

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const statuses = {SESSION_NOT_FOUND:404, SESSION_EXPIRED:410, SESSION_EXISTS:409, SESSION_ENDED:409,
  SESSION_ACTIVE:409, REPORT_EXISTS:409, EMPTY_LEVEL_TEST:409, INVALID_REPORT:502,
  REVISION_CONFLICT:409, IDEMPOTENCY_CONFLICT:409, SESSION_BUSY:409, LEASE_LOST:409,
  V2_DISABLED:404, EVALUATOR_UNAVAILABLE:503, DATABASE_UNAVAILABLE:503, EVALUATION_TIMEOUT:504,
  SESSION_COMMAND_LIMIT:429,V2_QUOTA_EXCEEDED:429,V2_QUOTA_UNAVAILABLE:503,
  INVALID_AI_CONFIG:503,INVALID_EVALUATOR:502,
  AI_PROVIDER_UNAVAILABLE:503,AI_REFUSAL:502,INVALID_AI_OUTPUT:502,INVALID_AI_REPLY:502,
  INVALID_ASSESSMENT:502,INVALID_EVIDENCE:502,MISSING_EVIDENCE:502,MISSING_PRIOR_CONTEXT:502,INVALID_FEEDBACK:502,
  PREMIUM_REQUIRED:402,ACCESS_UNAVAILABLE:503};
// Codes raised by the free access module (not ConversationError) that reach the client as is.
const accessCodes = ['PREMIUM_REQUIRED','ACCESS_UNAVAILABLE'];
const premiumRequired = feature => Object.assign(new Error('Premium required'),{code:'PREMIUM_REQUIRED',feature});

// The one-time trial a session draws on. Level checks stay free; Live is gated at its token.
export function featureFor(session, definition) {
  if (definition?.levelCheck || session?.mode === 'live') return null;
  if (session?.mode === 'free') return 'free_dialog';
  return ['scenario','guided'].includes(session?.mode) ? 'situation' : null;
}

// Mount before the backend's broad JSON parser. No caller-supplied owner or evaluation.
export function createConversationRouter({express, enabled = false, requireAuth, serviceForRequest, catalog,forgetMemory,issueLiveToken,canSaveLiveTranscript,access,meterVoice,dialogueMinutes,refundQuota,readEarly,openSpeech}) {
  check(typeof requireAuth === 'function' && typeof serviceForRequest === 'function', 'INVALID_ROUTER_CONFIG');
  const router = express.Router();
  router.use((req,res,next) => {req.v2ReceivedAt=Date.now();next();});
  router.use((req,res,next) => {res.set('Cache-Control','no-store');
    if (!enabled) return res.status(404).json({code:'V2_DISABLED'}); next();});
  // A streamed turn may read its session while the account is checked. The
  // snapshot is used only once that check confirms the same owner.
  router.use((req,res,next) => {
    const id=req.method==='POST'&&req.get('X-NordLingo-Turn-Stream')==='1'&&/^\/sessions\/([^/]+)\/turns$/.exec(req.path)?.[1];
    if (readEarly && uuid(id)) {req.v2Early=Promise.resolve().then(()=>readEarly(req,id));req.v2Early.catch(()=>{});}
    next();
  });
  router.use(requireAuth);
  router.use((req,res,next) => {
    if (!uuid(req.userId)) return res.status(401).json({code:'AUTH_REQUIRED'});
    next();
  });
  router.use(express.json({limit:'16kb', strict:true}));
  const wrap = fn => async (req,res,next) => {try {await fn(req,res);} catch(error) {
    if(req.chatQuotaResult?.allowed && !req.chatQuotaRefunded && refundQuota){
      try{await refundQuota(req);}catch{console.warn('V2_QUOTA_REFUND_FAILED');}
    }
    next(error);
  }};
  const service = req => serviceForRequest(req);
  const sessionId = req => {check(uuid(req.params.id),'INVALID_SESSION_ID');return req.params.id;};
  const definitionOf = s => catalog.find(d => d.id === s.scenarioId && d.version === s.scenarioVersion);
  // Without access every route behaves as before. A denied trial never reaches the provider.
  const allow = async (req, operation, feature, id) => {
    const result = await access[operation](req, feature, id);
    if (!result.allowed) throw premiumRequired(feature);
    return result.reason;
  };
  // Premium dialogue draws on the monthly minutes it shares with Live. Asked beside
  // the access check, so a turn does not wait twice. A free trial has no minutes.
  // Returns the access reason and whether this turn is to be counted.
  const allowSpoken = async (req, operation, feature, id) => {
    const asked = dialogueMinutes?.status(req);
    asked?.catch(() => {});
    // A level test needs no access of its own: the account is only asked whether it is Premium.
    const reason = feature ? await allow(req, operation, feature, id) : asked && (await access.check(req,'situation',id)).reason;
    if (!asked || reason !== 'premium') return {reason,counted:false};
    let usage;
    try {usage = await asked;} catch {throw new ConversationError('V2_QUOTA_UNAVAILABLE');}
    // A level test that has begun may be finished; a new one needs minutes.
    if (usage && (feature || operation==='check') && !(usage.remainingSeconds > 0))
      throw Object.assign(new ConversationError('V2_QUOTA_EXCEEDED'),{reason:'limit',renewsOn:usage.periodEnd});
    return {reason,counted:!!usage};
  };
  router.delete('/memory',wrap(async(req,res)=>{
    check(req.body?.ownerId===req.userId,'INVALID_COMMAND');
    check(await forgetMemory?.(req.userId)===true,'DATABASE_UNAVAILABLE');
    res.json({cleared:true});
  }));
  router.get('/catalog', wrap(async(req,res) => {
    const learning=req.query.learningLanguage||'nb';
    check(supportedPair(learning,req.query.supportLanguage),'INVALID_LANGUAGE');
    const requestedId=req.query.scenarioId,version=req.query.scenarioVersion;
    check(requestedId===undefined||text(requestedId,80),'INVALID_SCENARIO');
    check(version===undefined||(requestedId&&/^[1-9][0-9]*$/.test(version)),'INVALID_SCENARIO');
    // Optional: a phone showing one level does not download the other five.
    const level=req.query.level;
    check(level===undefined||['A1','A2','B1','B2','C1','C2'].includes(level),'INVALID_LEVEL');
    // Final level evaluations open from the course, not the practical library:
    // listed only when asked for (levelChecks=1) or requested by id.
    const levelChecks=req.query.levelChecks==='1';
    const latest=new Map();for(const s of catalog)latest.set(s.id,Math.max(latest.get(s.id)||0,s.version));
    res.json({schemaVersion:2,scenarios:catalog.filter(s => s.learningLanguage===learning&&Object.hasOwn(s.locales,req.query.supportLanguage)
      &&(!level||s.level===level)&&(!s.levelCheck||levelChecks||!!requestedId)
      &&(!requestedId||s.id===requestedId)&&s.version===(version?Number(version):latest.get(s.id)))
      .flatMap(s => s.variants.map(v=>publicScenario(s,req.query.supportLanguage,v.id)))});
  }));
  router.post('/sessions', wrap(async(req,res) => {
    const body = req.body;
    check(body && typeof body === 'object' && !Array.isArray(body),'INVALID_COMMAND');
    check(Object.keys(body).every(k => ['scenarioId','scenarioVersion','supportLanguage','mode','variantId','memory'].includes(k)),'INVALID_COMMAND');
    check(text(body.scenarioId,80) && Number.isSafeInteger(body.scenarioVersion) && body.scenarioVersion > 0
      && /^[a-z]{2}$/.test(body.supportLanguage || '') && ['guided','scenario','free','live'].includes(body.mode)
      && text(body.variantId,80),'INVALID_COMMAND');
    const definition = definitionOf(body);
    check(definition,'INVALID_SCENARIO');
    const id = randomUUID(), feature = access ? featureFor(body, definition) : null;
    // Creating a session costs nothing: only check here, the first turn consumes.
    if (feature || access && definition.levelCheck) await allowSpoken(req,'check',feature,id);
    const result = await service(req).start({...body,ownerId:req.userId,sessionId:id});
    res.status(201).json(result);
  }));
  router.get('/sessions/:id', wrap(async(req,res) => res.json(await service(req).resume(sessionId(req),req.userId))));
  router.post('/sessions/:id/live-token',wrap(async(req,res)=>{
    check(typeof issueLiveToken==='function','EVALUATOR_UNAVAILABLE');
    const body=req.body,broker=issueLiveToken.serverNegotiated;
    const probe=broker&&body?.transport==='livekit';
    check(body&&Number.isSafeInteger(body.expectedRevision)&&body.expectedRevision>=0,'INVALID_COMMAND');
    if(broker&&!probe){
      check(Object.keys(body).length===2&&typeof body.sdp==='string'&&/^v=0\r?\n/.test(body.sdp)&&body.sdp.length<=14000,'INVALID_COMMAND');
    }else{
      check(Object.keys(body).every(key=>key==='expectedRevision'||key==='transport')
        &&(!Object.hasOwn(body,'transport')||body.transport==='livekit'),'INVALID_COMMAND');
    }
    const id=sessionId(req),svc=service(req),current=await svc.resume(id,req.userId);
    check(current.mode==='live'&&current.status==='active'&&!current.liveStarted,'INVALID_LIVE_STATE');
    check(current.revision===body.expectedRevision,'REVISION_CONFLICT');
    if(probe)return res.json({transport:'realtime-server'});
    // The Live trial is drawn before the claim, so a denied account keeps the session unclaimed.
    const reason=access?await allow(req,'consume','live_trial',id):null;
    const trial=!!access&&reason!=='premium';
    let token,usage;
    try {
      // Persist a one-shot claim before minting. Neither retries nor a second device can mint twice.
      const claimed=await svc.dispatch(id,req.userId,{type:'liveStart',commandId:randomUUID(),expectedRevision:req.body.expectedRevision});
      if(meterVoice){
        usage=await meterVoice(req,id,'reserve',trial);
        check(Number.isSafeInteger(usage.maxSeconds)&&usage.maxSeconds>=0,'V2_QUOTA_UNAVAILABLE');
        if(!usage.maxSeconds){
          if(reason==='trial')await access.release(req,'live_trial',id);
          return res.status(429).json({code:'V2_QUOTA_EXCEEDED',reason:'limit',renewsOn:usage.periodEnd});
        }
        // A cancellation that outran reserve closes the owned session. Check
        // after reserve so either this request or the canceller sees the other.
        if(broker)check(!res.destroyed&&(await svc.resume(id,req.userId)).status==='active','INVALID_LIVE_STATE');
      }
      const seconds=usage?.maxSeconds??(access?(trial?180:1200):600);
      const confirm=usage&&broker?async()=>{
        const active=await meterVoice(req,id,'feedback');
        check(!res.destroyed&&!active.missing&&active.durationSeconds==null,'INVALID_LIVE_STATE');
      }:undefined;
      token=await issueLiveToken(req,claimed,definitionOf(claimed),seconds,confirm);
    } catch(error) {
      if(usage?.maxSeconds)await meterVoice(req,id,'cancel').catch(()=>console.warn('LIVE_USAGE_CANCEL_FAILED'));
      if(reason==='trial')await access.release(req,'live_trial',id);
      throw error;
    }
    if(!access)return res.json(token);
    res.json({...token,trial,maxSeconds:usage?.maxSeconds??(trial?180:1200),
      ...(usage?{metered:true,renewsOn:usage.periodEnd}:{})});
  }));
  router.post('/sessions/:id/live-usage',wrap(async(req,res)=>{
    const id=sessionId(req),action=req.body?.action;
    check(meterVoice && ['connect','cancel','finish'].includes(action),'INVALID_COMMAND');
    if(action!=='connect')await issueLiveToken?.end?.(req.userId,id);
    let usage=await meterVoice(req,id,action);
    if(action==='cancel'&&usage.missing&&issueLiveToken?.serverNegotiated){
      // An early cancel must survive a delayed POST, including on another worker.
      // Completion is the durable marker. No transcript or client timestamp is needed.
      const svc=service(req);
      for(let attempt=0;attempt<2;attempt++){
        const current=await svc.resume(id,req.userId);
        check(current.mode==='live','INVALID_LIVE_STATE');
        if(current.status!=='active')break;
        try{
          await svc.dispatch(id,req.userId,{type:'finish',commandId:randomUUID(),expectedRevision:current.revision});
          break;
        }catch(error){
          if(attempt||!['REVISION_CONFLICT','SESSION_ENDED'].includes(error.code))throw error;
        }
      }
      // A reservation may have appeared between the first check and completion.
      await issueLiveToken.end?.(req.userId,id);
      usage=await meterVoice(req,id,'cancel');
      if(usage.missing){
        await access?.release?.(req,'live_trial',id);
        return res.json({durationSeconds:0});
      }
    }
    check(!usage.missing,'SESSION_NOT_FOUND');
    // SQL leaves connected calls open on cancel. Once hangup succeeds, settle
    // elapsed server time instead of refunding a connected call or holding its cap.
    if(action==='cancel'&&usage.durationSeconds===null&&issueLiveToken?.serverNegotiated)
      usage=await meterVoice(req,id,'finish');
    if(usage.releaseTrial)await access?.release(req,'live_trial',id);
    res.json({durationSeconds:usage.durationSeconds});
  }));
  router.get('/sessions/:id/live-feedback',wrap(async(req,res)=>{
    const id=sessionId(req),session=await service(req).resume(id,req.userId);
    check(session.mode==='live','INVALID_LIVE_STATE');
    if(!meterVoice||session.status!=='completed')return res.json({feedback:null});
    const usage=await meterVoice(req,id,'feedback');
    if(!usage.durationSeconds)return res.json({feedback:null});
    // No text in the meter. The client adds a localized exercise, including
    // for calls where the learner opted out of transcript storage.
    const turns=session.messages.filter(message=>message.role==='user').length;
    res.json({feedback:{language:session.learningLanguage,achieved:[],languageNotes:[],next:'',
      durationSeconds:usage.durationSeconds,...(turns?{turns}:{}),summaryOnly:true}});
  }));
  for (const [route,type] of [['turns','turn'],['help','help'],['finish','finish'],['report','report'],['live-transcript','liveTranscript']]) {
    router.post(`/sessions/:id/${route}`, wrap(async(req,res) => {
      if(type==='liveTranscript')check(await canSaveLiveTranscript?.(req.userId),'UNSUPPORTED_TRANSCRIPT_STORAGE');
      check(req.body && !Object.hasOwn(req.body,'type'),'INVALID_COMMAND');
      const command = {...req.body,type}; validateCommand(command);
      const id = sessionId(req);
      const callsProvider = type==='turn' || (type==='help' && command.kind==='example');
      let trial,counted=false;
      // Gate the dispatch on its own read, before replay, reservation or evaluation.
      const gate = !access || type==='liveTranscript' || type==='report' ? undefined : async (session,definition) => {
        const feature=featureFor(session,definition);
        // A turn already saved is shown again even after the last minute is used.
        const spoken=type==='turn' && !session.receipts?.some(r=>r.commandId===command.commandId);
        if (!feature) {
          if (spoken && definition.levelCheck) ({counted}=await allowSpoken(req,'consume',null,id));
          return;
        }
        let reason;
        if (spoken) ({reason,counted}=await allowSpoken(req,'consume',feature,id));
        else reason=await allow(req,callsProvider?'consume':'check',feature,id);
        if (callsProvider && reason==='trial') trial=feature;
      };
      const sse=req.get('Accept')==='text/event-stream';
      const stream=type==='turn' && req.get('X-NordLingo-Turn-Stream')==='1' && (sse||req.get('Accept')==='application/x-ndjson')
        ?createTurnStream(res,undefined,sse,req.v2ReceivedAt,stages=>console.info(JSON.stringify({event:'v2_turn_timing',...(req.get('X-NordLingo-Link')?{link:true}:{}),...stages})),
          // Only a client that says it plays WAV gets speech begun ahead of the sentence.
          ['wav','pcm'].includes(req.get('X-NordLingo-Turn-Audio'))?openSpeech:undefined,req.get('X-NordLingo-Turn-Audio')==='pcm'):undefined;
      stream?.mark('auth');
      let saved=false;
      try {
        const result=await service(req).dispatch(id,req.userId,command,gate,stream);
        saved=true;
        // Speech heard for a turn that is not counted (a trial) is dropped, never carried over.
        if(type==='turn')void dialogueMinutes?.record(req,id,{counted,commandId:command.commandId,text:command.text,source:command.source,
          reply:result.messages.find(m=>m.id===`assistant:${command.commandId}`)?.text}).catch(()=>console.warn('DIALOGUE_USAGE_RECORD_FAILED'));
        if(stream)await stream.result(result);
        else res.json(result);
      } catch (error) {
        const streamed=stream?.fail(error);
        if(!saved&&trial)await access.release(req,trial,id);
        if(!saved)throw error;
        if(!streamed)res.destroy();
      }
    }));
  }
  router.delete('/sessions/:id', wrap(async(req,res) => res.json(await service(req).delete(sessionId(req),req.userId))));
  router.use((error,req,res,next) => {
    if (res.writableEnded) return;
    if (res.headersSent) return next(error);
    const code = error.type === 'entity.too.large' ? 'BODY_TOO_LARGE' : error.type === 'entity.parse.failed' ? 'INVALID_JSON'
      : error instanceof ConversationError || accessCodes.includes(error?.code) ? error.code : 'V2_UNAVAILABLE';
    const status = code === 'BODY_TOO_LARGE' ? 413 : statuses[code] || (code.startsWith('INVALID_') || code.startsWith('UNSUPPORTED_') || code==='UNKNOWN_VARIANT' ? 400 : 503);
    res.status(status).json({code,...(code==='PREMIUM_REQUIRED'?{feature:error.feature}:{}),...(error?.reason==='limit'?{reason:'limit',renewsOn:error.renewsOn}:{}),error:status >= 500 ? 'Conversația este indisponibilă momentan.' : 'Cererea nu poate fi procesată.'});
  });
  return router;
}
