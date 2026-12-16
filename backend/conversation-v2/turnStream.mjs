import {lessonSpeech} from '../lessonSpeech.js';
import {lessonVoiceSelection} from '../lessonVoiceSelection.js';
import {ConversationError} from './contract.mjs';

// Only unescape complete JSON strings. Never speak a partial escape, a
// quotation in feedback, or anything following the first designated field.
export function firstField(raw,key){
  const match=/^\s*\{\s*"(reply|lead)"\s*:\s*("(?:[^"\\]|\\.)*")/u.exec(raw);
  if(!match||match[1]!==key)return;
  try{return JSON.parse(match[2]).trim();}catch{return;}
}

// The reply as far as it has been written, or nothing while an escape is incomplete.
function writtenReply(raw){
  const match=/^\s*\{\s*"reply"\s*:\s*"((?:[^"\\]|\\.)*)/u.exec(raw);
  if(!match)return;
  try{return JSON.parse('"'+match[1]+'"').trimStart();}catch{return;}
}
// Whole sentences only: the next word proves that a sentence has ended, and a
// number such as "1." or "kl. 5" is never split.
function wholeSentences(text){
  let end=0;
  for(const match of text.matchAll(/[.!?…]["”»')\]]*(?=\s+\S)/gu)){
    if(match[0][0]==='.'&&/\d$/u.test(text.slice(0,match.index)))continue;
    end=match.index+match[0].length;
  }
  return end;
}

// onNext, when given, receives each further part of the reply as soon as it is
// complete: whole sentences while the reply is written, then what is left of it.
export async function streamedCompletion(stream,key,onFirst,onNext){
  let content='',finish_reason,refusal=false,usage,sent=false,spoken=0,closed=false;
  function next(){
    if(!onNext||closed||key!=='reply'||refusal||content.length>12000)return;
    const whole=firstField(content,key);
    const text=whole===undefined?writtenReply(content):whole;
    if(text===undefined||text.length>1800)return;
    if(whole!==undefined)closed=true;
    const rest=text.slice(spoken);
    const end=closed?rest.length:wholeSentences(rest);
    const part=rest.slice(0,end).trim();
    if(part.length<(closed?1:3))return;
    spoken+=end;onNext(part);
  }
  for await(const part of stream){
    if(part.usage)usage=part.usage;
    const choice=part.choices?.[0];
    if(!choice)continue;
    refusal ||= !!choice.delta?.refusal;
    content+=choice.delta?.content||'';
    if(content.length>40000)throw new ConversationError('INVALID_AI_OUTPUT');
    if(!sent&&!refusal&&content.length<=3000){
      const field=firstField(content,key);
      if(field!==undefined){sent=true;closed=true;onFirst(field);}
      else if(key==='reply'){
        // The next word proves that the first sentence is complete. Do not
        // split a number or a JSON escape. The full reply is checked later.
        const partial=/^\s*\{\s*"reply"\s*:\s*"([^"\\\n]{3,175}?[.!?])\s+[^\s"\\]/u.exec(content);
        if(partial&&!/\d\.$/u.test(partial[1])){
          const first=partial[1].trim(),written=writtenReply(content);
          sent=true;
          // Without an exact position in the reply nothing more is sent early.
          if(written?.startsWith(first))spoken=first.length;else closed=true;
          onFirst(first);
        }
      }
    }
    if(sent)next();
    if(choice.finish_reason)finish_reason=choice.finish_reason;
  }
  return {usage,choices:[{finish_reason,message:{content,refusal}}]};
}

// Per-request output. At most one short opening and the rest of the reply.
// Audio is synthesized as soon as a segment is available. Only the normal
// service commit can publish criteria, revision, memory or a final result.
export function createTurnStream(res,render=lessonSpeech,sse=false){
  const frame=event=>sse?'data: '+JSON.stringify(event)+'\n\n':JSON.stringify(event)+'\n';
  let prefix='',language,broken=false,chain=Promise.resolve(),closed=false;
  const controller=new AbortController();
  const stop=()=>{closed=true;controller.abort();};
  res.once('close',stop);
  function emit(event){
    if(closed||res.destroyed||res.writableEnded)return;
    if(!res.headersSent){
      res.set({'Content-Type':sse?'text/event-stream; charset=utf-8':'application/x-ndjson; charset=utf-8','Cache-Control':'private, no-store, no-transform','X-Accel-Buffering':'no'});
    }
    res.write(frame(event));
  }
  function append(text){
    if(!text||closed||broken||text.length>1800)return;
    const complete=prefix?prefix+' '+text:text;
    emit({type:'text',text:complete});
    prefix=complete;
    const bytes=Promise.resolve().then(async()=>{
      const selection=lessonVoiceSelection(language,'nora');
      const {audio}=await render({text,voice:'nora',...selection,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(6000)])});
      if(!audio?.length||audio.length>1800000)throw new Error('audio');
      return audio.toString('base64');
    }).catch(()=>null);
    chain=chain.then(async()=>{
      const audio=await bytes;
      if(!audio){broken=true;return;}
      if(!broken)emit({type:'audio',text,audio});
    });
  }
  return {
    start(course,first){
      if(prefix||!first||closed)return;
      language=course;append(first);
    },
    // A further part of the same reply, in order, after the opening.
    more(course,text){
      if(!prefix||closed)return;
      language=course;append(text);
    },
    finishSpeech(course,reply){
      language=course;
      // The parts were joined by single spaces. The reply may use other whitespace.
      const whole=reply.replace(/\s+/gu,' ').trim(),said=prefix.replace(/\s+/gu,' ');
      if(!prefix)append(reply);
      else if(whole.startsWith(said+' '))append(whole.slice(said.length).trim());
    },
    async result(value){
      if(!prefix){if(!res.destroyed)res.json(value);return;}
      await chain;
      emit({type:'result',body:value});
      if(!closed&&!res.destroyed)res.end();
    },
    fail(error){
      stop();
      if(!res.headersSent)return false;
      if(!res.destroyed&&!res.writableEnded)res.end(frame({type:'error',code:error instanceof ConversationError?error.code:'V2_UNAVAILABLE'}));
      return true;
    },
  };
}
