'use strict';
const voices = require('./providers/speech');

// Public library voice: Lars — Casual Conversationalist (Norwegian).
const LARS_VOICE_ID = 'd6dca1b6-cdd8-4e9c-823c-e03979261740';
const audioCache = new Map();
const MAX_CACHE_BYTES = 20 * 1024 * 1024;
let cacheBytes = 0;
const fail = (message, status) => Object.assign(new Error(message), {status});
const whole = (value, fallback) => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback);

// The provider's files begin with a stretch of silence. Whole MP3 frames are
// removed from the start, never part of one; a header frame that only describes
// the file is kept. Anything unexpected returns the audio untouched.
function withoutLead(audio, milliseconds) {
  if (!(milliseconds > 0) || audio.length < 64) return audio;
  let at = 0;
  if (audio.toString('latin1', 0, 3) === 'ID3')
    at = 10 + ((audio[6] & 127) << 21 | (audio[7] & 127) << 14 | (audio[8] & 127) << 7 | (audio[9] & 127));
  const rates = [44100, 48000, 32000];
  const kbps = {1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], 2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]};
  function frame(offset) {
    if (offset + 4 > audio.length || audio[offset] !== 0xff || (audio[offset + 1] & 0xe0) !== 0xe0) return null;
    const version = (audio[offset + 1] >> 3) & 3, layer = (audio[offset + 1] >> 1) & 3;
    const bitrate = audio[offset + 2] >> 4, rate = (audio[offset + 2] >> 2) & 3, padding = (audio[offset + 2] >> 1) & 1;
    if (version === 1 || layer !== 1 || bitrate === 0 || bitrate === 15 || rate === 3) return null;
    const first = version === 3, hz = rates[rate] / (first ? 1 : version === 2 ? 2 : 4);
    const size = Math.floor((first ? 144 : 72) * kbps[first ? 1 : 2][bitrate] * 1000 / hz) + padding;
    return size > 4 && offset + size <= audio.length ? {size, seconds: (first ? 1152 : 576) / hz} : null;
  }
  const head = frame(at);
  if (!head) return audio;
  const text = audio.toString('latin1', at, at + Math.min(head.size, 64));
  const start = text.includes('Xing') || text.includes('Info') ? at + head.size : at;
  let cut = start, removed = 0;
  while (true) {
    const next = frame(cut);
    if (!next) return audio;
    if ((removed + next.seconds) * 1000 > milliseconds) break;
    removed += next.seconds; cut += next.size;
  }
  // What is left must still begin with a frame.
  return cut > start && frame(cut) ? Buffer.concat([audio.subarray(0, start), audio.subarray(cut)]) : audio;
}

// Opens the connection to the voice provider while a reply is still being written,
// so the first sentence does not wait for it. Sends no text and costs no speech.
function warmLessonSpeech() {
  if (voices.warm()) return;
  if (!process.env.CARTESIA_API_KEY || process.env.CARTESIA_WARM === 'false') return;
  fetch('https://api.cartesia.ai/', {method: 'HEAD', signal: AbortSignal.timeout(3000)}).then(response => response.body?.cancel(), () => {});
}

