// Corrections of one learner message: what the model is asked for, and what of its
// answer may be shown. The same rules serve free conversation, situations and level tests.
import {errorKinds} from './memoryPolicy.mjs';
import {supportLanguages} from './languages.mjs';
import {feedbackWords as lists,inSupport,withoutQuotes} from './supportText.mjs';

export const NOTES_LIMIT = 3;
const string = {type:'string'};
// The support language is part of the field's own name: asked for a plain "explanation"
// the model often writes it in the language being learned.
export const explanationField = support => inSupport('explanation',support);
// quoteIs comes after the suggestion: the model compares both before it decides
// whether the learner was wrong at all.
export const noteItem = support => {
  const properties = {messageId:string,quote:string,suggestion:string,
    quoteIs:{type:'string',enum:['wrong','also_accepted','style_only']},
    kind:{type:'string',enum:[...errorKinds,'subordinate_clause_word_order','verb_form','verb_construction',
      'article_or_gender','plural','adjective_form','case','preposition','pronoun','vocabulary','spelling','other']},[explanationField(support)]:string};
  return {type:'object',properties,required:Object.keys(properties),additionalProperties:false};
};

// Forms that are often "corrected" although the standard language has both.
const accepted = {
  nb:'han and ham as an object; feminine nouns with either gender (ei/en bok, boka/boken); past forms in -et and -a; the possessive before or after the noun',
  da:'both comma systems; har or er with a verb of movement where the meaning allows both; the present tense for the future',
  sv:'ska/skall, sa/sade, la/lade; de and dem written as dom in informal chat',
  de:'the present tense for something still true or for the future; Perfekt or Präteritum for the past',
  nl:'either order of the verbs at the end of a clause (heeft gedaan, gedaan heeft); u heeft/hebt, je kan/kunt, je wil/wilt',
  en:'British and American spelling, words and past forms; singular they; contractions; the present for fixed plans',
  fr:'on for nous; informal negation without ne; the present or futur proche for the future; both the older and the 1990 spelling',
  es:'the pronoun before the first verb or attached to the infinitive; present perfect or preterite as regions differ; le for a man as an object; regional words; the subject pronoun kept or left out',
  pt:'Brazilian and European forms; a gente for nós; the pronoun before or after the verb; tu or você',
  it:'the present for the future; passato prossimo or remoto as regions differ; gli for loro; the subject pronoun kept or left out',
};
// How people say yes to a price, a time or an offer. None of them is better than another.
const agreeing = {
  nb:'det er greit, det er fint, det går fint, det går bra',
  da:'det er fint, det er i orden, det går fint, det er helt okay',
  sv:'det går bra, det är bra, det är okej, det blir bra',
  de:'das ist in Ordnung, das ist gut, das passt, das geht',
  nl:'dat is goed, dat is prima, dat is oké, dat kan',
  en:"that's fine, that's OK, that works",
  fr:'ça va, ça me va, c’est bon, d’accord',
  es:'está bien, vale, me parece bien, de acuerdo',
  pt:'está bom, está bem, tudo bem, pode ser',
  it:'va bene, per me va bene, d’accordo',
};
// In German or Spanish the present also covers what began earlier and goes on ("desde el
// lunes"); English and the Scandinavian languages need the perfect there.
const ongoing = {de:1,nl:1,es:1,fr:1,it:1,pt:1};
export const tenseRule = learningLanguage => 'Tense, checked last: when a past event is explained or described by a state that can still be true now (someone is ill, something is broken, someone lives or works there), the present tense of that state is RIGHT and not a mistake, whatever tense the main clause has. '
  +(ongoing[learningLanguage] ? 'The same holds for something that has gone on since a named day or for some time and still does. ' : 'Something that has gone on since a named day or for some time still needs the perfect. ')
  +'The past event itself needs a past tense.';
