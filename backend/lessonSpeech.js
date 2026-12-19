'use strict';

// Public library voice: Lars — Casual Conversationalist (Norwegian).
const LARS_VOICE_ID = 'd6dca1b6-cdd8-4e9c-823c-e03979261740';
const audioCache = new Map();
const MAX_CACHE_BYTES = 20 * 1024 * 1024;
let cacheBytes = 0;
const fail = (message, status) => Object.assign(new Error(message), {status});

async function lessonSpeech({text, voice = 'male', slow = false, locale = 'no-NO', voiceId: selectedVoiceId, stream = false, signal}) {
  if (typeof text !== 'string' || !text.trim()) throw fail('Lipsește textul pentru pronunție.', 400);
  if (text.length > 3000) throw fail('Textul este prea lung pentru un singur fragment audio.', 413);
  const key = process.env.CARTESIA_API_KEY;
  const role = voice === 'female' || voice === 'nora' ? voice : 'male';
  const voiceId = selectedVoiceId || (role !== 'male'
    ? process.env.CARTESIA_FEMALE_VOICE_ID || process.env.CARTESIA_VOICE_ID
    : process.env.CARTESIA_MALE_VOICE_ID || LARS_VOICE_ID);
  if (!key || !voiceId) throw fail('Vocile Cartesia pentru lecții nu sunt configurate.', 503);
  const model = process.env.CARTESIA_LESSON_MODEL_ID || 'sonic-3.6-2026-08-27';
  const version = process.env.CARTESIA_API_VERSION || '2026-08-14';
  const speed = slow ? 0.75 : (role === 'male' ? 0.94 : 0.85);
  const transcript = text.trim();
  const cacheKey = JSON.stringify([voiceId, model, version, locale, speed, transcript]);
  let audio = audioCache.get(cacheKey);
  const cached = Boolean(audio);
  if (!audio) {
    const response = await fetch('https://api.cartesia.ai/tts/bytes', {
      method: 'POST',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000),
      headers: {Authorization: `Bearer ${key}`, 'Cartesia-Version': version,
        'Content-Type': 'application/json', Accept: 'audio/mpeg'},
      body: JSON.stringify({model_id: model, transcript, voice: voiceId, locale,
        output_format: {container: 'mp3', sample_rate: 44100, bit_rate: 128000},
        generation_config: {speed}}),
    });
    // Never expose provider responses, credentials or submitted lesson text in errors.
    // The status alone: no provider text, credentials or lesson text.
    if (!response.ok) console.warn(JSON.stringify({event:'lesson_speech_refused',status:response.status,characters:transcript.length}));
    if (!response.ok) throw fail('Cartesia nu a putut genera replica. Încearcă din nou.', 502);
    if (stream) {
      async function* chunks() {
        const parts = [];
        let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size <= MAX_CACHE_BYTES) parts.push(chunk);
          yield chunk;
        }
        if (!size) throw fail('Cartesia a returnat un fragment audio gol.', 502);
        if (size <= MAX_CACHE_BYTES) remember(Buffer.concat(parts, size));
      }
      return {stream: chunks(), headers: {'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, max-age=86400',
        'X-Audio-Provider': 'cartesia', 'X-Audio-Voice': role}};
    }
    audio = Buffer.from(await response.arrayBuffer());
    if (!audio.length) throw fail('Cartesia a returnat un fragment audio gol.', 502);
    remember(audio);
  }
  function remember(audio) {
    if (audio.length <= MAX_CACHE_BYTES) {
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
  }
  return {audio, headers: {'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, max-age=86400',
    'X-Audio-Provider': cached ? 'cartesia-cache' : 'cartesia', 'X-Audio-Voice': role,
    'Content-Length': String(audio.length)}};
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
function openLessonSpeech({voice = 'male', locale = 'no-NO', voiceId: selectedVoiceId, signal, Socket = require('ws')}) {
  const key = process.env.CARTESIA_API_KEY;
  const role = voice === 'female' || voice === 'nora' ? voice : 'male';
  const voiceId = selectedVoiceId || (role !== 'male'
    ? process.env.CARTESIA_FEMALE_VOICE_ID || process.env.CARTESIA_VOICE_ID
    : process.env.CARTESIA_MALE_VOICE_ID || LARS_VOICE_ID);
  if (!key || !voiceId) return null;
  const model = process.env.CARTESIA_LESSON_MODEL_ID || 'sonic-3.6-2026-08-27';
  const version = process.env.CARTESIA_API_VERSION || '2026-08-14';
  const wait = Number(process.env.CARTESIA_AHEAD_BUFFER_MS);
  const rate = 24000, context = require('node:crypto').randomUUID();
  const fixed = {model_id: model, voice: voiceId, locale, context_id: context,
    output_format: {container: 'raw', encoding: 'pcm_s16le', sample_rate: rate},
    generation_config: {speed: role === 'male' ? 0.94 : 0.85},
    // The caller sends whole words in groups. Start speaking them at once.
    max_buffer_delay_ms: Number.isInteger(wait) && wait >= 0 && wait <= 5000 ? wait : 0};
  const socket = new Socket('wss://api.cartesia.ai/tts/websocket?cartesia_version=' + encodeURIComponent(version),
    {headers: {'X-API-Key': key, 'Cartesia-Version': version}});
  const parts = [], waiting = [];
  let size = 0, open = false, settled = false, resolve, reject;
  const audio = new Promise((ok, no) => {resolve = ok; reject = no;});
  audio.catch(() => {});
  const close = () => {try {socket.close();} catch {}};
  // Never expose provider responses, credentials or the spoken text in errors.
  const failed = () => {if (!settled) {settled = true; reject(fail('Cartesia nu a putut genera replica. Încearcă din nou.', 502));} close();};
  const send = message => {
    const data = JSON.stringify({...fixed, ...message});
    if (open) socket.send(data); else waiting.push(data);
  };
  socket.on('open', () => {open = true; for (const data of waiting.splice(0)) socket.send(data);});
  socket.on('message', raw => {
    let event;
    try {event = JSON.parse(raw.toString());} catch {return failed();}
    if (settled) return;
    if (event.type === 'chunk' && typeof event.data === 'string') {
      const chunk = Buffer.from(event.data, 'base64');
      size += chunk.length;
      if (size > 1700000) return failed();
      parts.push(chunk);
    } else if (event.type === 'error') failed();
    else if (event.type === 'done') {
      if (!size) return failed();
      settled = true; close(); resolve(wav(Buffer.concat(parts, size), rate));
    }
  });
  socket.on('error', failed);
  socket.on('close', failed);
  signal?.addEventListener('abort', failed, {once: true});
  if (signal?.aborted) failed();
  return {
    push(text) {if (!settled && text) send({transcript: text, continue: true});},
    finish(text) {if (!settled) send({transcript: text, continue: false}); return audio;},
    cancel() {
      if (settled) return;
      try {if (open) socket.send(JSON.stringify({context_id: context, cancel: true}));} catch {}
      failed();
    },
  };
}

module.exports = {lessonSpeech, openLessonSpeech};
