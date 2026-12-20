import {lessonSpeech,warmLessonSpeech,prepareLessonSpeech} from '../lessonSpeech.js';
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
// A reply written as a short lead and its continuation: the finished lead, and
// what follows it shaped as an object that begins with the reply field.
function afterLead(raw){
  const match=/^\s*\{\s*"lead"\s*:\s*("(?:[^"\\]|\\.)*")\s*,?/u.exec(raw);
  if(!match)return;
  try{return {lead:JSON.parse(match[1]).trim(),rest:'{'+raw.slice(match[0].length)};}catch{return;}
}
function writtenLead(raw){
  const match=/^\s*\{\s*"lead"\s*:\s*"((?:[^"\\]|\\.)*)/u.exec(raw);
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
// onText, when given, receives the reply as far as it has been written.
export async function streamedCompletion(stream,key,onFirst,onNext,onText){
  let content='',finish_reason,refusal=false,usage,sent=false,spoken=0,closed=false;
  const led=key==='lead';let head='';
  function next(){
    if(!onNext||closed||(key!=='reply'&&!led)||refusal||content.length>12000)return;
    const source=led?afterLead(content)?.rest:content;
    if(source===undefined)return;
    const whole=firstField(source,'reply');
    const text=whole===undefined?writtenReply(source):whole;
    if(text===undefined||text.length>1800)return;
    // A continuation that begins by repeating the lead does not say it twice.
    if(led&&!spoken&&head){
      if(text.startsWith(head))spoken=head.length;
      else if(whole===undefined&&head.startsWith(text))return;
    }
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
    if(onText&&key==='reply'&&!refusal&&content.length<=12000){
      const written=writtenReply(content);
      if(written)onText(written);
    }
    if(led&&onText&&!refusal&&content.length<=12000){
      // On screen: the lead while it is written, then the lead and its continuation.
      const split=afterLead(content);
      const more=split&&writtenReply(split.rest);
      const written=split?(more&&more.startsWith(split.lead)?more:[split.lead,more].filter(Boolean).join(' ')):writtenLead(content);
      // The continuation alone is passed too, for a caller that spoke another opening.
      if(written)onText(written,{rest:more||''});
    }
    if(!sent&&!refusal&&content.length<=3000){
      const field=firstField(content,key);
      if(field!==undefined){sent=true;closed=!led;head=led?field:'';onFirst(field);}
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
// since is when the request arrived. Stage marks are milliseconds from then and
// carry no transcript, credentials or identity.
// open, when given, starts a sentence's speech before the sentence is complete.
// live: the app plays raw audio as it arrives. Each sentence is then sent in parts,
// in order, as the voice produces them, instead of as one finished file.
export function createTurnStream(res,render=lessonSpeech,sse=false,since=Date.now(),report=()=>{},open,live=false,prepare=prepareLessonSpeech){
  live=!!(live&&open);
  if(live)try{prepare();}catch{}
  const stages={};
  const mark=stage=>{stages[stage]??=Date.now()-since;};
  const frame=event=>sse?'data: '+JSON.stringify(event)+'\n\n':JSON.stringify(event)+'\n';
  let prefix='',shown='',language,broken=false,chain=Promise.resolve(),closed=false;
  const controller=new AbortController();
  if(sse&&render===lessonSpeech)warmLessonSpeech();
  // A reply of many sentences must not open more requests at once than the
  // speech provider accepts for one account.
  let active=0;const waiting=[];
  const slot=()=>new Promise(ok=>{const go=()=>{active++;ok();};if(active<2)go();else waiting.push(go);});
  const free=()=>{active--;waiting.shift()?.();};
  // The first sentence may be spoken ahead: early is its open speech and sent
  // the text already handed to it. null means no further attempt this turn.
  let early,sent='',earlyParts;
  const drop=()=>{try{early?.cancel();}catch{}early=null;};
  // Speech whose parts are kept until it is this sentence's turn to be heard.
  const parted=selection=>{
    const parts={waiting:[],out:null};
    const speech=open({voice:'nora',...selection,signal:controller.signal,onChunk:chunk=>{if(parts.out)parts.out(chunk);else parts.waiting.push(chunk);}})||null;
    return speech&&{speech,parts};
  };
  const stop=()=>{closed=true;drop();controller.abort();};
  res.once('close',stop);
  function emit(event){
    if(closed||res.destroyed||res.writableEnded)return;
    if(!res.headersSent){
      res.set({'Content-Type':sse?'text/event-stream; charset=utf-8':'application/x-ndjson; charset=utf-8','Cache-Control':'private, no-store, no-transform','X-Accel-Buffering':'no'});
    }
    res.write(frame(event));
  }
  // The text on screen only grows. A different text is never sent after it.
  function show(text){
    if(text.length<=shown.length||!text.startsWith(shown))return;
    shown=text;emit({type:'text',text});
  }
  function append(text){
    // One spelling of whitespace for the screen, the voice and the app's queue.
    text=typeof text==='string'?text.replace(/\s+/gu,' ').trim():'';
    if(!text||closed||broken||text.length>1800)return;
    const complete=prefix?prefix+' '+text:text;
    // Speech begun ahead is used only when it began with this very sentence.
    let ahead;
    if(!prefix&&early){
      const rest=text.startsWith(sent)?text.slice(sent.length):text+' '===sent?'':undefined;
      if(rest===undefined)drop();
      else{
        const speech=early;early=null;let timer;
        if(live){ahead={parts:earlyParts,done:speech.finish(rest).then(()=>true,()=>false)};}
        else ahead=Promise.race([speech.finish(rest),new Promise((_,no)=>{timer=setTimeout(no,4000);})])
          .then(audio=>{if(!audio?.length||audio.length>1800000)throw new Error('audio');return {audio:audio.toString('base64'),format:'wav'};})
          .catch(()=>{try{speech.cancel();}catch{}return null;}).finally(()=>clearTimeout(timer));
      }
    }else if(!prefix)early=null;
    if(!prefix)mark('sentence');
    show(complete);
    prefix=complete;
    if(live){
      let voiced=ahead;
      if(!voiced){
        let made;
        try{made=parted(lessonVoiceSelection(language,'nora'));}catch{}
        if(made)voiced={parts:made.parts,done:made.speech.finish(text).then(()=>true,()=>false)};
      }
      try{prepare();}catch{}
      if(voiced){
        chain=chain.then(async()=>{
          if(broken||closed)return;
          // A voice that goes quiet for four seconds is given up on, however long the sentence.
          let count=0,timer,quiet;
          const silent=new Promise(done=>{quiet=()=>{clearTimeout(timer);timer=setTimeout(()=>done(false),4000);};});
          quiet();
          const out=chunk=>{
            quiet();
            const first=stages.voice===undefined;
            mark('voice');
            emit({type:'pcm',...(count++?{}:{text,rate:open.rate||24000}),data:chunk.toString('base64'),...(first?{timing:{...stages}}:{})});
          };
          for(const chunk of voiced.parts.waiting.splice(0))out(chunk);
          voiced.parts.out=out;
          const ok=await Promise.race([voiced.done,silent]);
          clearTimeout(timer);voiced.parts.out=null;
          if(ok&&count){emit({type:'pcm-end',text});return;}
          if(count){emit({type:'pcm-end',text,cut:true});broken=true;return;}
          // Nothing was heard of it: the sentence is rendered the usual way instead.
          try{
            const {audio}=await render({text,voice:'nora',...lessonVoiceSelection(language,'nora'),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(6000)])});
            if(!audio?.length||audio.length>1800000)throw new Error('audio');
            const first=stages.voice===undefined;mark('voice');
            emit({type:'audio',text,audio:audio.toString('base64'),...(first?{timing:{...stages}}:{})});
          }catch{broken=true;}
        });
        return;
      }
    }
    const bytes=Promise.resolve(ahead).then(async ready=>{
      if(ready)return ready;
      const selection=lessonVoiceSelection(language,'nora');
      await slot();
      try{
        for(let attempt=0;;attempt++){
          try{
            const {audio}=await render({text,voice:'nora',...selection,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(6000)])});
            if(!audio?.length||audio.length>1800000)throw new Error('audio');
            return {audio:audio.toString('base64')};
          }catch(error){if(attempt||closed)throw error;}
        }
      }finally{free();}
    }).catch(()=>null);
    chain=chain.then(async()=>{
      const spoken=await bytes;
      if(!spoken){broken=true;return;}
      if(broken)return;
      const first=stages.voice===undefined;
      mark('voice');
      emit({type:'audio',text,...spoken,...(first?{timing:{...stages}}:{})});
    });
  }
  return {
    mark,
    // The reply as far as it is written, before any of it is spoken.
    preview(text){
      if(closed||broken||typeof text!=='string')return;
      const written=text.replace(/\s+/gu,' ').trim();
      if(written&&written.length<=1800){mark('text');show(written);}
    },
    // The first sentence as far as it is written. Whole words are handed to
    // the voice in groups, never past the end of the sentence.
    anticipate(course,written){
      if(!open||prefix||closed||broken||early===null||typeof written!=='string')return;
      let text=written.replace(/\s+/gu,' ').trimStart();
      const end=/[.!?…]["”»')\]]* /u.exec(text);
      text=end?text.slice(0,end.index+end[0].length):text.slice(0,text.lastIndexOf(' ')+1);
      if(!text.startsWith(sent))return drop();
      const next=text.slice(sent.length);
      if(next.length<12||text.length>300)return;
      try{
        if(early===undefined&&live){const made=parted(lessonVoiceSelection(course,'nora'));early=made?made.speech:null;earlyParts=made?.parts;}
        else early??=open({voice:'nora',...lessonVoiceSelection(course,'nora'),signal:controller.signal})||null;
      }catch{early=null;}
      if(!early)return;
      mark('ahead');
      early.push(next);sent=text;
    },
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
      drop();
      mark('result');
      try{report({...stages});}catch{}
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
