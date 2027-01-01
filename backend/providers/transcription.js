'use strict';
// The ears other than Deepgram's: ElevenLabs, OpenAI and any provider described by an
// STT_PROVIDER_<NAME> variable. Deepgram's own requests stay in deepgramTranscription.js
// and liveDictation.js, and every provider's answer takes the shape the app knows from it.
const {EventEmitter} = require('node:events');
const {verifiedAudio} = require('../verifiedAudio');
const catalog = require('../languageCatalog.json');
const config = require('./config');
const {said, fill, address, headers, field} = require('./http');
const {liveSamples} = require('./audio');

const fail = (message, status, code) => Object.assign(new Error(message), {status, code});
const incomplete = detail => Object.assign(fail('Serviciul de transcriere a trimis un răspuns incomplet.', 502, 'STT_RESPONSE_INVALID'), {detail});
// Transcription codes ("no") to the names used in the variables ("nb").
const nameOf = code => (code === 'no' ? 'nb' : code);
// Providers write a language as "no", "nor", "nb-NO" or "norwegian".
function codeOf(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const named = Object.entries({...catalog.support, ...catalog.learning}).find(([, entry]) => entry.name.toLowerCase().split(' ')[0] === value.trim().toLowerCase());
  let code = named?.[0];
  if (!code) try { code = Intl.getCanonicalLocales(value.trim().replaceAll('_', '-'))[0].split('-')[0]; } catch { return undefined; }
  return ['nb', 'nn'].includes(code) ? 'no' : code;
}
const number = value => (Number.isFinite(value) ? value : null);
function form(wav, name, fields) {
  const body = new FormData();
  for (const [key, value] of fields) if (value !== undefined) body.append(key, String(value));
  body.append(name, new Blob([wav], {type: 'audio/wav'}), 'audio.wav');
  return body;
}

// Each one takes {wav, language, languages} and returns {text, languages, words?}. language
// is missing when the learner may have used any of several.
const elevenlabs = {
  label: 'elevenlabs-scribe',
  request: ({wav, language}) => ['https://api.elevenlabs.io/v1/speech-to-text', {headers: {'xi-api-key': config.env('ELEVENLABS_API_KEY')},
    body: form(wav, 'file', [['model_id', config.env('ELEVENLABS_STT_MODEL') || 'scribe_v3'], ['language_code', language], ['tag_audio_events', 'false']])}],
  read: data => ({text: data.text, language: data.language_code,
    words: (Array.isArray(data.words) ? data.words : []).filter(word => word?.type === 'word' && typeof word.text === 'string')
      .map(word => ({text: word.text, start: number(word.start), end: number(word.end), confidence: Number.isFinite(word.logprob) ? Math.exp(word.logprob) : null}))}),
};
const openai = {
  label: 'openai',
  request({wav, language, languages}) {
    const model = config.env('OPENAI_VOICE_STT_MODEL') || 'gpt-transcribe', hints = language ? [language] : languages;
    // gpt-transcribe takes a list of languages; the models before it take one.
    return ['https://api.openai.com/v1/audio/transcriptions', {headers: {Authorization: `Bearer ${config.env('OPENAI_API_KEY')}`},
      body: form(wav, 'file', [['model', model], ['response_format', 'json'], ...(model.startsWith('gpt-transcribe') ? hints.map(code => ['languages[]', code]) : [['language', language]])])}];
  },
  read: data => ({text: data.text, language: data.languages?.[0]?.code}),
};
const described = (name, about) => ({
  label: name,
  request({wav, language}) {
    const values = {model: about.model, language: language && (about.languageCodes?.[nameOf(language)] || language)};
    const sent = headers(about.headers, about.key), url = address(about.url, values);
    if (about.send === 'raw') return [url, {headers: {'Content-Type': 'audio/wav', ...sent}, body: wav}];
    return [url, {headers: sent, body: form(wav, about.fileField || 'file', Object.entries(fill(about.fields || {model: '{model}', language: '{language}'}, values)))}];
  },
  read(data) {
    const path = about.textField || 'text', text = field(data, path);
    if (typeof text !== 'string') throw incomplete(`răspunsul nu are text în câmpul „${path}”; completează „textField”`);
    return {text, language: field(data, about.languageField || 'language')};
  },
});