export const notesRule = (learningLanguage,learning,support) => [
  `languageNotes: the real mistakes in the latest learner message only (the last transcript entry), zero to ${NOTES_LIMIT}, ONE entry per mistake, the most serious first.`,
  'Order of importance: first anything that changes or blurs the meaning, a wrong, missing or misplaced verb, a wrong tense or auxiliary; then agreement, case, gender and articles; then prepositions, small words, spelling. When there are more mistakes than entries leave out the least important.',
  `messageId and quote: an exact substring of that message, only the words that must change, at most 600 characters; never the whole message when a part is enough. suggestion: those words corrected in natural ${learning}; keep every word that was right.`,
  `quoteIs: judge the quote again next to your suggestion. wrong ONLY if a careful examiner of ${learning} would mark it as an error in this context. also_accepted if the standard language allows both, or the learner's tense, form or word order can be right in some reading (a state that still holds may stay in the present). style_only if yours is merely nicer or more formal. Leave out what is not wrong.`,
  `Accepted, never a mistake: ${accepted[learningLanguage]}; every usual way to accept a price, time or offer, also with the price or time itself as the subject (${agreeing[learningLanguage]}).`,
  'A verb left in the infinitive or the bare stem where a finite form is needed, and a verb that does not agree with its subject, is always wrong and always listed, however clear the meaning is. Quote then only the words around the verb and leave the rest of the sentence as it was: replacing an understandable word by a more idiomatic one is no part of that correction.',
  `kind: the kind of mistake. ${explanationField(support)}: one or two short sentences in ${support==='ar'?'Modern Standard Arabic':supportLanguages[support]} giving the reason; only quoted ${learning} examples stay in ${learning}, always in quotation marks; grammar terms are in ${supportLanguages[support]}. Name the rule that was broken; never say only that yours sounds more natural.`,
  tenseRule(learningLanguage)+' Such a present is also_accepted.',
  'Do not invent mistakes and do not infer pronunciation from text. In typed text ignore a missing capital at the start of a sentence and missing punctuation. For source voice ignore case, punctuation, word division and uncertain transcriptions, especially names and numbers. A message or word in the support language is not a mistake. When unsure or when nothing is wrong, use an empty array.',
].join('\n');

// The model's rows with the plain field the rest of the server uses. A row that the
// model itself does not call wrong is not a correction.
export const readNotes = notes => (Array.isArray(notes)?notes:[]).flatMap(note => {
  if (!note || typeof note!=='object' || note.quoteIs!==undefined && note.quoteIs!=='wrong') return [];
  const named = Object.keys(note).find(key => key.startsWith('explanationIn'));
  const {quoteIs,...rest} = note;
  if (!named) return [rest];
  const {[named]:explanation,...plain} = rest;
  return [{...plain,explanation}];
});

// Whether every quote can be found at a place of its own. The same letters elsewhere in
// the message are no overlap: "i" and "liker" are two corrections.
export function separatePlaces(message,quotes) {
  const places = quote => {
    const all = [];
    for (let at = message.indexOf(quote); at>=0; at = message.indexOf(quote,at+1)) all.push([at,at+quote.length]);
    const joined = i => /[\p{L}\p{N}]/u.test(message[i]||'');
    const whole = all.filter(([from,to]) => !(joined(from-1)&&joined(from)) && !(joined(to-1)&&joined(to)));
    return whole.length ? whole : all;
  };
  const fits = (rest,taken) => !rest.length || places(rest[0]).some(([from,to]) =>
    taken.every(([a,b]) => to<=a || from>=b) && fits(rest.slice(1),[...taken,[from,to]]));
  return fits(quotes,[]);
}

const letters = value => value.normalize('NFC').toLowerCase().replace(/[\s\p{P}]/gu,'');
// Punctuation that separates or ends sentences. An apostrophe or a hyphen belongs to the word.
const words = value => value.normalize('NFC').replace(/[.,!?;:…¿¡"“”„«»]/gu,' ').replace(/\s+/gu,' ').trim();
const digits = value => value.replace(/\D/g,'');
// Whether a suggestion corrects nothing. Dictated text has no spelling of its own:
// case, spacing and punctuation come from the recognizer, and so do numbers. In typed
// text spacing ("fotball kamp") and capitals ("hund") are the learner's; only
// punctuation and the capital that opens a sentence are not worth a correction.
export function sameWords(quote,suggestion,message) {
  if (message.source==='voice') return letters(quote)===letters(suggestion) || digits(quote)!==digits(suggestion);
  const a = words(quote), b = words(suggestion);
  if (a===b) return true;
  const before = message.text.slice(0,Math.max(0,message.text.indexOf(quote))).trimEnd();
  const opens = !before || /[.!?…]["”»')\]]*$/u.test(before);
  const [first='',...rest] = a, [other='',...others] = b;
  return opens && rest.join('')===others.join('') && first.toLowerCase()===other.toLowerCase();
}

const scripts = {uk:/\p{Script=Cyrillic}/gu,ar:/\p{Script=Arabic}/gu};
// 'support', 'other' or 'unsure'. Quoted examples stay in the course language and do not count.
export function explanationLanguage(value,support,learning) {
  const own = withoutQuotes(value);
  if (scripts[support]) {
    const inScript = (own.match(scripts[support])||[]).length, all = (own.match(/\p{L}/gu)||[]).length;
    return !all ? 'unsure' : inScript>all/2 ? 'support' : 'other';
  }
  const found = own.toLowerCase().match(/\p{L}+/gu)||[];
  const score = language => found.filter(word => lists[language].has(word)).length;
  const mine = score(support), theirs = Math.max(...[learning,'en'].filter(language => language!==support).map(score));
  return mine===theirs ? 'unsure' : mine>theirs ? 'support' : 'other';
}
