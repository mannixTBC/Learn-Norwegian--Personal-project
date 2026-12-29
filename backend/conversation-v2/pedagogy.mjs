// An exchange must cite something the partner actually introduced and the
// learner's immediate response. The model judges meaning, the server checks
// provenance, chronology, minimal substance and the number of turns.
const words=s=>s.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[];
// Agreement in the ten course languages, as whole phrases in the form words() gives them.
// An answer made only of these says yes and nothing else, in any combination and order.
const agreements=`ok|okay|okei|okej|okey|oké|da
ja|jo|jada|jepp|javisst|greit|absolutt|selvfølgelig|klart|perfekt|enig|jeg er enig|det er greit|helt greit|den er grei|det passer|det passer meg|passer|det er bra|det er fint|det høres bra ut|det høres fint ut|det høres greit ut|høres bra ut|det stemmer|ingen problem|det er i orden|i orden
jep|aftale|det er en aftale|helt sikkert|det lyder godt|det lyder fint|det er godt|det passer mig|det er fint med mig|jeg er enig|intet problem
visst|absolut|självklart|överens|det låter bra|låter bra|det är bra|det passar|det passar mig|det stämmer|jag håller med|inga problem|det blir bra
jawohl|genau|gern|gerne|prima|super|einverstanden|klar|alles klar|in ordnung|das ist in ordnung|passt|das passt|das passt mir|klingt gut|das klingt gut|das ist gut|abgemacht|natürlich|selbstverständlich|stimmt|das stimmt|das geht|geht klar|kein problem
oui|ouais|d accord|je suis d accord|bien sûr|parfait|c est parfait|ça marche|c est bon|ça me va|ça me convient|entendu|volontiers|très bien|exactement|pas de problème|avec plaisir
sí|si|vale|de acuerdo|estoy de acuerdo|claro|claro que sí|perfecto|está bien|me parece bien|muy bien|por supuesto|genial|exacto|me viene bien|sin problema
sim|certo|tudo bem|está bem|tá bem|está bom|tá bom|pode ser|combinado|perfeito|com certeza|concordo|de acordo|ótimo|beleza|exato|sem problema|parece bom
sì|va bene|va benissimo|mi va bene|d accordo|sono d accordo|perfetto|certamente|volentieri|benissimo|esatto|ottimo|nessun problema|mi sembra bene
jawel|akkoord|ik ga akkoord|is goed|dat is goed|dat is prima|dat past|dat past mij|klinkt goed|dat klinkt goed|graag|natuurlijk|perfect|in orde|dat is in orde|afgesproken|zeker|precies|klopt|dat klopt|geen probleem
yes|yeah|yep|sure|of course|sounds good|that sounds good|that s fine|that is fine|that s good|that works|works for me|agreed|i agree|alright|all right|absolutely|exactly|certainly|great|deal|that s right|no problem`.split(/[|\n]/);
// These accompany a yes. Alone they may also answer another question, such as how you are.
const courtesies=`takk|tusen takk|tak|mange tak|tack|tack så mycket|danke|vielen dank|bitte|thanks|thank you|please|merci|merci beaucoup|s il vous plaît|s il te plaît|gracias|muchas gracias|por favor|grazie|grazie mille|per favore|obrigado|obrigada|muito obrigado|muito obrigada|dank je|dank u|dank je wel|dank u wel|bedankt|alstublieft|alsjeblieft
gjerne|gärna|bra|fint|godt|gut|bien|bene|bem|goed|good|fine|det går bra|det går fint|veldig bra|sehr gut|very good|heel goed|molto bene|muito bem
så|da|dann|also|then|so|alors|entonces|allora|então|dan|for meg|for mig|för mig|für mich|mir|pour moi|para mí|per me|para mim|voor mij|for me`.split(/[|\n]/);
const longest=list=>list.slice().sort((a,b)=>b.length-a.length).join('|');
const onlyAgreement=new RegExp('^(?:(?:'+longest([...agreements,...courtesies])+')(?: |$))+$','u');
const someAgreement=new RegExp('(?:^| )(?:'+longest(agreements)+')(?: |$)','u');
const phrase=s=>words(s.normalize('NFC')).slice(0,13).join(' ');
// Says yes and nothing else. bareAgreement also takes a lone "fine" or "thanks", which
// adds nothing to a plan either.
export const assent=s=>onlyAgreement.test(phrase(s))&&someAgreement.test(phrase(s));
export const bareAgreement=s=>onlyAgreement.test(phrase(s));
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
// A met goal that can only be reached by responding to Nora (levelChecks.mjs, reacts)
// proves the exchange as well, when the model leaves it out or misquotes it. A single
// message that covers most goals at once is a monologue, not a reaction.
export function goalExchange(messages,rows,reactionGoals=[]){
  const met=rows.filter(row=>row.status==='met');
  for(const row of met.filter(row=>reactionGoals.includes(row.id)))for(const learner of row.evidence){
    const partner=messages[messages.findIndex(m=>m.id===learner.messageId)-1];
    if(!partner||met.filter(other=>other.evidence.some(ref=>ref.messageId===learner.messageId)).length>3)continue;
    const cited=row.context.find(ref=>ref.messageId===partner.id);
    const proof=exchangeProof(messages,{partner:cited||{messageId:partner.id,quote:partner.text.slice(0,600)},learner});
    if(proof)return proof;
  }
  return null;
}
export const interactionReady=(messages,proof)=>messages.filter(m=>m.role==='user').length>=3&&!!exchangeProof(messages,proof);

