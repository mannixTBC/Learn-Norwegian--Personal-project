import {check} from './contract.mjs';
import {createSupabaseRepository} from './supabaseRepository.mjs';
import {createConversationService} from './service.mjs';
import {createConversationRouter} from './router.mjs';
import {createAiEvaluatorForRequest} from './aiIntegration.mjs';
import {freeConversations} from './freeCatalog.mjs';
import {createLiveTokenIssuer} from './live.mjs';
import {practicalConversations,previousPracticalConversations} from './practicalCatalog.mjs';
import {levelCheckConversations} from './levelChecks.mjs';
import {validateCommand} from './engine.mjs';

// Explicit opt-in composition; no env loading, credentials, imports from V1 or network on import.
// evaluateForRequest must wrap model calls with existing quota/usage accounting.
export function mountConversationV2(app,{enabled=false,express,requireAuth,client,catalog,evaluateForRequest,ai,live,canSaveLiveTranscript,access,meterVoice,dialogueMinutes,verifiedOwner,openSpeech,linked,earlyEvaluation}) {
  if (!enabled) return false;
  check(Array.isArray(catalog) && catalog.length > 0,'INVALID_CATALOG');
  catalog=[...catalog,...[...freeConversations,...previousPracticalConversations,...practicalConversations,...levelCheckConversations].filter(f=>!catalog.some(s=>s.id===f.id&&s.version===f.version))];
  check(!(evaluateForRequest && ai?.enabled),'INVALID_AI_CONFIG');
  const evaluatorFactory=evaluateForRequest || createAiEvaluatorForRequest(ai || {});
  const repository = createSupabaseRepository(client);
  const issueLiveToken=createLiveTokenIssuer({...live,client});
  if(issueLiveToken){
    void issueLiveToken.recover();
    setInterval(issueLiveToken.recover,15000).unref();
  }
  // verifiedOwner proves the caller's identity without a network call, or returns nothing.
  const readEarly=verifiedOwner&&(async(req,id)=>{
    if(linked?.has(req,id))return null;
    const owner=await verifiedOwner(req);
    return owner?{owner,id,snapshot:await repository.read(id,owner)}:null;
  });
  // The early snapshot serves the first read of its own session and owner only.
  const withEarly=req=>{
    let early=req.v2Early;
    const base=!early?repository:{...repository,read:async(id,owner)=>{
      const found=early&&await early.catch(()=>null);early=null;
      return found&&found.owner===owner&&found.id===id?found.snapshot:repository.read(id,owner);
    }};
    if(!linked)return base;
    // A conversation link remembers the session its last turn saved, so its next
    // turn starts without a read. The reservation still returns the stored
    // session, and only an evaluation of that very session is used and saved.
    return {...base,
      read:async(id,owner)=>linked.get(req,id,owner,req.body?.expectedRevision)||base.read(id,owner),
      commit:async(id,owner,revision,next,token)=>{
        const result=await base.commit(id,owner,revision,next,token);
        linked.put(req,id,owner,next);
        return result;
      }};
  };
  // What a link may do before its turn arrives: read its session, and begin the
  // evaluation of the turn it expects.
  linked?.engine({
    read:(id,owner)=>repository.read(id,owner),
    prestart(key,owner,session,command){
      if(!evaluatorFactory?.prestart||!session||session.ownerId!==owner||session.status!=='active'||session.mode==='live'
        ||session.revision!==command.expectedRevision)return false;
      const scenario=catalog.find(s=>s.id===session.scenarioId&&s.version===session.scenarioVersion);
      if(!scenario||scenario.levelCheck)return false;
      try{validateCommand(command);}catch{return false;}
      evaluatorFactory.prestart(key,{scenario,session,command});
      return true;
    },
    cancel:key=>evaluatorFactory?.cancel?.(key),
    warm(session){
      if(!session)return evaluatorFactory?.warm?.();
      const scenario=catalog.find(s=>s.id===session.scenarioId&&s.version===session.scenarioVersion);
      if(!scenario||scenario.kind!=='free'||scenario.levelCheck||session.status!=='active'||session.mode==='live')return false;
      return evaluatorFactory?.warm?.({scenario,session});
    },
  });
  app.use('/api/conversations/v2',createConversationRouter({express,enabled:true,requireAuth,readEarly,openSpeech,catalog,canSaveLiveTranscript,access,meterVoice,dialogueMinutes,refundQuota:ai?.refundQuota,issueLiveToken,
    forgetMemory:async owner=>{
      const {data,error}=await client.rpc('nl_forget_conversation_memory',{p_owner:owner});
      return !error && data===true;
    },
    serviceForRequest:req => createConversationService({enabled:true,repository:withEarly(req),catalog,evaluate:evaluatorFactory?.(req),earlyEvaluation:earlyEvaluation===true})}));
  return true;
}