async function ask(engine, {wav, language, languages, signal, timeout}) {
  const limit = AbortSignal.timeout(timeout);
  const [url, options] = engine.request({wav, language, languages});
  let response;
  try { response = await fetch(url, {method: 'POST', ...options, redirect: 'error', signal: signal ? AbortSignal.any([signal, limit]) : limit}); }
  catch (error) {
    if (signal?.aborted || limit.aborted) throw fail('Transcrierea a durat prea mult. Încearcă din nou.', 504, 'STT_TIMEOUT');
    throw Object.defineProperty(fail('Serviciul de transcriere nu răspunde momentan.', 502, 'STT_NETWORK'), 'cause', {value: error, enumerable: false});
  }
  if (!response.ok) {
    console.warn(JSON.stringify({event: 'transcription_refused', provider: engine.label, status: response.status}));
    const refused = response.status === 429 ? fail('Transcrierea este ocupată. Încearcă din nou peste puțin timp.', 429, 'STT_RATE_LIMIT')
      : [401, 402, 403].includes(response.status) ? fail('Transcrierea nu este disponibilă momentan.', 503, 'STT_PROVIDER_ACCESS')
        : fail('Nu am putut transcrie înregistrarea. Încearcă din nou.', 502, 'STT_PROVIDER_ERROR');
    throw await said(Object.assign(refused, {providerStatus: response.status}), response);
  }
  const data = await response.json().catch(() => null);
  if (!data) throw incomplete('răspunsul nu este JSON');
  const heard = engine.read(data);
  if (typeof heard.text !== 'string') throw incomplete('răspunsul nu are text');
  const spoken = codeOf(heard.language);
  return {text: heard.text.trim().slice(0, 1600), words: heard.words || [], confidence: null, languageCode: spoken || language || null,
    // A requested language is not evidence of what the learner actually spoke.
    languages: !language && spoken ? [{code: spoken}] : [], provider: engine.label};
}

// A whole utterance heard at once, behind the few parts of a Deepgram connection that
// liveDictation.js uses. It collects the audio and answers when the learner is done.
class Recorded extends EventEmitter {
  constructor(engine, language) {
    super();
    Object.assign(this, {engine, language, readyState: 1, parts: [], stopped: new AbortController()});
  }
  send(data) { if (Buffer.isBuffer(data)) this.parts.push(data); else if (String(data).includes('CloseStream')) this.hear(); }
  terminate() { this.readyState = 3; this.stopped.abort(); this.parts = []; }
  async hear() {
    const {signal} = this.stopped;
    let heard = {text: '', seconds: 0};
    try {
      const {wav, seconds} = await verifiedAudio(Buffer.concat(this.parts), 60.25, signal);
      heard = {...await ask(this.engine, {wav, language: this.language, languages: [], signal, timeout: 15_000}), seconds};
    } catch (error) {
      // A touch of the button holds no words; that is an answer, not a failure.
      if (!['STT_DURATION', 'STT_AUDIO_INVALID'].includes(error.code)) return signal.aborted || this.emit('close', 1011);
    }
    if (signal.aborted) return;
    say(this, heard.text, true, heard.seconds);
    this.emit('close', 1000);
  }
}
const say = (socket, text, final, seconds) => socket.emit('message', JSON.stringify({type: 'Results', is_final: final, speech_final: final, start: 0, duration: seconds,
  channel: {alternatives: [{transcript: text.trim()}]}}));

