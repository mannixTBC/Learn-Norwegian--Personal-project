// Did the learner of a final level test use the course language, at the level tested?
// Goals say what was communicated; this says how. The model rates each learner message
// once; the server combines the ratings and backs them with courseLanguage.mjs.
import {inAnotherLanguage,inCourseLanguage,inNeighbourLanguage} from './courseLanguage.mjs';
import {smallSlip} from './grammarSlips.mjs';

export const LANGUAGE_RATINGS=['at_level','below_level','too_short','other_language'];
// Learner turns left to recover once every goal is met and only the language is missing.
export const LANGUAGE_CHANCES=3;
const WINDOW=6;
// From B1 up a pass also needs most of the whole test in the course language. One reply
// in another language, such as a question for help, never counts against the learner.
const FOREIGN_SHARE=.4;
const expected={
 A1:'Isolated words, fragments, missing words and frequent basic errors are normal and at_level when a patient listener understands them. below_level only when the message is mostly unintelligible.',
 A2:'Short simple sentences with frequent errors are normal. below_level when the message is nearly all isolated words or uninflected fragments, with no real sentence.',
 B1:'Connected everyday sentences; errors in gender, prepositions, word order and an occasional verb form are normal and at_level. below_level when it is telegraphic: most verbs left uninflected or missing, or small grammar words missing in most clauses, even if the meaning is clear.',
 B2:'Clear, mostly complete sentences. Occasional errors in gender, prepositions or word order are normal and at_level. below_level when basic grammar (verb forms, agreement, articles, word order) fails in most clauses.',
 C1:'Well-formed, flexible sentences in a suitable tone; rare slips are normal and at_level, and so is a correct plain sentence. below_level when basic errors recur (missing articles or verbs, wrong verb forms), so that the message reads as elementary.',
 C2:'Precise, controlled language; isolated slips are normal and at_level, and so is a correct plain sentence. below_level when basic errors recur or the message reads as elementary.',
};
export const languageRules=level=>[
 'language rates HOW learner messages are written in learningLanguage. It is separate from the criteria: a goal expressed in poor but understandable learningLanguage stays met, and content never improves a rating. A message that is not in learningLanguage never demonstrates a criterion.',
 'language: exactly one entry for every id in unratedMessages, each message judged on its own. First list in mistakes up to four certain grammar mistakes: wrong copies the exact wrong words of that message, one to four words, and right is the correct form. Never list style, punctuation, capitalization or a form that is also correct. Then choose the rating that these mistakes justify.',
 'mistakes only supports the rating and is never shown to the learner. Every mistake that you list there for the latest learner message also needs its own entry in languageNotes, the most serious first, even when the rating is at_level.',
 `Ratings for level ${level}: ${expected[level]}`,
 'too_short: a few correct words, a greeting, a brief correct reply or words copied from the partner, which say nothing about the level. A short but correct message is never below_level. other_language: written mainly in another language than learningLanguage. For source voice ignore punctuation, capitalization, names and single odd words. When torn between at_level and below_level choose at_level.',
].join('\n');

const wordCount=text=>(text.match(/[\p{L}\p{N}]+/gu)||[]).length;
// The rating that counts for a message. Clear evidence about which language it is in
// outranks the model; three words or fewer cannot show that a level is missed.
function settled(message,rating,course){
  if(inAnotherLanguage(message.text,course))return 'other_language';
  if(rating==='other_language'&&attempted(message.text,course))return 'below_level';
  if(rating==='below_level'&&wordCount(message.text)<=3)return 'too_short';
  return rating;
}
// The model alone, or word counts alone, do not tell a neighbouring language apart; both
// together do. Everything else that looks like the course language is the learner's attempt.
const attempted=(text,course)=>inCourseLanguage(text,course)&&!inNeighbourLanguage(text,course);
const ratingOf=(ratings,id)=>(ratings||[]).find(row=>row.messageId===id)?.rating;

