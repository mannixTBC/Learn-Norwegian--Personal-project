import {check, ConversationError} from './contract.mjs';
import {createAiEvaluator} from './aiEvaluator.mjs';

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
export function createAiEvaluatorForRequest({enabled=false,getClient,getSettings,consumeQuota,recordUsage,refundQuota,onAccountingError=()=>{},onTiming=()=>{}}) {
  if(!enabled)return undefined;
  check([getClient,getSettings,consumeQuota,recordUsage].every(fn=>typeof fn==='function'),'INVALID_AI_CONFIG');
  return req => async input => {
    check(req?.userId && req.userId===input.session.ownerId,'SESSION_NOT_FOUND');
    check(!input.signal?.aborted,'EVALUATION_TIMEOUT');
    let usage={prompt_tokens:0,completion_tokens:0,prompt_tokens_details:{cached_tokens:0}};
    // Resolve config before consuming a learner's quota.
    const evaluate=createAiEvaluator({client:getClient(),settings:getSettings(),onTiming,onUsage:part=>{usage=addUsage(usage,part);}});
    // The model starts while the quota is reserved. Nothing reaches the learner
    // before the quota is granted, and a refused turn stops its model call.
    const stop=new AbortController();
    const quota=Promise.resolve().then(()=>consumeQuota(req));
    const granted=quota.then(()=>{input.stream?.mark?.('quota');});
    granted.catch(()=>{});
    const held=input.stream&&{...input.stream,
      preview:(...args)=>{granted.then(()=>input.stream.preview(...args),()=>{});},
      anticipate:(...args)=>{granted.then(()=>input.stream.anticipate?.(...args),()=>{});},
      start:(...args)=>{granted.then(()=>input.stream.start(...args),()=>{});},
      more:(...args)=>{granted.then(()=>input.stream.more(...args),()=>{});},
      finishSpeech:(...args)=>{granted.then(()=>input.stream.finishSpeech(...args),()=>{});}};
    const work=Promise.resolve().then(()=>evaluate({...input,...(held?{stream:held}:{}),
      signal:input.signal?AbortSignal.any([input.signal,stop.signal]):stop.signal}));
    work.catch(()=>{});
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
}
