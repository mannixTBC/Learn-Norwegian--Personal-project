// What Nora needs to lead a practical situation to the goal still open, and what the
// learner is told about it at the end. The assessor names the gap in the call it makes
// anyway; everything here only reads, localizes or bounds that answer.
import {supportLanguages} from './languages.mjs';
import {bareAgreement} from './pedagogy.mjs';
import {explanationLanguage} from './languageNotes.mjs';

const advanced=scenario=>/^(?:B2|C)/.test(scenario.level);
const gapKey=support=>'missingIn'+supportLanguages[support];

// Two extra fields per criterion. The support language is part of the field name:
// the model then writes in it instead of in the language of its instructions.
// From B2 a third one: the learner's own words that brought a term of the agreement.
export function withGaps(format,support,scenario){
  const next=structuredClone(format),row=next.json_schema.schema.properties.criteria.items;
  row.properties={...row.properties,declined:{type:'boolean'},[gapKey(support)]:{type:'string'},...(advanced(scenario)?{ownTerm:{type:'string'}}:{})};
  row.required=Object.keys(row.properties);
  return next;
}
export function gapRules(scenario,support){
  const key=gapKey(support),language=supportLanguages[support];
  return [
    'declined: true only when the learner has turned down what this criterion asks for and has not changed their mind: they refused an actual offer, or said themselves that they do not want it. A bare no answers only the partner\'s immediately preceding question. No to a misheard place, amount or name, to a way of paying, to extra help or to whether they have a question is an ordinary answer: it is not declined and does not contradict the criterion.',
    `${key}: an empty string for a met criterion. Otherwise a noun phrase of at most 12 words, ONLY in ${language}, naming just the part the learner has not communicated yet, so that it reads well after "Missing:". Name the kind of information, never the words to say or the correct answer. No gendered form for the learner, no criterion IDs.`,
    'Personal details of the learner\'s own role (name, experience, reasons, preferences) may be invented, taken from the brief or the learner\'s own. A difference from the brief is never a contradiction by itself.',
    'A criterion that is a question or a request is met by any words of the learner that clearly ask for it: a few words without a verb or a question mark are enough ("the ticket, please", "price?"), and so is an answer to the partner\'s invitation that names the subject ("yes, the price"). A bare yes or no is not. Naming the main thing asks for the details that belong to it. When the learner asked for one part and the partner has since told them the other parts as well, nothing is left to ask: met, with the learner\'s question as evidence. A part that neither was asked for nor told stays missing.',
    ...(advanced(scenario)?['At this level a short yes to the partner\'s offer is an agreement when an earlier learner message had already put at least one of its terms on the table (an amount, a date, a duration, a condition, who does what), even if the offer takes it up in a changed form: the criterion is then met by that yes. Such a yes accepts every part of the offer it answers, also the parts the learner never mentioned: do not wait for an explicit acceptance of each part. Cite the yes and that earlier utterance. When only the partner put the whole plan into words, a yes alone does not prove an agreement or a negotiation: missing.',
      'ownTerm: for a criterion that needs an agreement, exact words copied from an EARLIER learner message that put a concrete term of this agreement on the table (an amount, a date, a duration, a priority, who does what) before the partner said it. Empty when the terms came from the partner and the learner only agreed, or when the learner only voiced a general wish. An utterance that is evidence for another criterion counts here too.']:[]),
  ].join('\n');
}
// {goalId:{declined,missing,ownTerm}}. Removes the fields, so the evidence check sees its own contract.
export function takeGaps(result,support,learning){
  const key=gapKey(support),gaps={};
  for(const row of Array.isArray(result?.criteria)?result.criteria:[]){
    if(!row||typeof row!=='object')continue;
    const missing=typeof row[key]==='string'?row[key].trim().replace(/[.\s]+$/u,''):'';
    gaps[row.id]={declined:row.declined===true,missing:usableGap(missing,support,learning)?missing:'',...(typeof row.ownTerm==='string'?{ownTerm:row.ownTerm.trim()}:{})};
    delete row.declined;delete row[key];delete row.ownTerm;
  }
  return gaps;
}
// A phrase this short may share its one small word with another language. A letter that
// only the support language has settles it.
const letters={ro:/[ăâîșț]/iu,pl:/[ąćęłńśźż]/iu,lt:/[ąčęėįšųūž]/iu};
const usableGap=(value,support,learning)=>!!value&&value.length<=200&&!/goal-\d/i.test(value)&&
  (letters[support]?.test(value)||explanationLanguage(value,support,learning)!=='other');