// Usually only the newest; more for a session from before ratings existed, or after a
// rating was left out.
export function unratedMessages(messages,ratings){
  return messages.filter(m=>m.role==='user'&&!ratingOf(ratings,m.id)).slice(-8).map(m=>m.id);
}
// The rating a list of mistakes calls for. The model finds the mistakes of a telegraphic
// message reliably but does not always draw the conclusion. From B1 up, two or more in
// so few words are below the level; one, or two in a long message, are normal. Up to B2
// articles, gender, prepositions and word order do not count: a complete sentence with
// such slips is at the level, and the model already sees when most small words are missing.
const density={B1:.18,B2:.18,C1:.15,C2:.15};
function graded(message,row,level,course){
  if(row.rating!=='at_level'||!density[level]||!Array.isArray(row.mistakes))return row.rating;
  const found=new Set(row.mistakes.filter(item=>typeof item?.wrong==='string'&&typeof item.right==='string'&&item.wrong.trim()
    &&item.wrong.trim().toLowerCase()!==item.right.trim().toLowerCase()&&message.text.toLowerCase().includes(item.wrong.trim().toLowerCase())
    &&!(level.startsWith('B')&&smallSlip(item.wrong,item.right,course))).map(item=>item.wrong.trim().toLowerCase()));
  return found.size>=2&&found.size/wordCount(message.text)>=density[level]?'below_level':row.rating;
}
// Known message ids and known ratings only; the first rating of a message stays.
export function mergeRatings(messages,ratings,added,level,course){
  const merged=[...(ratings||[])];
  for(const row of Array.isArray(added)?added:[])
  {
    const message=messages.find(m=>m.role==='user'&&m.id===row?.messageId);
    if(message&&LANGUAGE_RATINGS.includes(row.rating)&&!ratingOf(merged,message.id))merged.push({messageId:message.id,rating:graded(message,row,level,course)});
  }
  return merged;
}
// Whether a quotation may count towards a goal of a level test: a mixed message still
// counts for the part written in the course language.
export function inTestedLanguage(messages,ref,course,ratings){
  const message=messages.find(m=>m.id===ref.messageId);
  return !!message&&(settled(message,ratingOf(ratings,message.id),course)!=='other_language'||attempted(ref.quote,course));
}
// at_level, below_level, other_language or insufficient; null when nothing is known,
// as in sessions from before ratings existed. A tie goes to the learner, and only the
// last messages decide, so a weak start can be made good.
export function languageStatus(scenario,messages,ratings){
  const learner=messages.filter(m=>m.role==='user'),course=scenario.learningLanguage;
  if(!learner.length)return null;
  const advanced=!scenario.level.startsWith('A');
  const rated=learner.map(m=>({text:m.text,rating:settled(m,ratingOf(ratings,m.id),course)}));
  const known=rated.filter(m=>m.rating),judged=known.filter(m=>m.rating!=='too_short').slice(-WINDOW);
  const other=judged.filter(m=>m.rating==='other_language').length,below=judged.filter(m=>m.rating==='below_level').length;
  // Brief replies in the course language say nothing about the level, but they are replies
  // in the course language: one question for help between them is not most of the test. Two or more foreign
  // replies already count as too many at half.
  const replies=judged.length<WINDOW?known.length:known.length-known.indexOf(judged[0]);
  // Together, replies too short to recognise one by one can still show another language.
  // One already recognised is counted above; joined in, a long one would outweigh the rest.
  const joined=rated.slice(-WINDOW).filter(m=>m.rating!=='other_language').map(m=>m.text).join(' ');
  if(other*2>replies||other>1&&other*2===replies||inAnotherLanguage(joined,course))return 'other_language';
  const foreign=known.filter(m=>m.rating==='other_language').length;
  if(advanced&&foreign>1&&foreign>=FOREIGN_SHARE*learner.length)return 'other_language';
  if(below&&(other+below)*2>judged.length)return 'below_level';
  if(judged.length>other)return 'at_level';
  return known.length?(advanced?'insufficient':'at_level'):null;
}
export const languageBlocks=status=>['below_level','other_language','insufficient'].includes(status);

// In-role guidance for Nora while the language is what is missing.
export function languageCue(latest,recovering){
  if(latest==='other_language')return 'The newest learner message is not in learningLanguage. In role, say in one short simple sentence that you did not understand and ask them to say it in learningLanguage, then ask your question again in simpler words.\n';
  if(recovering)return 'Every topic is covered, but the learner has not yet shown enough of their own language. Return focusId empty. Do not say goodbye. Pick one thing already discussed and ask one open in-role question about it that invites an answer in two or three full sentences. Never mention language, level, mistakes or a test.\n';
  return '';
}

