'use strict';
// Who speaks, who listens and who thinks. All of it is chosen with variables on the
// server; with none of them set, the server works exactly as before they existed.
//
//   VOICE_TTS_PROVIDER   cartesia (default), elevenlabs, openai or a name of your own
//   VOICE_STT_PROVIDER   deepgram (default), elevenlabs, openai or a name of your own
//   LLM_MODEL            provider/model for everything Nora thinks and writes
//   LLM_REPLY_MODEL, LLM_CHAT_MODEL, LLM_FEEDBACK_MODEL   the same, for one task only
//
// A name of your own is described as JSON in TTS_PROVIDER_<NAME>, STT_PROVIDER_<NAME>
// or LLM_PROVIDER_<NAME>. Keys are never written there, only the name of the variable
// that holds them. The guide is docs/PROVIDERI.md in the app's repository.
//
// A choice that cannot work is reported once and the default provider is used instead,
// so a typing mistake never leaves the learners without a voice.
const catalog = require('../languageCatalog.json');

const NAME = /^[a-z][a-z0-9_]{1,30}$/;
const LANGUAGES = new Set([...Object.keys(catalog.learning), ...Object.keys(catalog.support)]);
const ROLES = ['nora', 'female', 'male'];
const BUILT_IN = {
  TTS: {cartesia: ['CARTESIA_API_KEY'], elevenlabs: ['ELEVENLABS_API_KEY'], openai: ['OPENAI_API_KEY']},
  STT: {deepgram: ['DEEPGRAM_API_KEY'], elevenlabs: ['ELEVENLABS_API_KEY'], openai: ['OPENAI_API_KEY']},
  LLM: {openai: ['OPENAI_API_KEY'], anthropic: ['ANTHROPIC_API_KEY'], gemini: ['GEMINI_API_KEY']},
};
const FIELDS = {
  TTS: ['url', 'keyVariable', 'headers', 'body', 'model', 'format', 'sampleRate', 'audioField', 'voices', 'languages', 'languageCodes'],
  STT: ['url', 'keyVariable', 'headers', 'send', 'fileField', 'fields', 'model', 'textField', 'languageField', 'languages', 'languageCodes'],
  LLM: ['url', 'keyVariable', 'headers', 'model', 'json', 'tokensField', 'extraTokens', 'extra', 'drop'],
};
const FORMATS = ['mp3', 'wav', 'pcm', 'ogg', 'flac', 'aac'];

// detail is for the person who runs the server; learners only ever see the message.
const problem = detail => Object.assign(new Error('Serviciul nu este configurat corect.'), {status: 503, code: 'PROVIDER_CONFIG', detail});
const env = name => process.env[name]?.trim() || undefined;
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && !!value.trim();

// The same text is read many times per conversation but parsed once.
const parsed = new Map();
function json(variable) {
  const raw = env(variable);
  if (!raw) return undefined;
  const known = parsed.get(variable);
  if (known?.raw === raw) return known.value;
  let value;
  try { value = JSON.parse(raw); }
  catch { throw problem(`${variable} nu este scrisă corect (JSON). Verifică ghilimelele drepte ", virgulele și acoladele.`); }
  if (!isObject(value)) throw problem(`${variable} trebuie să înceapă cu { și să se termine cu }.`);
  parsed.set(variable, {raw, value});
  return value;
}

// {"default": "id", "nb": {"nora": "id", "female": "id", "male": "id"}, "ro": "id"}
function checkVoices(voices, variable) {
  if (!isObject(voices)) throw problem(`${variable}: lista vocilor trebuie scrisă între acolade.`);
  for (const [language, entry] of Object.entries(voices)) {
    if (language !== 'default' && !LANGUAGES.has(language)) throw problem(`${variable}: „${language}” nu este o limbă cunoscută. Folosește ${[...LANGUAGES].join(', ')} sau default.`);
    if (isText(entry)) continue;
    if (!isObject(entry) || !Object.keys(entry).length || Object.entries(entry).some(([role, id]) => !ROLES.includes(role) || !isText(id)))
      throw problem(`${variable}: la „${language}” scrie o voce sau {"nora": "...", "female": "...", "male": "..."}.`);
  }
  return voices;
}
// A role without a voice of its own uses Nora's, then whichever the language has.
function voiceFrom(voices, language, role) {
  for (const entry of [voices?.[language], voices?.default]) {
    if (isText(entry)) return entry.trim();
    const id = entry && (entry[role] || entry.nora || entry.female || entry.male);
    if (id) return id.trim();
  }
  return undefined;
}

