// An exchange must cite something the partner actually introduced and the
// learner's immediate response. The model judges meaning, the server checks
// provenance, chronology, minimal substance and the number of turns.
const words=s=>s.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[];
export const assent=s=>/^(?:ja|javisst|yes|yeah|ok(?:ay)?|oui|sí|si|sim|certo|sure|greit|absolutt|da|ja (?:takk|tak|tack|danke|graag)|yes please|oui merci|sí gracias|va bene|sim obrigado)$/u.test(words(s).join(' '));
function grounded(messages,ref,role){
  if(typeof ref?.quote!=='string'||ref.quote.length>600||!ref.quote.trim())return -1;
  return messages.findIndex(m=>m.role===role&&m.id===ref.messageId&&m.text.includes(ref.quote.trim()));
}
export function exchangeProof(messages,pair){
  const i=grounded(messages,pair?.partner,'assistant'),j=grounded(messages,pair?.learner,'user');
  if(i<1||j!==i+1||messages[i].id==='opening'||assent(pair.learner.quote)||
     words(pair.partner.quote).length<2||words(pair.learner.quote).length<2||
     words(messages[i].text).join(' ')===words(messages[j].text).join(' '))return null;
  return {partner:{messageId:messages[i].id,quote:pair.partner.quote.trim()},
    learner:{messageId:messages[j].id,quote:pair.learner.quote.trim()}};
}
export const interactionReady=(messages,proof)=>messages.filter(m=>m.role==='user').length>=3&&!!exchangeProof(messages,proof);

export function groundedCoach(messages,value){
  const i=grounded(messages,value,'user');
  if(i<0||!['strength','alternative','practice'].every(k=>typeof value[k]==='string'&&value[k].trim()&&value[k].length<=360)||
    words(value.quote).join(' ')===words(value.alternative).join(' '))return null;
  return {messageId:messages[i].id,quote:value.quote.trim(),strength:value.strength.trim(),
    alternative:value.alternative.trim(),practice:value.practice.trim()};
}

export const pace={
 A1:'Use one concrete idea, familiar nouns and short present-tense phrases. Accept fragments.',
 A2:'Connect familiar actions in time. Let the learner make a simple choice.',
 B1:'Invite a reason, sequence or experience in their own words.',
 B2:'Explore a feasible alternative or consequence and an appropriate register.',
 C1:'Adapt register to the audience and invite a precise qualification or compromise.',
 C2:'Engage with an implicit assumption, irony or ambiguity. Prefer precision to verbosity.',
};
export function pacing(session,messages,level){
  const responses=messages.filter(m=>m.role==='user').slice(-3);
  const recentHelp=session.help?.some(h=>h.kind!=='translation'&&h.turn>=session.turnCount-1);
  const stuck=recentHelp||/(?:forstår ikke|ikke sikker|don.t understand|no entiendo|je ne comprends|verstehe nicht|non capisco|não entendo|förstår inte|begrijp het niet|hjelp|help|ayuda|hilfe|aide|aiuto|ajuda|hjälp|hjælp|hulp)/iu.test(responses.at(-1)?.text||'');
  const flowing=responses.length>=2&&responses.slice(-2).every(m=>words(m.text).length>=(level.startsWith('A')?3:6))&&
    !session.feedback?.languageNotes?.some(n=>responses.slice(-2).some(m=>m.id===n.messageId));
  return {levelGuide:pace[level],pace:stuck?'simplify':flowing?'extend_if_successful':'steady'};
}
export const partnerStyle='Respond first to a concrete detail or feeling, with warmth and no stock praise. Answer direct questions. When appropriate simply react and leave room for initiative instead of interviewing. Never push for personal disclosure. Recast one clear error naturally in your own reply, without interrupting or announcing a correction. When a relevant phrase reappears later, give space to use it unaided. The latest explicit change of mind supersedes an earlier decision. Check ambiguity once. Never treat a refusal as consent. If pace is simplify, slow down, rephrase with familiar words and one small step. If extend_if_successful, only after two successful turns invite a slightly richer contribution within this level and situation. Do not raise the bar for completion.';