// First sentences of the report when the language is why the test was not passed. The
// server writes them, so that every app version explains the result correctly.
const notices={
 other_language:{
  ro:'Nu ai promovat testul, pentru că prea multe răspunsuri au fost în altă limbă decât cea a cursului. Reia testul și răspunde în limba cursului.',
  en:'You did not pass because too many of your answers were in a language other than the course language. Retake the test and answer in the course language.',
  de:'Du hast den Test nicht bestanden, weil zu viele deiner Antworten in einer anderen Sprache als der Kurssprache waren. Wiederhole den Test und antworte in der Kurssprache.',
  es:'No has aprobado porque demasiadas respuestas estaban en un idioma distinto del que estudias en el curso. Repite la prueba y responde en el idioma del curso.',
  pl:'Test nie został zaliczony, ponieważ zbyt wiele odpowiedzi było w innym języku niż język kursu. Powtórz test i odpowiadaj w języku kursu.',
  lt:'Testas neišlaikytas, nes per daug atsakymų buvo ne kurso kalba. Pakartok testą ir atsakyk kurso kalba.',
  uk:'Тест не складено, бо забагато відповідей були не мовою курсу. Пройди тест ще раз і відповідай мовою курсу.',
  ar:'لم تنجح في الاختبار لأن عددًا كبيرًا جدًا من إجاباتك كان بلغة غير لغة الدورة. أعد الاختبار وأجب بلغة الدورة.'},
 below_level:{
  ro:'Nu ai promovat testul: te-ai făcut înțeles, dar limba folosită este încă sub nivelul testat. Exersează recomandările de mai jos, apoi reia testul.',
  en:'You did not pass: you made yourself understood, but your language is still below the level tested. Practise the recommendations below, then retake the test.',
  de:'Du hast den Test nicht bestanden: Man versteht dich, aber deine Sprache liegt noch unter dem geprüften Niveau. Übe die Empfehlungen unten und wiederhole dann den Test.',
  es:'No has aprobado: se entiende lo que dices, pero tu manejo del idioma todavía está por debajo del nivel de la prueba. Practica las recomendaciones de abajo y repite la prueba.',
  pl:'Test nie został zaliczony: można cię zrozumieć, ale twój język jest jeszcze poniżej sprawdzanego poziomu. Przećwicz poniższe zalecenia i powtórz test.',
  lt:'Testas neišlaikytas: tave galima suprasti, bet kalba dar nesiekia tikrinamo lygio. Pasipraktikuok pagal toliau pateiktas rekomendacijas ir pakartok testą.',
  uk:'Тест не складено: тебе можна зрозуміти, але твоя мова ще нижча за рівень тесту. Попрацюй над рекомендаціями нижче й пройди тест ще раз.',
  ar:'لم تنجح في الاختبار: كلامك مفهوم، لكن لغتك ما زالت دون المستوى المطلوب. تدرّب على التوصيات أدناه ثم أعد الاختبار.'},
 insufficient:{
  ro:'Nu ai promovat testul, pentru că răspunsurile au fost prea scurte ca să arate nivelul tău. Reia testul și răspunde în propoziții complete.',
  en:'You did not pass because your answers were too short to show your level. Retake the test and answer in full sentences.',
  de:'Du hast den Test nicht bestanden, weil deine Antworten zu kurz waren, um dein Niveau zu zeigen. Wiederhole den Test und antworte in ganzen Sätzen.',
  es:'No has aprobado porque tus respuestas han sido demasiado cortas para mostrar tu nivel. Repite la prueba y responde con frases completas.',
  pl:'Test nie został zaliczony, ponieważ odpowiedzi były zbyt krótkie, by pokazać twój poziom. Powtórz test i odpowiadaj pełnymi zdaniami.',
  lt:'Testas neišlaikytas, nes atsakymai buvo per trumpi, kad parodytų tavo lygį. Pakartok testą ir atsakyk pilnais sakiniais.',
  uk:'Тест не складено, бо відповіді були надто короткі, щоб показати твій рівень. Пройди тест ще раз і відповідай повними реченнями.',
  ar:'لم تنجح في الاختبار لأن إجاباتك كانت أقصر من أن تُظهر مستواك. أعد الاختبار وأجب بجمل كاملة.'},
};
export const languageNotice=(status,supportLanguage)=>notices[status]?.[supportLanguage]||'';

// Skill ratings that the result allows. Returns the corrected ratings; the report is
// asked for again when it needs correcting, and corrected here if it still does.
export function consistentRatings(ratings,{passed,language}){
  const next={...ratings};
  if(language==='other_language')for(const id of Object.keys(next))next[id]='insufficient';
  else if(languageBlocks(language)){
    for(const id of ['vocabulary','grammar','coherence'])if(next[id]==='strong')next[id]='developing';
    if(language==='below_level'&&next.vocabulary!=='needs_work')next.grammar='needs_work';
  }else if(passed)for(const id of Object.keys(next))if(['needs_work','insufficient'].includes(next[id]))next[id]='developing';
  return next;
}
