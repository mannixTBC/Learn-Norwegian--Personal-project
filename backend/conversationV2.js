const {createClient}=require('@supabase/supabase-js');
const {mountConversationV2}=require('./conversation-v2/mount.mjs');
const {pilotScenarios}=require('./conversation-v2/pilot.mjs');
const {requireAuth,verifiedOwner}=require('./middleware/authSupabaseUser');
const {consumeChatQuota,recordChatUsage,refundChatQuota}=require('./chatUsage');
const {getFreeAccess}=require('./freeAccess');
const {isAndroidTestUser}=require('./androidTestAccess');
const dialogueSpeech=require('./dialogueSpeech');

const createLiveQuota=(consume,release)=>async req=>{try{await consume(req);}finally{await release(req,null);}};
function mount(app,express,dependencies={}){
 if(process.env.CONVERSATION_V2_ENABLED!=='true')return false;
 const url=process.env.VITE_SUPABASE_URL,key=process.env.SUPABASE_SERVICE_ROLE_KEY;
 if(!url||!key)throw new Error('V2 database configuration missing');
 const client=dependencies.client||createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 const authenticate=dependencies.authenticate||requireAuth;
 const windows=new Map();
 const link=require('./conversationLink');
 // A turn sent over a conversation link carries the account that link proved.
 const auth=(req,res,next)=>{
  const proved=link.identity(req);
  if(proved){Object.assign(req,proved);return counted(req,res,next);}
  authenticate(req,res,()=>{link.renew(req);counted(req,res,next);});
 };
 const counted=(req,res,next)=>{
  const now=Date.now();
  for(const [id,value] of windows)if(value.until<=now)windows.delete(id);
  const bucket=windows.get(req.userId)||{until:now+60000,total:0,starts:0};
  bucket.total++;
  if(req.method==='POST'&&req.path==='/sessions')bucket.starts++;
  windows.set(req.userId,bucket);
  if(bucket.total>120||bucket.starts>10)return res.status(429).json({code:'V2_QUOTA_EXCEEDED'});
  next();
 };
 // A live call consumes one durable quota unit. Release the text quota's local
 // concurrency lease immediately; live audio usage is not text-token usage.
 const liveQuota=createLiveQuota(consumeChatQuota,recordChatUsage);
 mountConversationV2(app,{enabled:true,earlyEvaluation:process.env.CONVERSATION_V2_EARLY_MODEL==='true',express,requireAuth:auth,client,linked:link.sessions,catalog:pilotScenarios,verifiedOwner:dependencies.authenticate?dependencies.verifiedOwner:verifiedOwner,
  openSpeech:process.env.CONVERSATION_V2_SPEECH_AHEAD==='true'?require('./lessonSpeech').openLessonSpeech:undefined,
  meterVoice:async (req,id,action,trial=false)=>{
   const {data,error}=await client.rpc('nl_meter_voice',{p_owner:req.userId,p_action:action,p_session:id,p_trial:trial});
   if(error||!data)throw new Error('LIVE_USAGE_UNAVAILABLE');
   return data;
  },
  // Situations, turn-by-turn dialogue and level tests share the monthly minutes with Live.
  // Test accounts have none to spend, as with the other access checks.
  dialogueMinutes:{
   status:async req=>{
    if(isAndroidTestUser(req))return null;
    const {data,error}=await client.rpc('nl_meter_voice',{p_owner:req.userId,p_action:'status'});
    if(error||!data)throw new Error('LIVE_USAGE_UNAVAILABLE');
    return data;
   },
   record:async(req,id,turn)=>{
    const seconds=dialogueSpeech.settle(req.userId,id,turn);
    if(!turn.counted)return;
    const row={p_owner:req.userId,p_session:id,p_command:turn.commandId,p_seconds:seconds};
    for(let attempt=0;;attempt++){
     const {error}=await client.rpc('nl_record_dialogue_usage',row);
     if(!error)return;
     if(attempt)throw new Error('DIALOGUE_USAGE_NOT_RECORDED');
    }
   },
  },
  access:dependencies.access||getFreeAccess(),
  canSaveLiveTranscript:async owner=>{const {data,error}=await client.from('voice_transcript_preferences').select('improvement_consent').eq('user_id',owner).maybeSingle();if(error)throw error;return data?.improvement_consent===true;},
  ai:{enabled:process.env.CONVERSATION_V2_AI_ENABLED==='true',getClient:require('./openai').getOpenAI,
   getSettings:()=>({...require('./textModel').textModelSettings('chat'),streamModel:process.env.OPENAI_SCENARIO_STREAM_MODEL||'gpt-4.1-mini',streamTier:['priority','fast'].includes(process.env.OPENAI_SCENARIO_STREAM_TIER)?process.env.OPENAI_SCENARIO_STREAM_TIER:undefined,splitReply:process.env.CONVERSATION_V2_SPLIT_REPLY!=='false',leadField:process.env.CONVERSATION_V2_LEAD==='true',warmOnOpen:process.env.CONVERSATION_V2_WARM==='true',leadModel:process.env.OPENAI_SCENARIO_LEAD_MODEL||undefined}),consumeQuota:consumeChatQuota,recordUsage:recordChatUsage,refundQuota:req=>refundChatQuota(req,client),
   aheadKey:link.sessions.key,onAhead:event=>console.info(JSON.stringify({event:'v2_ahead',...event})),
   onAccountingError:event=>console.warn(event.code),onTiming:event=>console.info(JSON.stringify({event:'v2_provider_timing',...event}))},
  live:{enabled:process.env.CONVERSATION_V2_LIVE_ENABLED==='true',getApiKey:()=>process.env.OPENAI_API_KEY,
   model:process.env.OPENAI_REALTIME_MODEL||'gpt-realtime',consumeQuota:liveQuota}});
 // Drop expired dictated sessions first. Keep the existing fallback for other sessions.
 const cleanup=async()=>{
  try{
   const {error}=await client.rpc('nl_purge_expired_voice_sessions',{}).abortSignal(AbortSignal.timeout(10000));
   if(error)console.warn('V2_VOICE_CLEANUP_FAILED');
  }catch{console.warn('V2_VOICE_CLEANUP_FAILED');}
  try{
  const {error}=await client.from('nl_conversation_v2_sessions').delete().lt('expires_at',new Date(Date.now()-30*86400000).toISOString()).abortSignal(AbortSignal.timeout(10000));
  if(error)console.warn('V2_RETENTION_CLEANUP_FAILED');
   if(!dependencies.client){
    const {error:usageError}=await client.from('nl_live_usage').delete().lt('reserved_at',new Date(Date.now()-62*86400000).toISOString()).abortSignal(AbortSignal.timeout(10000));
    if(usageError)console.warn('LIVE_USAGE_CLEANUP_FAILED');
    const {error:dialogueError}=await client.from('nl_dialogue_usage').delete().lt('created_at',new Date(Date.now()-62*86400000).toISOString()).abortSignal(AbortSignal.timeout(10000));
    if(dialogueError)console.warn('DIALOGUE_USAGE_CLEANUP_FAILED');
   }
 }catch{console.warn('V2_RETENTION_CLEANUP_FAILED');}};
 void cleanup();setInterval(cleanup,6*3600000).unref();
 return true;
}
module.exports={mount,createLiveQuota};
