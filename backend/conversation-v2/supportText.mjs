// Feedback is written in the support language. The model sometimes lets words of the
// language being learned slip into it ("Verbet primește …"). This names the fields so that
// it writes in the right language, and finds the words that slipped in all the same.
import {supportLanguages,learningLanguages} from './languages.mjs';
import {courseWords} from './courseLanguage.mjs';

// The support language as part of a field's own name: asked for a plain "comment" the
// model drifts towards the language of the conversation.
export const inSupport=(name,support)=>name+'In'+supportLanguages[support];
const suffix=new RegExp('In(?:'+Object.values(supportLanguages).join('|')+')$');
// The same answer with the plain names that the rest of the server uses.
export function plainFields(value){
  if(Array.isArray(value))return value.map(plainFields);
  if(!value||typeof value!=='object')return value;
  return Object.fromEntries(Object.entries(value).map(([key,item])=>[key.replace(suffix,''),plainFields(item)]));
}
export const supportRule=(learningLanguage,support)=>`Fields whose name ends in ${supportLanguages[support]} are for the learner to read: use only real ${supportLanguages[support]} words there, grammar terms included, never a ${learningLanguages[learningLanguage]} word with a ${supportLanguages[support]} ending. Every ${learningLanguages[learningLanguage]} word, form or example that you mention stands in quotation marks.`;

// What stands in quotation marks is an example and may be in the course language.
export const withoutQuotes=value=>value.replace(/„[^”“"]*[”“"]|“[^”]*”|”[^”]*”|«[^»]*»|"[^"]*"|‘[^’]*’|(?<!\p{L})'[^']*'(?!\p{L})/gu,' ');
const fold=word=>word.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
// Grammar terms, the words that slip in most: feedback is about them.
const terms={
  nb:'verbet verbene substantivet adjektivet preposisjonen artikkelen setningen setning ordet ordene formen ordstilling ordstillingen entall flertall bestemt ubestemt spørsmålet spørsmål svaret uttrykket klokkeslett',
  da:'verbet verberne udsagnsordet navneordet substantivet adjektivet tillægsordet præpositionen forholdsordet artiklen sætningen sætning ordet ordene formen ordstilling ordstillingen nutid datid ental flertal spørgsmålet spørgsmål svaret udtrykket',
  sv:'verbet verben substantivet adjektivet prepositionen artikeln meningen ordet orden formen ordföljd ordföljden bestämd obestämd frågan fråga svaret uttrycket',
  de:'satz nebensatz hauptsatz wort wörter wortstellung artikel mehrzahl einzahl frage antwort ausdruck verben substantiv adjektiv präposition vergangenheit gegenwart',
  nl:'werkwoord werkwoorden zin zinnen woord woorden woordvolgorde lidwoord voorzetsel bijvoeglijk zelfstandig vraag antwoord uitdrukking enkelvoud meervoud',
  en:'sentence sentences word words tense noun nouns verb verbs adjective question answer plural singular phrase',
  es:'oración oraciones verbo verbos palabra palabras sustantivo adjetivo preposición artículo pregunta respuesta frase plural singular',
  pt:'oração frase frases verbo verbos palavra palavras substantivo adjetivo preposição artigo pergunta resposta plural singular',
  fr:'phrase phrases verbe verbes mot mots nom adjectif préposition question réponse pluriel singulier conjugué',
  it:'frase frasi verbo verbi parola parole sostantivo aggettivo preposizione articolo domanda risposta plurale singolare',
};
const own={ro:'verbe verb plural singular adjectiv substantiv prezent articol',pl:'',uk:'',lt:'',ar:'',de:'verb verbs plural singular nomen'};
const sets=Object.fromEntries(Object.entries(terms).map(([language,list])=>[language,new Set(list.split(' ').map(fold))]));
// Common words of feedback, which tell the languages apart. Words several of them share cancel out.
const common={
  ro:'este sunt și sau pentru că în din care nu se la cu după când verbul folosești folosește trebuie aici mai o un forma prima corect corectă înainte apoi spune iar deoarece trecut substantivul propoziția',
  en:'the is are and or of to in that this with after when use used here not it verb you form because before noun should needs comes past word means',
  de:'der die das ist sind und oder für dass nicht mit nach wenn hier ein eine wird man verb steht form du weil vor im den dem bei muss heißt vergangenheit deutschen',
  es:'el los las es son y o para que no se con después cuando aquí un una usa verbo forma porque antes en del debe pasado palabra significa se',
  pl:'jest są i lub dla że nie się po z gdy kiedy tutaj czasownik forma używamy używa bo przed w na do to ponieważ należy rzeczownik oznacza zdaniu przeszły tym być',
  lt:'yra ir arba kad ne su po kai čia veiksmažodis forma vartojama vartojamas nes prieš į iš tai reikia todėl būtasis laikas daiktavardis reiškia sakinyje turi būti kuris vartok',
  nb:'er og eller for at ikke det som med etter når her en et på verbet brukes bruker du fordi før til skal må står norsk setning fortid betyr vi',
  da:'er og eller for at ikke det som med efter når her en et på verbet bruges bruger du fordi før til skal må står dansk sætning datid betyder vi',
  sv:'är och eller för att inte det som med efter när här en ett på verbet används använder du eftersom före till ska måste står svenska mening betyder vi',
  nl:'is zijn en of voor dat niet het met na wanneer hier een de op werkwoord gebruikt gebruik je omdat staat moet van verleden zin betekent wordt',
  fr:'est sont et ou pour que ne pas le la les avec après quand ici un une verbe utilise forme parce avant dans du des on il faut passé mot signifie se',
  it:'è sono e o per che non si il la gli con dopo quando qui un una verbo usa forma perché prima nel di del deve passato parola significa',
  pt:'é são e ou para que não se o os as com depois quando aqui um uma verbo usa forma porque antes em no na do da deve passado palavra significa',
};
export const feedbackWords=Object.fromEntries(Object.entries(common).map(([language,list])=>[language,new Set(list.split(' '))]));
const folded=Object.fromEntries(Object.entries(feedbackWords).map(([language,words])=>[language,new Set([...words].map(fold))]));
const known=support=>word=>courseWords(support)?.has(word)||sets[support]?.has(word)||folded[support]?.has(word)||own[support]?.split(' ').includes(word);
/** Words of the course language that stand outside quotation marks in a text for the learner. */
export function strayWords(value,support,learning){
  if(typeof value!=='string')return [];
  const words=withoutQuotes(value).match(/\p{L}[\p{L}\p{M}]*/gu)||[];
  // Cyrillic and Arabic texts have no Latin words of their own, except names and abbreviations.
  if(support==='uk'||support==='ar')return [...new Set(words.filter(word=>/^\p{Script=Latin}/u.test(word)&&/^\p{Ll}{2}/u.test(word)))];
  const mine=known(support),foreign=words.filter(word=>word.length>2&&!mine(fold(word)));
  // One ordinary word may exist in both languages by chance; a grammar term or two words do not.
  const plain=foreign.filter(word=>courseWords(learning).has(fold(word)));
  const found=foreign.filter(word=>sets[learning].has(fold(word))||new Set(plain.map(fold)).size>1&&plain.includes(word));
  return [...new Set(found)];
}
