'use strict';
// Tries the chosen providers with one very small request each, before the server takes
// any learner. A provider that is set up wrongly is left aside with the reason in the
// logs, and the default one works instead. Nothing is tried while the defaults are in use.
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const {spokenBy} = require('./speech');
const {listener} = require('./transcription');
const {thinker} = require('./llm');

const NAMES = {tts: 'Vocea', stt: 'Urechile', reply: 'Creierul, în conversații', chat: 'Creierul, în lecții', feedback: 'Creierul, la feedbackul vocal'};
const wrong = detail => Object.assign(new Error(detail), {detail});
const sample = () => fs.readFileSync(path.join(__dirname, 'sample.aac'));
const isMp3 = audio => audio.toString('latin1', 0, 3) === 'ID3' || (audio[0] === 0xff && (audio[1] & 0xe6) === 0xe2);
const languageFor = (chosen, usual) => (chosen.custom?.languages && !chosen.custom.languages.includes(usual) ? chosen.custom.languages[0] : usual);

async function say(chosen, signal, {language = languageFor(chosen, 'nb'), role = 'nora'} = {}) {
  const {audio} = await spokenBy(chosen, language).render({text: 'Hei!', role, signal});
  if (!isMp3(audio)) throw wrong('sunetul primit nu este MP3; scrie în „format” ce trimite providerul, de exemplu wav');
}
const tries = {
  tts: say,
  async stt(chosen, signal) {
    const language = languageFor(chosen, 'en'), code = language === 'nb' ? 'no' : language, ears = listener(code);
    await ears.transcribe({audio: sample(), language: code, signal});
    if (chosen.name === 'elevenlabs') await live(ears.connect(code), signal);
  },
  async reply(chosen, signal) { await think('reply', signal); },
  async chat(chosen, signal) { await think('chat', signal); },
  async feedback(chosen, signal) { await think('feedback', signal); },
};

// The way the app dictates: the same recording, heard while it is sent.
const live = (socket, signal) => new Promise((resolve, reject) => {
  const stop = () => { socket.terminate(); reject(Object.assign(new Error('timeout'), {name: 'TimeoutError'})); };
  signal.addEventListener('abort', stop, {once: true});
  socket.on('open', () => { socket.send(sample()); socket.send('CloseStream'); });
  socket.on('close', code => {
    signal.removeEventListener('abort', stop);
    if (code === 1000) return resolve();
    const status = Number(/response: (\d{3})/.exec(socket.reason || '')?.[1]) || undefined;
    reject(Object.assign(new Error('live'), {providerStatus: status, said: socket.reason,
      ...(['auth_error', 'quota_exceeded', 'unaccepted_terms', 'invalid_request', 'input_error'].includes(socket.reason) ? {detail: 'transcrierea în timp real este refuzată'} : {})}));
  });
});

// The same kind of request the tutors make. The form has every rule theirs use, because
// some providers accept a simple form and refuse those.
const FORM = {type: 'object', additionalProperties: false, required: ['reply', 'kind', 'notes', 'score'],
  $defs: {note: {anyOf: [{type: 'null'}, {type: 'object', additionalProperties: false, required: ['quote'], properties: {quote: {type: 'string'}}}]}},
  properties: {reply: {type: 'string', minLength: 1, maxLength: 240}, kind: {type: 'string', enum: ['met', 'missing']},
    notes: {type: 'array', minItems: 0, maxItems: 3, items: {$ref: '#/$defs/note'}}, score: {type: ['integer', 'null']}}};
async function think(role, signal) {
  const client = thinker(role) || require('../openai').getOpenAI();
  const body = {...require('../textModel').textModelSettings(role), store: false, max_completion_tokens: 300, ...(role === 'reply' ? {} : {temperature: 0.35}),
    messages: [{role: 'system', content: 'You check that a connection works. Answer in JSON.'}, {role: 'user', content: 'Write the word Hei in the field "reply". kind is met, notes is empty and score is null.'}],
    response_format: {type: 'json_schema', json_schema: {name: 'connection_check', strict: true, schema: FORM}}};
  let text = '', reason;
  const options = {signal, timeout: 15_000, maxRetries: 0};
  if (role === 'reply') {
    for await (const part of await client.chat.completions.create({...body, stream: true, stream_options: {include_usage: true}}, options)) {
      text += part.choices?.[0]?.delta?.content || ''; reason = part.choices?.[0]?.finish_reason || reason;
    }
  } else ({message: {content: text}, finish_reason: reason} = (await client.chat.completions.create(body, options)).choices[0]);
  if (reason === 'length') throw wrong('modelul se oprește înainte să termine răspunsul; pune un număr mai mare la „extraTokens”');
  let answer;
  try { answer = JSON.parse(text); } catch {}
  if (typeof answer?.reply !== 'string') throw wrong('modelul nu răspunde în forma cerută; încearcă "json": "object" sau alt model');
}