async function lessonSpeech({text, voice = 'male', slow = false, locale = 'no-NO', voiceId: selectedVoiceId, stream = false, signal}) {
  if (typeof text !== 'string' || !text.trim()) throw fail('Lipsește textul pentru pronunție.', 400);
  if (text.length > 3000) throw fail('Textul este prea lung pentru un singur fragment audio.', 413);
  const role = voice === 'female' || voice === 'nora' ? voice : 'male';
  const transcript = text.trim();
  // Another provider chosen on the server speaks instead, with its own voice for the role.
  const other = voices.speaker(locale, role);
  if (other) {
    const speed = other.speed(role, slow), cacheKey = JSON.stringify([other.name, other.voice(role), other.model(), locale, speed, transcript]);
    const ready = audioCache.get(cacheKey);
    if (ready) return complete(ready, other.name + '-cache', role);
    const made = await other.render({text: transcript, role, speed, stream, signal});
    if (made.body) return {stream: passing(made.body, cacheKey, 'Vocea a returnat un fragment audio gol.'), headers: audioHeaders(other.name, role)};
    remember(cacheKey, made.audio);
    return complete(made.audio, other.name, role);
  }
  const key = process.env.CARTESIA_API_KEY;
  const voiceId = selectedVoiceId || (role !== 'male'
    ? process.env.CARTESIA_FEMALE_VOICE_ID || process.env.CARTESIA_VOICE_ID
    : process.env.CARTESIA_MALE_VOICE_ID || LARS_VOICE_ID);
  if (!key || !voiceId) throw fail('Vocile Cartesia pentru lecții nu sunt configurate.', 503);
  const model = process.env.CARTESIA_LESSON_MODEL_ID || 'sonic-3.6-2026-08-27';
  const version = process.env.CARTESIA_API_VERSION || '2026-08-14';
  const speed = slow ? 0.75 : (role === 'male' ? 0.94 : 0.85);
  // Smaller files reach the phone sooner. Unset, the format is as before.
  const bitRate = whole(process.env.CARTESIA_LESSON_BIT_RATE, 128000), sampleRate = whole(process.env.CARTESIA_LESSON_SAMPLE_RATE, 44100);
  const lead = stream ? 0 : whole(process.env.CARTESIA_TRIM_LEAD_MS, 0);
  const cacheKey = JSON.stringify([voiceId, model, version, locale, speed, transcript, bitRate, sampleRate, lead]);
  let audio = audioCache.get(cacheKey);
  const cached = Boolean(audio);
  if (!audio) {
    const response = await fetch('https://api.cartesia.ai/tts/bytes', {
      method: 'POST',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000),
      headers: {Authorization: `Bearer ${key}`, 'Cartesia-Version': version,
        'Content-Type': 'application/json', Accept: 'audio/mpeg'},
      body: JSON.stringify({model_id: model, transcript, voice: voiceId, locale,
        output_format: {container: 'mp3', sample_rate: sampleRate, bit_rate: bitRate},
        generation_config: {speed}}),
    });
    // Never expose provider responses, credentials or submitted lesson text in errors.
    // The status alone: no provider text, credentials or lesson text.
    if (!response.ok) console.warn(JSON.stringify({event:'lesson_speech_refused',status:response.status,characters:transcript.length}));
    if (!response.ok) throw fail('Cartesia nu a putut genera replica. Încearcă din nou.', 502);
    if (stream) return {stream: passing(response.body, cacheKey, 'Cartesia a returnat un fragment audio gol.'), headers: audioHeaders('cartesia', role)};
    audio = Buffer.from(await response.arrayBuffer());
    if (!audio.length) throw fail('Cartesia a returnat un fragment audio gol.', 502);
    audio = withoutLead(audio, lead);
    remember(cacheKey, audio);
  }
  return complete(audio, cached ? 'cartesia-cache' : 'cartesia', role);
}

const audioHeaders = (provider, role) => ({'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, max-age=86400',
  'X-Audio-Provider': provider, 'X-Audio-Voice': role});
const complete = (audio, provider, role) => ({audio, headers: {...audioHeaders(provider, role), 'Content-Length': String(audio.length)}});

function remember(cacheKey, audio) {
  if (audio.length > MAX_CACHE_BYTES) return;
  while (audioCache.size >= 100 || cacheBytes + audio.length > MAX_CACHE_BYTES) {
    const oldest = audioCache.keys().next().value;
    cacheBytes -= audioCache.get(oldest).length;
    audioCache.delete(oldest);
  }
  // Concurrent requests for the same line may have filled the entry meanwhile.
  cacheBytes -= audioCache.get(cacheKey)?.length || 0;
  audioCache.set(cacheKey, audio);
  cacheBytes += audio.length;
}

// The provider's audio, passed on as it arrives and kept once it is complete.
async function* passing(body, cacheKey, empty) {
  const parts = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size <= MAX_CACHE_BYTES) parts.push(chunk);
    yield chunk;
  }
  if (!size) throw fail(empty, 502);
  if (size <= MAX_CACHE_BYTES) remember(cacheKey, Buffer.concat(parts, size));
}

// A playable file around the provider's raw 16-bit mono samples.
function wav(samples, rate) {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + samples.length, 4); head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(samples.length, 40);
  return Buffer.concat([head, samples]);
}

// One sentence spoken while it is still being written: push() takes the text so
// far, finish() takes the rest and resolves with the whole audio. Returns null
// when the voices are not configured. Any failure rejects finish(); the caller
// then renders the sentence the usual way.
// A connection to the voice provider opened before there is a sentence for it, used
// by the next speech opened here within a few seconds and closed if none comes.
const spares = [];
function prepareLessonSpeech() {
  const key = process.env.CARTESIA_API_KEY;
  if (!key || spares.length >= 2 || !voices.cartesiaSpeaks()) return;
  const version = process.env.CARTESIA_API_VERSION || '2026-08-14';
  try {
    const socket = new (require('ws'))('wss://api.cartesia.ai/tts/websocket?cartesia_version=' + encodeURIComponent(version),
      {headers: {'X-API-Key': key, 'Cartesia-Version': version}});
    const entry = {socket, timer: setTimeout(() => {const at = spares.indexOf(entry); if (at >= 0) spares.splice(at, 1); try {socket.close();} catch {}}, 15000)};
    entry.timer.unref?.();
    socket.on('error', () => {}); socket.on('close', () => {const at = spares.indexOf(entry); if (at >= 0) spares.splice(at, 1);});
    spares.push(entry);
  } catch {}
}
function spareSocket() {
  for (;;) {
    const entry = spares.shift();
    if (!entry) return undefined;
    clearTimeout(entry.timer);
    if (entry.socket.readyState <= 1) return entry.socket;
  }
}