// From B2 a bare yes to a plan that Nora put into words shows understanding, not
// negotiation. A goal the learner already holds is never taken back here, and a yes to
// terms that the learner brought is an agreement: ownTerm must be found in what they said.
const ownWords={ro:'înțelegerea, spusă cu propriile cuvinte',en:'the agreement, in your own words',de:'die Vereinbarung in eigenen Worten',es:'el acuerdo, con palabras propias',
  pl:'ustalenia powiedziane własnymi słowami',lt:'susitarimas, pasakytas savais žodžiais',uk:'домовленість, сказана власними словами',ar:'الاتفاق بكلماتك'};
export function ownTerms(scenario,session,criteria,gaps){
  if(!advanced(scenario))return criteria;
  const said=term=>session.messages.findIndex(message=>message.role==='user'&&plain(message.text).includes(plain(term)||' '));
  const brought=term=>!!term&&!bareAgreement(term)&&said(term)>=0;
  // The model does not always copy that term, or puts it with another goal. Two amounts or
  // longer words of the offer that the learner had said before it show the same.
  const shared=row=>row.context.some(({messageId,quote})=>{
    const at=session.messages.findIndex(message=>message.id===messageId),offer=terms(quote);
    const earlier=[...criteria.filter(c=>c.id!==row.id&&c.status==='met').flatMap(c=>c.evidence.map(ref=>ref.quote)),...Object.values(gaps).map(gap=>gap?.ownTerm)];
    return earlier.some(term=>brought(term)&&said(term)<at&&terms(term).filter(word=>offer.includes(word)).length>=2);
  });
  return criteria.map(row=>{
    const definition=scenario.criteria.find(c=>c.id===row.id),before=session.assessment.find(c=>c.id===row.id);
    if(row.status!=='met'||before?.status==='met'||!definition.requiresPartnerContext||!row.evidence.every(ref=>bareAgreement(ref.quote))||brought(gaps[row.id]?.ownTerm)||shared(row))return row;
    gaps[row.id]={declined:false,missing:ownWords[session.supportLanguage]};
    return {id:row.id,status:'missing',evidence:[],context:[]};
  });
}
// Letters and digits only, for comparing a copied phrase with its source.
const plain=value=>value.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
const terms=value=>words(value).filter(word=>/\d/.test(word)||word.length>=5);
// What is kept with the session for its final screen: the open goals only.
export const openGaps=(criteria,gaps)=>Object.fromEntries(criteria.filter(c=>c.status!=='met'&&gaps[c.id]?.missing).map(c=>[c.id,gaps[c.id].missing]));
export const openGoal=(criteria,gaps)=>criteria.some(c=>c.status!=='met'&&!gaps[c.id]?.declined);

// reply is the reaction, question the turn handed back to the learner. The reaction comes
// first, so it is spoken as early as before.
export const inviteFields={reply:{type:'string'},focusId:{type:'string'},question:{type:'string'},usedFactIds:{type:'array',items:{type:'string'}}};
export function partnerRules(scenario,definition){
  const roles=scenario.locales.en||definition;
  const reversed=scenario.interaction==='reversed';
  return [
    `You are ${roles.partnerRole}. The learner is ${roles.learnerRole}. Say only what your own role would say. Whatever the learner's role does, offers or arranges is done by the learner, never by you.`,
    reversed?'You are the one with the need. Say what troubles you, or why an offer does not suit you, and leave the solution to the learner. Never name, ask for or hint at a solution, option, plan or date the learner has not offered. acceptance, when supplied, only tells you which offers to accept once the learner has made them: never quote it. If the learner only agrees, or asks you what to do, say what still worries you and ask openly what they can do.':'',
    'In assessment, missing names what the learner has not said yet and declined marks what they refused. Both are private.',
    'reply: your reaction, WITHOUT a question. question: ONE question in your role that gives the learner the chance to say what is missing for focusId, without saying it for them'+(reversed?'':'; for a goal with asksYou, ONE invitation to ask you')+'. question is empty only if every open goal is declined.',
    reversed?'':askRule(scenario.learningLanguage),
    unknownRule,
    /^[BC]/.test(scenario.level)?'Ask for the missing part itself, one part at a time, instead of proposing the whole plan and asking for a yes.':'',
    'If your facts tell you to mishear or mistake something, state only the mistaken version, as if you were sure, and ask whether that is right. Never mention the correct one before the learner does.',
    'When a goal is declined, accept it in a few words and do not ask about anything that would only follow from accepting.',
  ].filter(Boolean).join('\n');
}
// Goals that are the learner's own question or request. Naming the subject helps a beginner.
// The form of the invitation, in the course language: left to translate an English one, the
// model turns it into the learner's own question.
const invitations={nb:'Hva vil du vite om …?',en:'What would you like to know about …?',de:'Was möchten Sie über … wissen?',fr:'Que voulez-vous savoir sur … ?',es:'¿Qué desea saber sobre …?',
  pt:'O que deseja saber sobre …?',da:'Hvad vil du gerne vide om …?',it:'Che cosa desidera sapere su …?',sv:'Vad vill du veta om …?',nl:'Wat wilt u weten over …?'};