const causes = error => { const all = []; for (let at = error; at && all.length < 5; at = at.cause) all.push(at); return all; };
// The model services' own libraries put the provider's status beside its headers.
const statusOf = error => error.providerStatus ?? (error.headers ? error.status : undefined);
const lostAddress = error => causes(error).some(one => ['ENOTFOUND', 'ERR_TLS_CERT_ALTNAME_INVALID'].includes(one.code) || /redirect/i.test(one.message || ''));
// A wrong key, address, model or field stays wrong; a busy or slow provider does not.
const lasting = error => !!error.detail || lostAddress(error) || ['STT_RESPONSE_INVALID', 'AUDIO_DECODE'].includes(error.code) || [400, 401, 402, 403, 404, 405, 410, 413, 415, 422].includes(statusOf(error));

function explain(error) {
  const status = statusOf(error);
  const why = error.detail || (lostAddress(error) ? 'adresa din „url” nu există sau trimite în altă parte'
    : [401, 403].includes(status) ? 'cheia nu este acceptată sau nu are acces'
      : status === 402 ? 'contul nu mai are credit'
        : [404, 405, 410].includes(status) ? 'adresa, modelul sau vocea nu există'
          : [400, 413, 415, 422].includes(status) ? 'providerul nu acceptă cererea: modelul, vocea sau un câmp este scris greșit'
            : status === 429 ? 'limita de cereri a fost atinsă'
              : status ? 'providerul are o problemă acum' : error.code === 'AUDIO_DECODE' ? 'sunetul primit nu se poate citi; verifică „format”' : 'nu a răspuns la timp');
  return why + (status ? ` (cod ${status})` : '') + quoted(error);
}
// Only these requests, which hold nothing of a learner, may show what the provider said.
function quoted(error) {
  let text = String(error.said || (statusOf(error) && error.message) || '').replace(/\s+/g, ' ').trim();
  for (const [name, value] of Object.entries(process.env)) if (/KEY|SECRET|TOKEN|PASSWORD/i.test(name) && value?.length > 5) text = text.replaceAll(value.trim(), '***');
  return text ? `. Răspunsul lui: ${text.slice(0, 300)}` : '';
}

const label = ({name, model}) => (model ? `${name}/${model}` : name);
async function tried(title, chosen, part, attempt) {
  const started = Date.now();
  try { await attempt; return `${title}: ${label(chosen)}, verificat în ${((Date.now() - started) / 1000).toFixed(1)} s`; }
  catch (error) {
    if (!lasting(error)) return `${title}: ${label(chosen)}, rămâne ales, dar la verificare ${explain(error)}`;
    config.refuse(part, explain(error));
    return `${title}: ${label(chosen)} NU merge: ${explain(error)}. Folosesc ${label(config.standard(part))} până corectezi și repornești.`;
  }
}

const VOICES = {nora: 'Nora', female: 'femeie', male: 'bărbat'};
const placeName = ({language, role}) => (!language ? VOICES[role] : role ? `${language} (${VOICES[role]})` : language);
// One line for each provider named in VOICE_TTS_MIX, tried once for each place it was given.
async function checkMix(timeout) {
  let mixed;
  try { mixed = config.mixed(); }
  catch (error) { return [`Vocile alese separat: NU le pot folosi. ${error.detail} Folosesc ${label(config.active('tts'))}.`]; }
  return Promise.all(mixed.map(({name, where, chosen, detail}) => {
    const title = `Vocea pentru ${where.map(placeName).join(', ')}`;
    if (detail) return `${title}: NU pot folosi ${name}. ${detail} Folosesc ${label(config.standard('tts'))}.`;
    if (name === 'cartesia') return `${title}: cartesia`;
    const signal = AbortSignal.timeout(timeout);
    // One after another: some accounts accept very few requests at a time.
    return tried(title, chosen, 'tts:' + name, where.reduce((before, place) => before.then(() => say(chosen, signal, place)), Promise.resolve()));
  }));
}

async function checkProviders({log = console.log, timeout = 15_000} = {}) {
  const problems = new Map(config.problems().map(({part, detail}) => [part, detail])), shared = new Map();
  const mix = checkMix(timeout);
  const lines = await Promise.all(config.PARTS.map(async part => {
    const chosen = config.active(part), standard = config.standard(part);
    if (problems.has(part)) return `${NAMES[part]}: NU pot folosi ce ai ales. ${problems.get(part)} Folosesc ${label(standard)}.`;
    if (label(chosen) === label(standard)) return `${NAMES[part]}: ${label(chosen)}`;
    const signal = AbortSignal.timeout(timeout);
    // Lessons and feedback ask in the same way; one answer serves both.
    const key = ['chat', 'feedback'].includes(part) ? label(chosen) : part;
    if (!shared.has(key)) shared.set(key, tries[part](chosen, signal));
    return tried(NAMES[part], chosen, part, shared.get(key));
  }));
  lines.splice(1, 0, ...await mix);
  for (const line of lines) log('PROVIDERI | ' + line);
  return lines;
}

module.exports = {checkProviders};
if (require.main === module) {
  require('dotenv').config(); require('dotenv').config({path: '.env.local'});
  checkProviders().then(() => process.exit(0), error => { console.error(error.message); process.exit(1); });
}
