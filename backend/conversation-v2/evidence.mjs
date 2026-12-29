// Quotations in an assessment are copied by the model from the transcript. A copy
// often differs in typography (quotation marks, dashes, spacing, case) or names the
// wrong message. Resolve each one to the exact words of a real message, or to nothing.
export const QUOTE_LIMIT=600;
const plain=char=>/\s/u.test(char)?' ':/[‘’‚‛′`´]/u.test(char)?"'":/[“”„‟″«»]/u.test(char)?'"':/[‐‑‒–—−]/u.test(char)?'-':char.toLowerCase();
function flatten(text){
  let flat='';const at=[];
  for(let i=0;i<text.length;i++){
    const char=plain(text[i]);
    if(char===' '&&flat.endsWith(' '))continue;
    for(const part of char){flat+=part;at.push(i);}
  }
  return {flat,at};
}
// The words of text that quote stands for, exactly as written there, or null.
function locate(text,quote){
  let found=text.includes(quote)?quote:null;
  if(found===null){
    const {flat,at}=flatten(text);
    const bare=quote.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu,'');
    for(const wanted of [flatten(quote).flat.trim(),flatten(bare).flat]){
      const start=wanted?flat.indexOf(wanted):-1;
      if(start<0)continue;
      found=text.slice(at[start],at[start+wanted.length-1]+1);break;
    }
  }
  if(found&&found.length>QUOTE_LIMIT)found=found.slice(0,QUOTE_LIMIT).replace(/\S*$/u,'');
  return found?.trim()||null;
}
// A quotation under the wrong message id is accepted only when it is long enough to
// identify one single message of the same speaker.
export function groundedQuote(messages,ref,role){
  if(typeof ref?.quote!=='string'||!ref.quote.trim())return null;
  const wanted=ref.quote.trim(),named=messages.find(m=>m.id===ref.messageId);
  if(named?.role===role){
    const quote=locate(named.text,wanted);
    if(quote)return {messageId:named.id,quote};
  }
  if((wanted.match(/[\p{L}\p{N}]+/gu)||[]).length<3)return null;
  const holders=messages.filter(m=>m.role===role).map(m=>({messageId:m.id,quote:locate(m.text,wanted)})).filter(m=>m.quote);
  return holders.length===1?holders[0]:null;
}