const askRule=language=>[
  'asksYou in assessment marks a goal that is the learner\'s own question or request to YOU: a price, a time, a place, how something works, a thing or a favour. You know or have it, they do not. When focusId is such a goal, question only invites them, in the form "'+invitations[language]+'" with the subject filled in (use the form of address you already use); for a thing or a favour, what they need from you. Never ask for the information itself: "How much is the ticket?" or "Where do you get it?" is their line, not yours.',
  'Do not give or offer it before they ask, even where your facts tell you to. If they did not ask after an invitation, name the subject more plainly in the next one. No, or not knowing what to say, turns nothing down. Never ask them to confirm something that you have not told them yet.',
  'youTell in assessment marks a goal where the learner repeats back or accepts details that YOU give: missing then names what you have to say first, not something to ask them. As soon as no goal with asksYou is open, state those details from your facts in reply, unless you have already said them, and question only checks whether that is clear or all right. The learner cannot know them: never ask them which, where, when or how much.',
  'A few words are enough to ask: a yes to your invitation that names the subject, or "the ticket, please", asks you for it, whatever its status in assessment. As soon as they ask anything, reply answers every part of it completely, also a part of an earlier question that you left out. Never invite a question whose answer you have given, in this reply or before: go on to another goal.',
].join('\n');
const unknownRule='When the learner asks for something that neither your facts nor the conversation states, say briefly that you do not know. Being likely or usual is not enough, for a yes as well as for a no: whether you take cards, have parking or open on Sunday is unknown unless it is written there.';
// In a reversed situation Nora's facts also hold the solutions she would accept. She does
// not see them until the learner has offered one, so she cannot give them away.
const solution=/^(?:Accept|Reject|Initially reject|What the learner can offer)\b/;
export function partnerFacts(scenario,facts,criteria){
  if(scenario.interaction!=='reversed')return {facts};
  const offered=criteria.find(c=>c.id==='goal-2')?.status==='met';
  const kept=[],acceptance=[];
  for(const fact of facts){
    const parts=fact.text.split(/(?<=[.])\s+(?=[A-Z])/u);
    kept.push({...fact,text:parts.filter(part=>!solution.test(part)).join(' ')});
    acceptance.push(...parts.filter(part=>solution.test(part)));
  }
  return {facts:kept,...(offered&&acceptance.length?{acceptance:acceptance.join(' ')}:{})};
}
// asksYou, youTell: the meanings are English in every course.
export const assessmentFor=(scenario,criteria,gaps)=>criteria.map(c=>({id:c.id,status:c.status,
  ...(c.status!=='met'&&scenario.interaction!=='reversed'&&/\bask\b|\brequest\b/i.test(scenario.criteria.find(d=>d.id===c.id).meaning)?{asksYou:true}:{}),
  ...(c.status!=='met'&&scenario.interaction!=='reversed'&&/^Confirm\b(?!.*\b(?:you will|within the offered)\b)/.test(scenario.criteria.find(d=>d.id===c.id).meaning)?{youTell:true}:{}),
  ...(c.status!=='met'&&gaps[c.id]?.declined?{declined:true}:{}),...(c.status!=='met'&&gaps[c.id]?.missing?{missing:gaps[c.id].missing}:{})}));