// onChunk, when given, receives the raw audio (16-bit mono at openLessonSpeech.rate)
// part by part as the provider sends it; finish() then resolves with its size only.
function openLessonSpeech({voice = 'male', locale = 'no-NO', voiceId, signal, Socket, onChunk}) {
  const role = voice === 'female' || voice === 'nora' ? voice : 'male';
  const parts = [];
  let size = 0, settled = false, speech, resolve, reject;
  const audio = new Promise((ok, no) => {resolve = ok; reject = no;});
  audio.catch(() => {});
  // Never expose provider responses, credentials or the spoken text in errors.
  const failed = () => {
    if (settled) return;
    settled = true; reject(fail('Vocea nu a putut genera replica. Încearcă din nou.', 502)); speech?.close();
  };
  const heard = {
    chunk(chunk) {
      if (settled) return;
      size += chunk.length;
      if (size > 1700000) return failed();
      if (onChunk) {try {onChunk(chunk);} catch {}} else parts.push(chunk);
    },
    done() {
      if (settled) return;
      if (!size) return failed();
      settled = true; speech.close(); resolve(onChunk ? {streamed: size} : wav(Buffer.concat(parts, size), openLessonSpeech.rate));
    },
    failed,
  };
  const other = voices.speaker(locale, role);
  speech = other ? voices.openSpeaker(other, {role, Socket}, heard) : openCartesia({role, locale, voiceId, Socket}, heard);
  if (!speech) return null;
  signal?.addEventListener('abort', failed, {once: true});
  if (signal?.aborted) failed();
  return {
    push(text) {if (!settled && text) speech.push(text);},
    finish(text) {if (!settled) speech.finish(text); return audio;},
    cancel() {
      if (settled) return;
      speech.cancel?.();
      failed();
    },
  };
}
openLessonSpeech.rate = 24000;

// Cartesia's side of one sentence: its samples go to heard.chunk, then heard.done or heard.failed.
function openCartesia({role, locale, voiceId: selectedVoiceId, Socket}, heard) {
  const key = process.env.CARTESIA_API_KEY;
  const voiceId = selectedVoiceId || (role !== 'male'
    ? process.env.CARTESIA_FEMALE_VOICE_ID || process.env.CARTESIA_VOICE_ID
    : process.env.CARTESIA_MALE_VOICE_ID || LARS_VOICE_ID);
  if (!key || !voiceId) return null;
  const model = process.env.CARTESIA_LESSON_MODEL_ID || 'sonic-3.6-2026-08-27';
  const version = process.env.CARTESIA_API_VERSION || '2026-08-14';
  const wait = Number(process.env.CARTESIA_AHEAD_BUFFER_MS);
  const context = require('node:crypto').randomUUID();
  const fixed = {model_id: model, voice: voiceId, locale, context_id: context,
    output_format: {container: 'raw', encoding: 'pcm_s16le', sample_rate: openLessonSpeech.rate},
    generation_config: {speed: role === 'male' ? 0.94 : 0.85},
    // The caller sends whole words in groups. Start speaking them at once.
    max_buffer_delay_ms: Number.isInteger(wait) && wait >= 0 && wait <= 5000 ? wait : 0};
  const socket = (!Socket && spareSocket()) || new (Socket || require('ws'))('wss://api.cartesia.ai/tts/websocket?cartesia_version=' + encodeURIComponent(version),
    {headers: {'X-API-Key': key, 'Cartesia-Version': version}});
  const waiting = [];
  let open = socket.readyState === 1;
  const send = message => {
    const data = JSON.stringify({...fixed, ...message});
    if (open) socket.send(data); else waiting.push(data);
  };
  socket.on('open', () => {open = true; for (const data of waiting.splice(0)) socket.send(data);});
  socket.on('message', raw => {
    let event;
    try {event = JSON.parse(raw.toString());} catch {return heard.failed();}
    if (event.type === 'chunk' && typeof event.data === 'string') heard.chunk(Buffer.from(event.data, 'base64'));
    else if (event.type === 'error') heard.failed();
    else if (event.type === 'done') heard.done();
  });
  socket.on('error', heard.failed);
  socket.on('close', heard.failed);
  return {
    push(text) {send({transcript: text, continue: true});},
    finish(text) {send({transcript: text, continue: false});},
    cancel() {try {if (open) socket.send(JSON.stringify({context_id: context, cancel: true}));} catch {}},
    close() {try {socket.close();} catch {}},
  };
}

module.exports = {lessonSpeech, openLessonSpeech, prepareLessonSpeech, warmLessonSpeech, withoutLead};