// ElevenLabs hears while the learner speaks. It takes raw samples, so the phone's audio
// is decoded here on its way.
const COMMIT = 30 * 32_000, PART = 16_000, HUSH = Buffer.alloc(3200);
class Realtime extends EventEmitter {
  constructor(language, Socket = require('ws')) {
    super();
    const query = new URLSearchParams({model_id: config.env('ELEVENLABS_LIVE_STT_MODEL') || 'scribe_v3_live', audio_format: 'pcm_16000', language_code: language, commit_strategy: 'manual'});
    Object.assign(this, {readyState: 0, bytes: 0, since: 0, waiting: 0, finished: false});
    this.socket = new Socket('wss://api.elevenlabs.io/v1/speech-to-text/realtime?' + query, {headers: {'xi-api-key': config.env('ELEVENLABS_API_KEY')}, handshakeTimeout: 6000});
    this.socket.on('message', data => this.heard(data));
    this.socket.on('error', error => { this.reason ||= error.message; this.close(1011); });
    this.socket.on('close', () => this.close(1011));
  }
  send(data) {
    if (Buffer.isBuffer(data)) {
      this.decoder ||= liveSamples(samples => this.samples(samples), ok => (ok ? this.finish() : this.close(1011)));
      this.decoder.write(data);
    } else if (String(data).includes('CloseStream')) { if (this.decoder) this.decoder.finish(); else this.close(1000); }
  }
  part(samples, commit) {
    if (this.readyState !== 1) return;
    if (commit) { this.waiting++; this.since = 0; } else this.since += samples.length;
    this.socket.send(JSON.stringify({message_type: 'input_audio_chunk', audio_base_64: samples.toString('base64'), commit, sample_rate: 16000}));
  }
  samples(samples) {
    this.bytes += samples.length;
    for (let at = 0; at < samples.length; at += PART) this.part(samples.subarray(at, at + PART), false);
    // Well before the provider would close a long passage by itself.
    if (this.since >= COMMIT) this.part(HUSH, true);
  }
  finish() {
    this.finished = true;
    if (this.since) this.part(HUSH, true);
    if (!this.waiting) this.close(1000);
  }
  heard(data) {
    let event;
    try { event = JSON.parse(data); } catch { return; }
    const type = event.message_type;
    if (type === 'session_started') { if (this.readyState === 0) { this.readyState = 1; this.emit('open'); } }
    else if (type === 'partial_transcript') { if (event.text) say(this, event.text, false, this.bytes / 32_000); }
    else if (type === 'committed_transcript') this.committed(event.text || '');
    // Too little sound to hold a word: that part is empty, and the rest stands.
    else if (['commit_throttled', 'insufficient_audio_activity'].includes(type)) this.committed('');
    else if (type?.endsWith('error') || ['quota_exceeded', 'rate_limited', 'queue_overflow', 'resource_exhausted', 'session_time_limit_exceeded', 'invalid_request', 'chunk_size_exceeded', 'unaccepted_terms'].includes(type)) {
      console.warn(JSON.stringify({event: 'transcription_refused', provider: 'elevenlabs-live', kind: type}));
      this.reason = type; this.close(1011);
    }
  }
  committed(text) {
    this.waiting = Math.max(0, this.waiting - 1);
    say(this, text, true, this.bytes / 32_000);
    if (this.finished && !this.waiting) this.close(1000);
  }
  close(code) {
    if (this.readyState === 3) return;
    this.terminate();
    this.emit('close', code);
  }
  terminate() {
    this.readyState = 3; this.decoder?.stop();
    try { this.socket.close(); } catch {}
  }
}

// Who hears these languages, or null for Deepgram. A provider of your own that lists its
// languages leaves the others to Deepgram.
function listener(...codes) {
  const chosen = config.active('stt');
  if (chosen.name === 'deepgram') return null;
  if (chosen.custom?.languages && codes.some(code => !chosen.custom.languages.includes(nameOf(code)))) return null;
  const engine = chosen.custom ? described(chosen.name, chosen.custom) : {elevenlabs, openai}[chosen.name];
  return {
    name: chosen.name,
    // The recording is checked and measured here first; only its samples are sent.
    async transcribe({audio, language, detectLanguages, signal}) {
      const several = Array.isArray(detectLanguages);
      const {wav, seconds} = await verifiedAudio(audio, several ? 121 : 60.25, signal);
      return {...await ask(engine, {wav, language: several ? undefined : language, languages: detectLanguages || [], signal, timeout: 20_000}), duration: seconds};
    },
    connect: (language, Socket) => (chosen.name === 'elevenlabs' ? new Realtime(language, Socket) : new Recorded(engine, language)),
  };
}
// Whether anyone can hear this language with the keys on this server.
const hears = language => !!listener(language) ? config.active('stt').name !== 'openai' || !!config.env('OPENAI_API_KEY') : !!config.env('DEEPGRAM_API_KEY');

module.exports = {listener, hears};