// Joins the two fields into the reply that is spoken and saved.
export function joinInvite(value){
  if(!value||typeof value!=='object'||typeof value.question!=='string'||typeof value.reply!=='string')return value;
  const {question,...rest}=value,reply=rest.reply.trim(),next=question.trim();
  return {...rest,reply:!next||reply.includes('?')?reply:[reply,next].filter(Boolean).join(' ')};
}
// Sentences, without breaking at an abbreviation or inside a number. Spanish opens a question
// with its own sign, so the words before it stay with it.
const abbreviation=/(?:^|[\s(])(?:\p{L}|\p{L}\.\p{L}|kl|ca|dr|hr|fr|sr|sra|sig|dott|mr|mrs|ms|st|str|nr|tel|min|maks|max|bl\.a|f\.eks|p\.ex|t\.ex|osv|evt|inkl|bzw|usw|approx|av|avda|prof|ud|uds|núm)\.$/iu;
export function sentences(value){
  const parts=[];
  for(const piece of value.trim().split(/(?<=[.!?…]["”»’)]?)\s+(?=["“«(¿¡]?[\p{Lu}\p{N}¿¡])/u)){
    if(parts.length&&abbreviation.test(parts.at(-1)))parts.push(parts.pop()+' '+piece);
    else if(piece)parts.push(piece);
  }
  return parts;
}
// The question alone, without the reaction it came with. French puts a space before its mark.
export const lastQuestion=value=>typeof value==='string'&&value.trim().length<=240?sentences(value.trim()).findLast(s=>/\?["”»)]?$/u.test(s)&&s.split('?').length===2)||'':'';
// Whether a sentence already said holds at least this share of the new one's words.
const words=value=>[...new Set(value.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[])];
function repeats(value,said,share){
  const own=words(value);
  return sentences(said).some(s=>{const had=words(s);return own.filter(word=>had.includes(word)).length>=own.length*share;});
}
/** The question of the follow-up call, or '' when it only says again what was just said. */
export function newQuestion(value,said){
  const question=lastQuestion(value);
  return question&&!repeats(question,said,.75)?question:'';
}
export const followUpRule='The learner has just heard your line in said. Continue it with question: ONE short question in learningLanguage, in your role, that gives the learner the chance to say what is missing. question holds that question only, without a reaction before it. Do not repeat said, do not answer the question yourself and do not name the solution.';
// Said when no better question is available. Neutral in address, and open: it hands the
// next step to the learner without naming it.
export const openQuestions={nb:'Hvordan går vi videre?',en:'How shall we continue?',de:'Wie machen wir weiter?',fr:'Comment fait-on pour la suite ?',es:'¿Cómo seguimos?',
  pt:'Como continuamos?',da:'Hvordan går vi videre?',it:'Come andiamo avanti?',sv:'Hur går vi vidare?',nl:'Hoe gaan we verder?'};

// The last turn is used and a goal is still open.
export const openClosingFields={asks:{type:'boolean'},source:{type:'string'},reply:{type:'string'}};
export const openClosingRule='This is your last line. asks: true if the learner\'s latest line asks you for information. source: when asks is true, the exact words of your facts, the brief or an earlier line of yours that answer it, copied character by character; empty when none of them does. reply: one short sentence in your role that gives this answer, or reacts to the line when nothing was asked; empty when there is nothing to say. A sentence that ends the conversation is added after yours, so do not say goodbye. No question, no new offer, no promise and no claim that anything was agreed.';
const unknown={nb:'Det vet jeg ikke.',en:'I don’t know, sorry.',de:'Das weiß ich nicht.',fr:'Ça, je ne le sais pas.',es:'Eso no lo sé.',
  pt:'Isso eu não sei.',da:'Det ved jeg ikke.',it:'Questo non lo so.',sv:'Det vet jeg inte.',nl:'Dat weet ik niet.'};
// The answer to the last question, without anything the learner could no longer answer.
// An answer whose source is not in the text Nora has is replaced: she does not know.
export function lastAnswer(value,language,texts){
  if(!value||typeof value.reply!=='string'||value.reply.length>300)return '';
  if(value.asks===true){
    const source=plain(typeof value.source==='string'?value.source:'');
    // A whole brief copied as the source shows nothing.
    if(source.length<3||source.length>200||!texts.some(text=>plain(text).includes(source)))return unknown[language];
  }
  return sentences(value.reply).filter(s=>!/[?¿]/u.test(s)).slice(0,2).join(' ');
}
export const openClosings={nb:'Vi må dessverre avslutte samtalen her. Vi tar resten en annen gang.',en:'I’m afraid we have to end our conversation here. We’ll come back to the rest another time.',
  de:'Wir müssen das Gespräch hier leider beenden. Den Rest klären wir ein anderes Mal.',fr:'Nous devons malheureusement terminer cette conversation ici. Nous verrons le reste une autre fois.',
  es:'Lo siento, tenemos que terminar aquí la conversación. El resto lo vemos en otro momento.',pt:'Infelizmente, temos que encerrar a conversa por aqui. O resto fica para outra hora.',
  da:'Vi må desværre afslutte samtalen her. Vi tager resten en anden gang.',it:'Purtroppo dobbiamo chiudere qui la conversazione. Del resto parleremo un’altra volta.',
  sv:'Vi måste tyvärr avsluta samtalet här. Vi tar resten en annan gång.',nl:'We moeten het gesprek hier helaas afronden. De rest bespreken we een andere keer.'};