function checkUrl(value, variable) {
  let url;
  // Placeholders may stand in the address; they are filled in and encoded later.
  try { url = new URL(String(value).replace(/\{\w+\}/g, 'x')); } catch {}
  if (!url || url.protocol !== 'https:' || url.username || url.password) throw problem(`${variable}: „url” trebuie să fie adresa completă, începând cu https://.`);
}
function checkTexts(value, field, variable) {
  if (value !== undefined && (!isObject(value) || Object.values(value).some(entry => !isText(entry)))) throw problem(`${variable}: „${field}” trebuie să conțină doar texte.`);
}

const names = kind => [...Object.keys(BUILT_IN[kind]), ...Object.keys(process.env)
  .filter(name => name.startsWith(`${kind}_PROVIDER_`) && env(name)).map(name => name.slice(kind.length + 10).toLowerCase())];

// A provider of your own, read and checked. Returns its description with the key's value beside it.
function definition(kind, name) {
  const variable = `${kind}_PROVIDER_${name.toUpperCase()}`;
  const value = json(variable);
  if (!value) throw problem(`Providerul „${name}” nu există. Cunoscute: ${names(kind).join(', ')}. Ca să adaugi altul, creează variabila ${variable}.`);
  const unknown = Object.keys(value).filter(field => !FIELDS[kind].includes(field));
  if (unknown.length) throw problem(`${variable}: câmp necunoscut „${unknown[0]}”. Poți folosi: ${FIELDS[kind].join(', ')}.`);
  checkUrl(value.url, variable);
  checkTexts(value.headers, 'headers', variable);
  checkTexts(value.languageCodes, 'languageCodes', variable);
  if (value.model !== undefined && !isText(value.model)) throw problem(`${variable}: „model” trebuie să fie un text.`);
  if (value.languages !== undefined && (!Array.isArray(value.languages) || !value.languages.length || value.languages.some(language => !LANGUAGES.has(language))))
    throw problem(`${variable}: „languages” trebuie să fie o listă, de exemplu ["nb", "en"].`);
  let key;
  if (value.keyVariable !== undefined) {
    // A key pasted here by mistake must not be repeated in the logs.
    if (!/^[A-Z][A-Z0-9_]{2,60}$/.test(value.keyVariable)) throw problem(`${variable}: „keyVariable” este numele variabilei în care ai pus cheia, de exemplu ${name.toUpperCase()}_API_KEY. Nu scrie cheia aici.`);
    key = env(value.keyVariable);
    if (!key) throw problem(`${variable}: lipsește variabila ${value.keyVariable}, cu cheia providerului.`);
  }
  if (kind === 'TTS') {
    if (value.format !== undefined && !FORMATS.includes(value.format)) throw problem(`${variable}: „format” poate fi ${FORMATS.join(', ')}.`);
    if (value.format === 'pcm' && !(Number.isInteger(value.sampleRate) && value.sampleRate >= 8000 && value.sampleRate <= 48000)) throw problem(`${variable}: pentru formatul pcm scrie și „sampleRate”, de exemplu 24000.`);
    if (value.body !== undefined && !isObject(value.body)) throw problem(`${variable}: „body” trebuie scris între acolade.`);
    if (value.body && !JSON.stringify(value.body).includes('{text}')) throw problem(`${variable}: în „body” trebuie să apară {text}, locul în care punem replica.`);
    checkVoices(value.voices ?? {}, variable);
    for (const language of value.languages || LANGUAGES) for (const role of ROLES)
      if (!voiceFrom(value.voices, language, role)) throw problem(`${variable}: lipsește vocea pentru „${language}”. Adaugă în „voices” o voce default sau una pentru această limbă.`);
  }
  if (kind === 'STT') {
    if (value.send !== undefined && !['form', 'raw'].includes(value.send)) throw problem(`${variable}: „send” poate fi form sau raw.`);
    checkTexts(value.fields, 'fields', variable);
  }
  if (kind === 'LLM') {
    if (value.json !== undefined && !['schema', 'object'].includes(value.json)) throw problem(`${variable}: „json” poate fi schema sau object.`);
    if (value.tokensField !== undefined && !['max_tokens', 'max_completion_tokens'].includes(value.tokensField)) throw problem(`${variable}: „tokensField” poate fi max_tokens sau max_completion_tokens.`);
    if (value.extraTokens !== undefined && !(Number.isInteger(value.extraTokens) && value.extraTokens >= 0 && value.extraTokens <= 32000)) throw problem(`${variable}: „extraTokens” trebuie să fie un număr între 0 și 32000.`);
    if (value.extra !== undefined && !isObject(value.extra)) throw problem(`${variable}: „extra” trebuie scris între acolade.`);
    if (value.drop !== undefined && (!Array.isArray(value.drop) || value.drop.some(entry => !isText(entry)))) throw problem(`${variable}: „drop” trebuie să fie o listă de nume.`);
  }
  return {...value, key};
}