// The wording itself, when the model introduced it: 'Another way to ask is: «…»'.
const wording=value=>value.trim().match(/^[^«»“”„"]{3,}:\s*[«“”„"]([^«»“”„"]+)[»“”"][.!]?$/u)?.[1].trim()||value.trim();

export function groundedCoach(messages,value){
  const i=grounded(messages,value,'user');
  if(i<0||!['strength','alternative','practice'].every(k=>typeof value[k]==='string'&&value[k].trim()&&value[k].length<=360)||
    words(value.quote).join(' ')===words(wording(value.alternative)).join(' '))return null;
  return {messageId:messages[i].id,quote:value.quote.trim(),strength:value.strength.trim(),
    alternative:wording(value.alternative),practice:value.practice.trim()};
}

export const pace={
 A1:'Use one concrete idea, familiar nouns and short present-tense phrases. Accept fragments.',
 A2:'Connect familiar actions in time. Let the learner make a simple choice.',
 B1:'Invite a reason, sequence or experience in their own words.',
 B2:'Explore a feasible alternative or consequence and an appropriate register.',
 C1:'Adapt register to the audience and invite a precise qualification or compromise.',
 C2:'Engage with an implicit assumption, irony or ambiguity. Prefer precision to verbosity.',
};
// Match complete phrases, including the support language. A story about
// helping someone is not itself a request for slower speech.
const difficulty=/(?:^| )(?:forstar ikke|ikke sikker|don t understand|dont understand|do not understand|no entiendo|je ne comprends|verstehe nicht|non capisco|nao entendo|forstar inte|begrijp het niet|nu inteleg|nu am inteles|nu stiu ce sa raspund|nie rozumiem|nesuprantu|не розумію|не зрозумів|не зрозуміла|لا افهم|لم افهم)(?: |$)/u;
const requestHelp=/(?:^| )(?:kan du hjelpe meg|kan du gjenta|kan du snakke saktere|kan du hjælpe mig|kan du hjalpa mig|(?:can|could|would) you (?:help|repeat|say that again|slow down)|i need help|help me|ich brauche hilfe|kannst du mir helfen|puedes ayudarme|ayudame|peux tu m aider|puoi aiutarmi|pode me ajudar|kun je me helpen|(?:poti |te rog )?(?:repeta|repeti|reformuleaza|reformulezi)|mai (?:simplu|lent|incet)|ajuta ma|ma poti ajuta|inca o data|spune din nou|bitte wiederholen|mas despacio|powtorz|pomoz mi|pakartok|padek|повтори|допоможи|اعد من فضلك|ساعدني)(?: |$)/u;
const singleHelp=/^(?:hjelp|help|ayuda|hilfe|aide|aiuto|ajuda|hjalp|hjælp|hulp|ajutor|repeat|slower|saktere|gjenta|langsam(?:er)?|repite|pomoc|wolniej|pagalba|повільніше|مساعدة|اعد)(?: please| takk| bitte| te rog)?$/u;
function needsSupport(text){
 const phrase=words(text.normalize('NFD').replace(/\p{M}/gu,'')).join(' ');
 return difficulty.test(phrase)||requestHelp.test(phrase)||singleHelp.test(phrase);
}
export function pacing(session,messages,level){
  const responses=messages.filter(m=>m.role==='user').slice(-3);
  const recentHelp=session.help?.some(h=>h.kind!=='translation'&&h.turn>=session.turnCount-1);
  const stuck=recentHelp||needsSupport(responses.at(-1)?.text||'');
  const flowing=responses.length>=2&&responses.slice(-2).every(m=>words(m.text).length>=(level.startsWith('A')?3:6))&&
    !session.feedback?.languageNotes?.some(n=>responses.slice(-2).some(m=>m.id===n.messageId));
  return {levelGuide:pace[level],pace:stuck?'simplify':flowing?'extend_if_successful':'steady'};
}
export const partnerStyle='Respond first to a concrete detail or feeling, with warmth and no stock praise. Answer direct questions. When appropriate simply react and leave room for initiative instead of interviewing. Never push for personal disclosure. Recast one clear error naturally in your own reply, without interrupting or announcing a correction. When a relevant phrase reappears later, give space to use it unaided. The latest explicit change of mind supersedes an earlier decision. Check ambiguity once. Never treat a refusal as consent. If pace is simplify, slow down, rephrase with familiar words and one small step. If extend_if_successful, only after two successful turns invite a slightly richer contribution within this level and situation. Do not raise the bar for completion.';
