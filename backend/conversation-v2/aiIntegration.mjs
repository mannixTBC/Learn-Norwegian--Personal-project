import {check, ConversationError} from './contract.mjs';
import {createAiEvaluator,warmFreeReply} from './aiEvaluator.mjs';

const count = value => Number.isFinite(value) && value>=0 ? Math.floor(value) : 0;
export function addUsage(total,usage) {
  return {prompt_tokens:total.prompt_tokens+count(usage.prompt_tokens),
    completion_tokens:total.completion_tokens+count(usage.completion_tokens),
    prompt_tokens_details:{cached_tokens:total.prompt_tokens_details.cached_tokens+count(usage.prompt_tokens_details?.cached_tokens)}};
}

// All dependencies are injected from the existing backend. No changes to V1's
// quota rules, model settings, endpoints, memory or progress readers.
// refundQuota is optional: when supplied, a turn that fails after the reservation
// (provider error, invalid output, timeout) gives the learner's quota unit back.
// Equal JSON values, whatever the order of their keys (the database reorders them).
export const same=(a,b)=>{
  if(a===b)return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(key=>Object.hasOwn(b,key)&&same(a[key],b[key]));
};

// aheadKey(req), when given, names where a turn's evaluation may have been begun
// ahead with prestart(key,input): the same model work, started before the turn
// arrived. It is used only by a turn with the very same session, scenario and
// command. It spends no quota and shows nothing until that turn's own quota is
// granted, and one that is not used is stopped.
export function createAiEvaluatorForRequest({enabled=false,getClient,getSettings,consumeQuota,recordUsage,refundQuota,onAccountingError=()=>{},onTiming=()=>{},aheadKey,onAhead=()=>{}}) {
  if(!enabled)return undefined;
  check([getClient,getSettings,consumeQuota,recordUsage].every(fn=>typeof fn==='function'),'INVALID_AI_CONFIG');
  const waiting=new Map();
  // When the model was last asked for anything: a recent call needs no warming.
  let asked=0;
  const drop=key=>{
    const entry=waiting.get(key);
    if(!entry)return;
    waiting.delete(key);clearTimeout(entry.timer);entry.controller.abort();
  };
  const take=(key,input)=>{
    const entry=waiting.get(key);
    if(!entry)return;
    waiting.delete(key);clearTimeout(entry.timer);
    const reason=entry.controller.signal.aborted?'stopped':!input.stream?'plain':!same(entry.input.command,input.command)?'command'
      :entry.input.scenario.id!==input.scenario.id||entry.input.scenario.version!==input.scenario.version?'scenario'
      :!same(entry.input.session,input.session)?'session':null;
    try{onAhead({used:!reason,...(reason?{reason}:{}),waitedMs:Date.now()-entry.since});}catch{}
    if(!reason)return entry;
    entry.controller.abort();
  };
  const factory = req => async input => {
    check(req?.userId && req.userId===input.session.ownerId,'SESSION_NOT_FOUND');
    check(!input.signal?.aborted,'EVALUATION_TIMEOUT');asked=Date.now();
    let usage={prompt_tokens:0,completion_tokens:0,prompt_tokens_details:{cached_tokens:0}};
    // Resolve config before consuming a learner's quota.
    const evaluate=createAiEvaluator({client:getClient(),settings:getSettings(),onTiming,onUsage:part=>{usage=addUsage(usage,part);}});
    // The model starts while the quota is reserved. Nothing reaches the learner
    // before the quota is granted, and a refused turn stops its model call.
    const stop=new AbortController();
    // A turn begun before its reservation spends no quota until it is admitted.
    const admitted=Promise.resolve(input.admitted);
    admitted.catch(()=>{});
    const quota=admitted.then(()=>consumeQuota(req));
    quota.catch(()=>{});
    const granted=quota.then(()=>{input.stream?.mark?.('quota');});
    granted.catch(()=>{});
    const held=input.stream&&{...input.stream,
      preview:(...args)=>{granted.then(()=>input.stream.preview(...args),()=>{});},
      anticipate:(...args)=>{granted.then(()=>input.stream.anticipate?.(...args),()=>{});},
      start:(...args)=>{granted.then(()=>input.stream.start(...args),()=>{});},
      more:(...args)=>{granted.then(()=>input.stream.more(...args),()=>{});},
      finishSpeech:(...args)=>{granted.then(()=>input.stream.finishSpeech(...args),()=>{});}};
    const signal=input.signal?AbortSignal.any([input.signal,stop.signal]):stop.signal;
    const key=aheadKey?.(req),ahead=key?take(key,input):undefined;
    let work;
    if(ahead){
      signal.addEventListener('abort',()=>ahead.controller.abort());
      ahead.adopt(held,part=>{usage=addUsage(usage,part);});
      input.stream.mark?.('early');
      work=ahead.work;
    }else work=Promise.resolve().then(()=>evaluate({...input,...(held?{stream:held}:{}),signal}));
    work.catch(()=>{});
    // Not admitted: the model call stops, with no quota spent and none to refund.
    try {await admitted;}
    catch(error) {stop.abort();await work.catch(()=>{});throw error;}
    try {await quota;}
    catch(error) {
      stop.abort();await work.catch(()=>{});
      throw new ConversationError(error?.status===429 || error?.isChatQuotaError ? 'V2_QUOTA_EXCEEDED' : 'V2_QUOTA_UNAVAILABLE');
    }
    try {return await work;}
    catch(error) {
      if(typeof refundQuota==='function') {
        try {await refundQuota(req);} catch {try{onAccountingError({code:'V2_QUOTA_REFUND_FAILED'});}catch{}}
      }
      throw error;
    }
    finally {
      // The existing implementation releases its local quota lease synchronously
      // before doing best-effort durable accounting. Bound any injected adapter.
      let timer;
      try {
        const result=await Promise.race([Promise.resolve().then(()=>recordUsage(req,usage)),new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(new Error('Usage recording timed out')),1500);
        })]);
        if(result?.recorded===false && result.source!=='none')throw new Error('Usage not recorded');
      } catch {try{onAccountingError({code:'V2_USAGE_RECORDING_FAILED'});}catch{}}
      finally {clearTimeout(timer);}
    }
  };
  // input: {scenario,session,command} exactly as the turn's own evaluation will receive them.
  factory.prestart=(key,input)=>{
    drop(key);
    const controller=new AbortController(),calls=[],parts=[];
    let sink,count;
    const send=name=>(...args)=>{if(sink)sink[name]?.(...args);else calls.push([name,args]);};
    const stream={mark:send('mark'),preview:send('preview'),anticipate:send('anticipate'),start:send('start'),more:send('more'),finishSpeech:send('finishSpeech')};
    const entry={input:structuredClone(input),controller,since:Date.now(),
      // What was written so far goes to the turn's own output, then the rest as it comes.
      adopt(real,onUsage){for(const part of parts.splice(0))onUsage(part);count=onUsage;sink=real;for(const [name,args] of calls.splice(0))real[name]?.(...args);}};
    const evaluate=createAiEvaluator({client:getClient(),settings:getSettings(),onTiming,onUsage:part=>{if(count)count(part);else parts.push(part);}});
    entry.work=Promise.resolve().then(()=>evaluate({...structuredClone(input),signal:controller.signal,stream}));
    entry.work.catch(()=>{});
    entry.timer=setTimeout(()=>drop(key),6000);entry.timer.unref?.();
    waiting.set(key,entry);
  };
  factory.cancel=drop;
  // Called when a learner opens a conversation. At most one request per quiet spell, and
  // one more with the conversation itself once the link has read it.
  factory.warm=input=>{
    let settings;
    try{settings=getSettings();}catch{return false;}
    if(!settings?.warmOnOpen||(!input&&Date.now()-asked<240000))return false;
    const since=asked=Date.now();
    const done=success=>{try{onTiming({stage:'conversation_v2_warm',...(input?{session:true}:{}),durationMs:Date.now()-since,success});}catch{}};
    Promise.resolve().then(()=>warmFreeReply({client:getClient(),settings,...(input||{})})).then(()=>done(true),()=>done(false));
    return true;
  };
  return factory;
}