// The provider behind a name: one of the built-in ones, or a description of your own.
function provider(kind, given) {
  const name = given.toLowerCase().replaceAll('-', '_');
  if (!NAME.test(name)) throw problem(`„${given}” nu poate fi nume de provider. Folosește litere mici fără diacritice, cifre și _.`);
  if (!Object.hasOwn(BUILT_IN[kind], name)) return {name, custom: definition(kind, name)};
  for (const variable of BUILT_IN[kind][name]) if (!env(variable)) throw problem(`Pentru ${name} lipsește variabila ${variable}.`);
  return {name};
}

// What the voice providers built into the server need besides their key.
function checkBuiltInVoices({name, custom}) {
  const variable = `${name.toUpperCase()}_VOICES`, voices = custom ? undefined : json(variable);
  if (voices) checkVoices(voices, variable);
  if (name !== 'elevenlabs') return;
  for (const language of LANGUAGES) for (const role of ROLES) if (!elevenLabsVoice(language, role))
    throw problem('Pentru elevenlabs alege vocile: pune ELEVENLABS_FEMALE_VOICE_ID și ELEVENLABS_VOICE_ID (bărbat), sau ELEVENLABS_VOICES pentru voci diferite pe limbi.');
}
const elevenLabsVoice = (language, role) => voiceFrom(json('ELEVENLABS_VOICES'), language, role)
  || (role === 'male' ? env('ELEVENLABS_VOICE_ID') : env('ELEVENLABS_FEMALE_VOICE_ID'));

// provider/model, or only the name of a provider of your own that states its model.
const LLM_ROLES = {reply: 'LLM_REPLY_MODEL', chat: 'LLM_CHAT_MODEL', feedback: 'LLM_FEEDBACK_MODEL'};
function model(role) {
  const variable = env(LLM_ROLES[role]) ? LLM_ROLES[role] : 'LLM_MODEL', value = env(variable);
  if (!value) return {name: 'openai'};
  const slash = value.indexOf('/');
  const chosen = provider('LLM', slash < 0 ? value : value.slice(0, slash));
  const named = slash < 0 ? chosen.custom?.model : value.slice(slash + 1).trim();
  if (!named || named.length > 120) throw problem(`${variable} trebuie scrisă provider/model, de exemplu ${chosen.name}/numele-modelului.`);
  return {...chosen, model: named};
}

const PARTS = {
  tts: {variables: ['VOICE_TTS_PROVIDER'], read() {
    const chosen = env('VOICE_TTS_PROVIDER');
    // Cartesia's own voices are in cartesiaVoiceCatalog.json.
    if (!chosen || chosen.toLowerCase() === 'cartesia') return PARTS.tts.standard();
    const found = provider('TTS', chosen);
    checkBuiltInVoices(found);
    return found;
  }, standard: () => ({name: 'cartesia'})},
  stt: {variables: ['VOICE_STT_PROVIDER'], read() {
    const chosen = env('VOICE_STT_PROVIDER');
    // Deepgram reports a missing key itself, with the answers the app already knows.
    return !chosen ? PARTS.stt.standard() : chosen.toLowerCase() === 'deepgram' ? {name: 'deepgram'} : provider('STT', chosen);
  }, standard: () => ({name: env('DEEPGRAM_API_KEY') ? 'deepgram' : 'openai'})},
  ...Object.fromEntries(Object.entries(LLM_ROLES).map(([role, variable]) => [role, {variables: [variable, 'LLM_MODEL'], read: () => model(role), standard: () => ({name: 'openai'})}])),
};

// Part -> why its chosen provider is not used, found when the server tried it at the start.
const refused = new Map();
const reported = new Set();
function report(part) {
  if (reported.has(part)) return;
  reported.add(part);
  // The reason is in the lines written when the server starts (check.js).
  console.error(JSON.stringify({event: 'provider_refused', part, using: PARTS[part].standard().name}));
}

// The provider in use for a part: the chosen one, or the default when that cannot work.
function active(part) {
  if (refused.has(part)) return PARTS[part].standard();
  try { return PARTS[part].read(); }
  catch (error) {
    if (error.code !== 'PROVIDER_CONFIG') throw error;
    report(part);
    return PARTS[part].standard();
  }
}
function refuse(part, detail) { refused.set(part, detail); report(part); }

// Every choice that is not in force, and why.
function problems() {
  const found = [];
  for (const part of Object.keys(PARTS)) {
    let detail = refused.get(part);
    if (!detail) try { PARTS[part].read(); } catch (error) { if (error.code !== 'PROVIDER_CONFIG') throw error; detail = error.detail; }
    if (detail) found.push({part, detail});
  }
  return found;
}

module.exports = {active, standard: part => PARTS[part].standard(), problems, refuse, voiceFrom, elevenLabsVoice, json, env, problem, LANGUAGES, ROLES, PARTS: Object.keys(PARTS),
  reset() { refused.clear(); reported.clear(); }};
