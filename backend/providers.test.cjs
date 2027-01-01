const {test, beforeEach, afterEach} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./providers/config');
const {lessonSpeech, openLessonSpeech} = require('./lessonSpeech');
const {feedbackSpeech} = require('./feedbackSpeech');
const {transcribe, languageCode} = require('./deepgramTranscription');
const {listener} = require('./providers/transcription');
const {thinker} = require('./providers/llm');
const {textModelSettings, conversationSettings} = require('./textModel');
const {checkProviders} = require('./providers/check');
const dictation = require('./liveDictation');

const sample = fs.readFileSync(path.join(__dirname, 'providers/sample.aac'));
const tone = (...format) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=0.5', '-ac', '1', ...format, 'pipe:1'], {windowsHide: true});
const OURS = /^(VOICE_|(TTS|STT|LLM)_|CARTESIA_|ELEVENLABS_|DEEPGRAM_|OPENAI_|ANTHROPIC_|GEMINI_|ACME_|CONVERSATION_V2_)/;
const realFetch = global.fetch, warn = console.warn, error = console.error;
let saved, calls, answer, printed;
const use = values => Object.assign(process.env, Object.fromEntries(Object.entries(values).map(([name, value]) => [name, typeof value === 'string' ? value : JSON.stringify(value)])));
const json = (value, status = 200) => new Response(JSON.stringify(value), {status, headers: {'content-type': 'application/json'}});
beforeEach(() => {
  saved = {...process.env}; calls = []; printed = [];
  for (const name of Object.keys(process.env)) if (OURS.test(name)) delete process.env[name];
  use({CARTESIA_API_KEY: 'cartesia-secret', CARTESIA_VOICE_ID: 'anna', DEEPGRAM_API_KEY: 'deepgram-secret', OPENAI_API_KEY: 'openai-secret'});
  config.reset();
  answer = () => new Response(Buffer.from('ID3 audio'));
  global.fetch = async (url, options) => { const call = {url: String(url), ...options}; calls.push(call); return answer(call); };
  console.warn = console.error = (...line) => printed.push(line.join(' '));
});
afterEach(() => {
  for (const name of Object.keys(process.env)) if (!Object.hasOwn(saved, name)) delete process.env[name];
  Object.assign(process.env, saved); config.reset();
  global.fetch = realFetch; console.warn = warn; console.error = error;
});

test('with nothing chosen every part keeps the provider it had', () => {
  assert.deepEqual(config.PARTS.map(part => config.active(part).name), ['cartesia', 'deepgram', 'openai', 'openai', 'openai']);
  assert.deepEqual(config.problems(), []);
  assert.deepEqual(textModelSettings('chat'), {model: 'gpt-6-luna', reasoning_effort: 'none'});
  assert.equal(conversationSettings().streamModel, 'gpt-4.1-mini');
  assert.equal(listener('no'), null); assert.equal(thinker('reply'), null);
});

test('a choice that cannot work names the variable to correct and leaves the default in use', async () => {
  const acme = {url: 'https://voice.acme.test/speak', keyVariable: 'ACME_KEY', voices: {default: 'v1'}};
  const cases = [
    [{VOICE_TTS_PROVIDER: 'acme'}, /TTS_PROVIDER_ACME/],
    [{VOICE_TTS_PROVIDER: 'acme', TTS_PROVIDER_ACME: '{“url”: 1}'}, /TTS_PROVIDER_ACME.*JSON/],
    [{VOICE_TTS_PROVIDER: 'acme', TTS_PROVIDER_ACME: {...acme, url: 'http://voice.acme.test'}}, /https/],
    [{VOICE_TTS_PROVIDER: 'acme', TTS_PROVIDER_ACME: acme}, /ACME_KEY/],
    [{VOICE_TTS_PROVIDER: 'acme', ACME_KEY: 'x', TTS_PROVIDER_ACME: {...acme, voices: {nb: 'v1'}}}, /lipsește vocea/],
    [{VOICE_TTS_PROVIDER: 'acme', ACME_KEY: 'x', TTS_PROVIDER_ACME: {...acme, colour: 'red'}}, /colour/],
    [{VOICE_TTS_PROVIDER: 'elevenlabs'}, /ELEVENLABS_API_KEY/],
    [{VOICE_TTS_PROVIDER: 'elevenlabs', ELEVENLABS_API_KEY: 'x'}, /ELEVENLABS_FEMALE_VOICE_ID/],
    [{VOICE_STT_PROVIDER: 'whatever'}, /STT_PROVIDER_WHATEVER/],
    [{LLM_MODEL: 'gemini'}, /provider\/model|GEMINI_API_KEY/],
    [{LLM_MODEL: 'gemini', GEMINI_API_KEY: 'x'}, /provider\/model/],
  ];
  for (const [values, expected] of cases) {
    use(values);
    assert.match(config.problems()[0].detail, expected);
    assert.equal(config.active('tts').name, 'cartesia'); assert.equal(config.active('stt').name, 'deepgram'); assert.equal(config.active('reply').name, 'openai');
    for (const name of Object.keys(values)) delete process.env[name];
  }
  // A key written in the wrong place is not repeated anywhere.
  use({VOICE_TTS_PROVIDER: 'acme', TTS_PROVIDER_ACME: {...acme, keyVariable: 'sk-pasted-secret'}});
  const lines = await checkProviders({log() {}});
  assert.match(lines[0], /NU pot folosi/); assert.ok(!(lines + printed).includes('sk-pasted')); assert.equal(calls.length, 0);
});

test('ElevenLabs speaks for lessons and feedback with its own voices, model and cache', async () => {
  use({VOICE_TTS_PROVIDER: 'elevenlabs', ELEVENLABS_API_KEY: 'eleven-secret', ELEVENLABS_FEMALE_VOICE_ID: 'her', ELEVENLABS_VOICE_ID: 'him', ELEVENLABS_VOICES: {de: {nora: 'greta', male: 'hans'}}});
  const first = await lessonSpeech({text: ' Hei på deg! ', voice: 'nora', locale: 'no-NO', voiceId: 'a-cartesia-voice'});
  assert.equal(calls[0].url, 'https://api.elevenlabs.io/v1/text-to-speech/her?output_format=mp3_44100_128');
  assert.equal(calls[0].headers['xi-api-key'], 'eleven-secret');
  const body = JSON.parse(calls[0].body);
  assert.deepEqual([body.text, body.model_id, body.language_code, body.voice_settings.speed], ['Hei på deg!', 'eleven_flash_v2_5', 'no', 0.85]);
  assert.equal(first.headers['X-Audio-Provider'], 'elevenlabs'); assert.equal(first.audio.toString(), 'ID3 audio');
  assert.equal((await lessonSpeech({text: 'Hei på deg!', voice: 'nora', locale: 'no-NO'})).headers['X-Audio-Provider'], 'elevenlabs-cache');
  assert.equal(calls.length, 1);
  const streamed = await lessonSpeech({text: 'Guten Tag', voice: 'male', locale: 'de-DE', stream: true});
  const parts = []; for await (const part of streamed.stream) parts.push(part);
  assert.equal(Buffer.concat(parts).toString(), 'ID3 audio'); assert.match(calls[1].url, /\/hans\/stream\?/);
  // Flash cannot speak Lithuanian.
  const feedback = await feedbackSpeech('Puiku!', undefined, 'lt');
  assert.equal(feedback.provider, 'elevenlabs'); assert.equal(JSON.parse(calls[2].body).model_id, 'eleven_v4_turbo');
  answer = () => json({detail: 'the learner said Hei'}, 401);
  await assert.rejects(lessonSpeech({text: 'Ny setning', voice: 'nora'}), failed => failed.status === 502 && !JSON.stringify(failed).includes('learner'));
  assert.ok(!printed.join().includes('learner') && !printed.join().includes('eleven-secret'));
});

test('ElevenLabs speaks a sentence while it is being written, in the same format as before', async () => {
  use({VOICE_TTS_PROVIDER: 'elevenlabs', ELEVENLABS_API_KEY: 'eleven-secret', ELEVENLABS_FEMALE_VOICE_ID: 'her', ELEVENLABS_VOICE_ID: 'him'});
  const sockets = [];
  class Socket extends EventEmitter {
    constructor(url, options) { super(); Object.assign(this, {url, options, sent: [], readyState: 0}); sockets.push(this); }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.closed = true; this.emit('close', 1000); }
  }
  const heard = [], speech = openLessonSpeech({voice: 'nora', locale: 'no-NO', Socket, onChunk: chunk => heard.push(chunk)}), [socket] = sockets;
  assert.match(socket.url, /\/her\/stream-input\?model_id=eleven_flash_v2_5&output_format=pcm_24000&language_code=no$/);
  assert.ok(!socket.url.includes('secret'));
  speech.push('Om kvelden '); assert.equal(socket.sent.length, 0); socket.emit('open');
  const done = speech.finish('leser jeg.');
  assert.deepEqual(socket.sent.map(message => message.text), [' ', 'Om kvelden ', 'leser jeg. ', '']);
  // Three bytes hold one sample and half of the next.
  for (const bytes of [[1, 2, 3], [4, 5, 6]]) socket.emit('message', JSON.stringify({audio: Buffer.from(bytes).toString('base64')}));
  socket.emit('message', JSON.stringify({isFinal: true}));
  assert.deepEqual(await done, {streamed: 6}); assert.deepEqual(heard.map(chunk => chunk.length), [2, 4]); assert.equal(socket.closed, true);
  const broken = openLessonSpeech({voice: 'nora', locale: 'no-NO', Socket}).finish('Hei.');
  sockets[1].emit('message', JSON.stringify({error: 'private', message: 'private'}));
  await assert.rejects(broken, failed => !/private/.test(failed.message));
});

test('a voice provider described only by variables works, whatever its request and sound look like', async () => {
  use({VOICE_TTS_PROVIDER: 'acme', ACME_KEY: 'acme-secret', TTS_PROVIDER_ACME: {url: 'https://voice.acme.test/v1/{voice}/speak', keyVariable: 'ACME_KEY', headers: {'X-Key': '{key}'},
    body: {input: {text: '{text}'}, lang: '{language}', rate: '{speed}', label: 'nordlingo-{locale}'}, format: 'wav', audioField: 'data.0.audio', languages: ['nb', 'ro'],
    languageCodes: {nb: 'nob'}, voices: {nb: {nora: 'a/b', male: 'lars'}, ro: 'ana'}}});
  const wav = tone('-f', 'wav');
  answer = () => json({data: [{audio: wav.toString('base64')}]});
  const made = await lessonSpeech({text: 'Hei "du"', voice: 'nora', locale: 'no-NO', stream: true});
  const parts = []; if (made.stream) for await (const part of made.stream) parts.push(part);
  const audio = made.audio || Buffer.concat(parts);
  assert.ok(audio.toString('latin1', 0, 3) === 'ID3' || audio[0] === 0xff, 'the app always receives MP3');
  assert.equal(calls[0].url, 'https://voice.acme.test/v1/a%2Fb/speak'); assert.equal(calls[0].headers['X-Key'], 'acme-secret'); assert.equal(calls[0].redirect, 'error');
  assert.deepEqual(JSON.parse(calls[0].body), {input: {text: 'Hei "du"'}, lang: 'nob', rate: 0.85, label: 'nordlingo-nb-NO'});
  // It has no female voice, so Nora's is used; a language it does not list stays with Cartesia.
  await lessonSpeech({text: 'Hei', voice: 'female', locale: 'no-NO'}); assert.match(calls[1].url, /a%2Fb/);
  answer = () => new Response(Buffer.from('ID3'));
  assert.equal((await lessonSpeech({text: 'Guten Tag', voice: 'nora', locale: 'de-DE'})).headers['X-Audio-Provider'], 'cartesia');
  assert.equal(openLessonSpeech({voice: 'nora', locale: 'no-NO'}), null, 'each sentence is made whole');
  // Raw samples, and the usual request when no body is described.
  use({TTS_PROVIDER_ACME: {url: 'https://voice.acme.test/v1/audio/speech', keyVariable: 'ACME_KEY', model: 'm1', format: 'pcm', sampleRate: 16000, voices: {default: 'v1'}}});
  answer = () => new Response(tone('-ar', '16000', '-f', 's16le'));
  const raw = await lessonSpeech({text: 'Ciao', voice: 'male', locale: 'it-IT'});
  assert.ok(raw.audio.length > 1000); assert.equal(calls.at(-1).headers.Authorization, 'Bearer acme-secret');
  assert.deepEqual(JSON.parse(calls.at(-1).body), {model: 'm1', voice: 'v1', input: 'Ciao', response_format: 'pcm', speed: 0.94});
});

test('every learning and support language can be dictated', () => {
  const catalog = require('./languageCatalog.json');
  for (const entry of Object.values(catalog.learning)) assert.ok(languageCode(entry.transcription));
  for (const code of Object.keys(catalog.support)) assert.ok(languageCode(code));
});

test('recordings are heard by ElevenLabs, OpenAI or a provider of your own, and answer in one shape', async () => {
  use({VOICE_STT_PROVIDER: 'elevenlabs', ELEVENLABS_API_KEY: 'eleven-secret'});
  answer = () => json({text: ' Jeg heter Nora. ', language_code: 'nor', words: [{text: 'Jeg', type: 'word', start: 0, end: 0.3, logprob: 0}, {text: ' ', type: 'spacing'}]});
  let heard = await transcribe({audio: sample, mimeType: 'audio/aac', language: 'nb-NO'});
  assert.equal(calls[0].url, 'https://api.elevenlabs.io/v1/speech-to-text');
  assert.deepEqual(['model_id', 'language_code'].map(name => calls[0].body.get(name)), ['scribe_v3', 'no']);
  assert.equal(heard.text, 'Jeg heter Nora.'); assert.deepEqual(heard.words, [{text: 'Jeg', start: 0, end: 0.3, confidence: 1}]);
  assert.ok(heard.duration > 2 && heard.duration < 3); assert.deepEqual(heard.languages, []); assert.equal(heard.languageCode, 'no');
  heard = await transcribe({audio: sample, mimeType: 'audio/aac', detectLanguages: ['nb', 'ro']});
  assert.equal(calls[1].body.get('language_code'), null); assert.deepEqual(heard.languages, [{code: 'no'}]);

  use({VOICE_STT_PROVIDER: 'openai'});
  answer = () => json({text: 'Hola', languages: [{code: 'es'}]});
  heard = await transcribe({audio: sample, mimeType: 'audio/aac', language: 'es'});
  assert.equal(calls[2].headers.Authorization, 'Bearer openai-secret'); assert.deepEqual(calls[2].body.getAll('languages[]'), ['es']); assert.equal(heard.text, 'Hola');

  use({VOICE_STT_PROVIDER: 'acme', ACME_KEY: 'acme-secret', STT_PROVIDER_ACME: {url: 'https://ears.acme.test/listen?lang={language}', keyVariable: 'ACME_KEY', send: 'raw', textField: 'result.0.text', languages: ['nb', 'en']}});
  answer = () => json({result: [{text: 'Hei'}]});
  heard = await transcribe({audio: sample, mimeType: 'audio/aac', language: 'no'});
  assert.equal(calls[3].url, 'https://ears.acme.test/listen?lang=no'); assert.equal(calls[3].headers['Content-Type'], 'audio/wav'); assert.equal(calls[3].body.toString('ascii', 0, 4), 'RIFF'); assert.equal(heard.text, 'Hei');
  assert.equal(listener('de'), null, 'a language it does not list stays with Deepgram');
  for (const [status, code] of [[401, 'STT_PROVIDER_ACCESS'], [429, 'STT_RATE_LIMIT'], [500, 'STT_PROVIDER_ERROR']]) {
    answer = () => json({error: 'private'}, status);
    await assert.rejects(transcribe({audio: sample, mimeType: 'audio/aac', language: 'no'}), failed => failed.code === code && !JSON.stringify(failed).includes('private'));
  }
});

const dictate = (source, audio) => new Promise(resolve => {
  const events = [];
  source.use({ready() { if (audio) source.audio(audio); source.finish(); }, results: event => events.push(event), end: ok => resolve({ok, events})});
});
test('dictation with a provider that only hears whole recordings reaches the app in the events it knows', async () => {
  use({VOICE_STT_PROVIDER: 'acme', ACME_KEY: 'acme-secret', STT_PROVIDER_ACME: {url: 'https://ears.acme.test/v1/audio/transcriptions', keyVariable: 'ACME_KEY', model: 'ear-1'}});
  answer = () => json({text: 'Hei Nora'});
  const {ok, events} = await dictate(dictation.open('no'), sample);
  assert.equal(ok, true); assert.equal(events.length, 1);
  assert.deepEqual([events[0].type, events[0].is_final, events[0].channel.alternatives[0].transcript], ['Results', true, 'Hei Nora']);
  assert.ok(events[0].start + events[0].duration > 2);
  assert.deepEqual([calls[0].body.get('model'), calls[0].body.get('language')], ['ear-1', 'no']);
  assert.deepEqual((await dictate(dictation.open('no'))).ok, true, 'a touch of the button is empty, not an error');
  answer = () => json({}, 500);
  assert.equal((await dictate(dictation.open('no'), sample)).ok, false);
});

test('ElevenLabs hears the phone\'s sound while it arrives', async () => {
  use({VOICE_STT_PROVIDER: 'elevenlabs', ELEVENLABS_API_KEY: 'eleven-secret'});
  const sockets = [];
  class Socket extends EventEmitter {
    constructor(url, options) { super(); Object.assign(this, {url, options, sent: []}); sockets.push(this); }
    send(data) {
      const message = JSON.parse(data); this.sent.push(message);
      if (this.sent.length === 1) this.emit('message', Buffer.from(JSON.stringify({message_type: 'partial_transcript', text: 'Hello'})));
      if (message.commit) this.emit('message', Buffer.from(JSON.stringify({message_type: 'committed_transcript', text: 'Hello, my name is Nora.'})));
    }
    close() { this.emit('close', 1000); }
  }
  const source = dictation.open('en', language => listener(language).connect(language, Socket)), [socket] = sockets;
  const result = dictate(source, sample);
  socket.emit('message', Buffer.from(JSON.stringify({message_type: 'session_started'})));
  const {ok, events} = await result;
  assert.match(socket.url, /model_id=scribe_v3_live&audio_format=pcm_16000&language_code=en&commit_strategy=manual/);
  assert.equal(ok, true); assert.deepEqual(events.map(event => [event.is_final, event.channel.alternatives[0].transcript]), [[false, 'Hello'], [true, 'Hello, my name is Nora.']]);
  assert.equal(socket.sent.filter(message => message.commit).length, 1); assert.equal(socket.sent.at(-1).commit, true);
  const bytes = socket.sent.slice(0, -1).reduce((sum, message) => sum + Buffer.from(message.audio_base_64, 'base64').length, 0);
  assert.ok(bytes > 2.2 * 32000, 'nothing is lost from the start of the recording');
  const refused = dictation.open('en', language => listener(language).connect(language, Socket)), lost = dictate(refused, sample);
  sockets[1].emit('message', Buffer.from(JSON.stringify({message_type: 'quota_exceeded', error: 'private'})));
  assert.equal((await lost).ok, false); assert.ok(!printed.join().includes('private'));
});

const schema = {type: 'object', properties: {reply: {type: 'string'}}, required: ['reply'], additionalProperties: false};
const asked = {model: 'ignored', reasoning_effort: 'none', service_tier: 'priority', store: false, temperature: 0.35, max_completion_tokens: 100,
  messages: [{role: 'system', content: 'You are Nora.'}, {role: 'assistant', content: 'Hei!'}, {role: 'user', content: 'Hei'}], response_format: {type: 'json_schema', json_schema: {name: 'r', strict: true, schema}}};
const sse = events => new Response(events.map(event => `${event.type ? `event: ${event.type}\n` : ''}data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`).join(''), {headers: {'content-type': 'text/event-stream'}});

test('Gemini and any service in the OpenAI format think with their own model and only the fields they know', async () => {
  use({LLM_MODEL: 'gemini/gemini-x', GEMINI_API_KEY: 'gemini-secret', LLM_CHAT_MODEL: 'acme', ACME_KEY: 'acme-secret',
    LLM_PROVIDER_ACME: {url: 'https://brain.acme.test/v1/chat/completions', keyVariable: 'ACME_KEY', model: 'big/brain', json: 'object', drop: ['temperature'], extra: {top_k: 5}}});
  const reply = {choices: [{index: 0, finish_reason: 'stop', message: {role: 'assistant', content: '{"reply":"Hei"}'}}], usage: {prompt_tokens: 5, completion_tokens: 2}};
  answer = () => json(reply);
  assert.equal((await thinker('reply').chat.completions.create(asked, {timeout: 5000})).choices[0].message.content, '{"reply":"Hei"}');
  let body = JSON.parse(calls[0].body);
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'); assert.equal(body.model, 'gemini-x');
  assert.equal(new Headers(calls[0].headers).get('authorization'), 'Bearer gemini-secret');
  assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'reasoning_effort', 'response_format', 'temperature']);
  assert.ok(body.max_tokens > 1000, 'thoughts count in the limit'); assert.deepEqual(body.response_format, asked.response_format);
  await thinker('chat').chat.completions.create(asked, {});
  body = JSON.parse(calls[1].body);
  assert.equal(calls[1].url, 'https://brain.acme.test/v1/chat/completions');
  assert.deepEqual([body.model, body.max_tokens, body.temperature, body.top_k, body.response_format], ['big/brain', 100, undefined, 5, {type: 'json_object'}]);
  assert.match(body.messages[0].content, /You are Nora[^]*JSON Schema[^]*"reply"/); assert.equal(asked.messages[0].content, 'You are Nora.');
  // The conversation's own OpenAI models are not asked for at another provider.
  assert.deepEqual(conversationSettings(), {model: 'gemini-x', splitReply: true, leadField: false});
  assert.equal(textModelSettings('feedback').model, 'gemini-x');
  const chunks = [{choices: [{index: 0, delta: {content: '{"reply":'}}]}, {choices: [{index: 0, delta: {content: '"Hei"}'}, finish_reason: 'stop'}]}, {choices: [], usage: {prompt_tokens: 5}}, '[DONE]'];
  answer = () => sse(chunks);
  let text = ''; for await (const part of await thinker('reply').chat.completions.create({...asked, stream: true, stream_options: {include_usage: true}}, {})) text += part.choices[0]?.delta.content || '';
  assert.equal(text, '{"reply":"Hei"}'); assert.equal(JSON.parse(calls[2].body).stream, true);
});

test('another OpenAI model takes over the whole conversation', () => {
  use({LLM_REPLY_MODEL: 'openai/gpt-other', CONVERSATION_V2_WARM: 'true'});
  assert.equal(thinker('reply'), null);
  const {model, streamModel, leadModel, warmOnOpen} = conversationSettings();
  assert.deepEqual([model, streamModel, leadModel, warmOnOpen], ['gpt-other', undefined, undefined, true]);
  assert.equal(textModelSettings('chat').model, 'gpt-6-luna');
});

test('Claude answers through its own API in the shape the tutors read', async () => {
  use({LLM_MODEL: 'anthropic/claude-opus-5-6', ANTHROPIC_API_KEY: 'claude-secret'});
  const usage = {input_tokens: 10, cache_read_input_tokens: 90, cache_creation_input_tokens: 0, output_tokens: 7};
  const message = (text, stop_reason = 'end_turn') => ({id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: text ? [{type: 'thinking', thinking: '', signature: 's'}, {type: 'text', text}] : [], stop_reason, usage});
  answer = () => json(message('{"reply":"Hei"}'));
  const made = await thinker('reply').chat.completions.create(asked, {timeout: 5000});
  assert.deepEqual([made.choices[0].message.content, made.choices[0].finish_reason], ['{"reply":"Hei"}', 'stop']);
  assert.deepEqual(made.usage, {prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: {cached_tokens: 90}});
  const body = JSON.parse(calls[0].body), sent = new Headers(calls[0].headers);
  assert.match(calls[0].url, /^https:\/\/api\.anthropic\.com\/v1\/messages/); assert.match(sent.get('authorization') || sent.get('x-api-key'), /claude-secret$/); assert.match(sent.get('anthropic-beta'), /server-side-fallback/);
  assert.deepEqual(body.system, [{type: 'text', text: 'You are Nora.', cache_control: {type: 'ephemeral'}}]);
  assert.deepEqual(body.messages.map(({role}) => role), ['user', 'assistant', 'user']);
  assert.deepEqual(body.output_config, {effort: 'low', format: {type: 'json_schema', schema}});
  for (const field of ['temperature', 'store', 'service_tier', 'reasoning_effort', 'thinking']) assert.ok(!(field in body), field);
  for (const [stop, finish] of [['refusal', 'content_filter'], ['max_tokens', 'length'], ['schema_enforcement_failed', 'invalid']]) {
    answer = () => json(message('', stop));
    const {choices: [choice]} = await thinker('chat').chat.completions.create(asked, {});
    assert.equal(choice.finish_reason, finish); assert.equal(!!choice.message.refusal, stop === 'refusal');
  }
  const {streamedCompletion} = await import('./conversation-v2/turnStream.mjs');
  answer = () => sse([{type: 'message_start', message: {...message(''), usage: {...usage, output_tokens: 1}}}, {type: 'content_block_start', index: 0, content_block: {type: 'text', text: ''}},
    ...['{"reply":"Hei på ', 'deg. Hvordan går det?"}'].map(text => ({type: 'content_block_delta', index: 0, delta: {type: 'text_delta', text}})),
    {type: 'content_block_stop', index: 0}, {type: 'message_delta', delta: {stop_reason: 'end_turn'}, usage: {output_tokens: 20}}, {type: 'message_stop'}]);
  const spoken = [], streamed = await streamedCompletion(await thinker('reply').chat.completions.create({...asked, stream: true}, {}), 'reply', part => spoken.push(part), part => spoken.push(part));
  assert.equal(streamed.choices[0].message.content, '{"reply":"Hei på deg. Hvordan går det?"}'); assert.equal(streamed.choices[0].finish_reason, 'stop');
  assert.equal(streamed.usage.completion_tokens, 20); assert.equal(streamed.usage.prompt_tokens, 100); assert.ok(spoken.length);
  // Every form the tutors really ask for reaches Claude without the rules it refuses.
  const {assessmentFormat} = await import('./conversation-v2/aiEvaluator.mjs'), {reviewFormat} = await import('./conversation-v2/review.mjs');
  const strict = {type: 'object', additionalProperties: false, required: ['lead', 'list', 'note'], $defs: {note: {anyOf: [{type: 'null'}, schema]}},
    properties: {lead: {type: 'string', minLength: 1, maxLength: 240}, list: {type: 'array', minItems: 2, maxItems: 3, items: {type: 'string', enum: ['a', 'b']}}, note: {$ref: '#/$defs/note'}}};
  const forms = [{type: 'json_schema', json_schema: {name: 'strict', schema: strict}}, reviewFormat('ro'), assessmentFormat({levelCheck: true, criteria: [{id: 'c1'}]}, 'ro')];
  answer = () => json(message('{"reply":"Hei"}'));
  for (const response_format of forms) {
    const before = JSON.stringify(response_format);
    await thinker('chat').chat.completions.create({...asked, response_format}, {});
    const sentForm = JSON.parse(calls.at(-1).body).output_config.format.schema, names = [];
    JSON.stringify(sentForm, (name, value) => { names.push(name); return value; });
    assert.ok(!names.some(name => /^(minLength|maxLength|maxItems|minimum|maximum|nullable)$/.test(name)), names.join());
    assert.deepEqual(Object.keys(sentForm.properties), Object.keys(response_format.json_schema.schema.properties), 'the reply keeps its place');
    assert.equal(JSON.stringify(response_format), before);
  }
  assert.match(JSON.parse(calls.at(-3).body).output_config.format.schema.properties.lead.description, /maxLength: 240/);
  // The quick model does not think first, and has no other model to hand a request to.
  use({LLM_MODEL: 'anthropic/claude-haiku-5-5'}); answer = () => json(message('{"reply":"Hei"}'));
  await thinker('chat').chat.completions.create({...asked, response_format: {type: 'json_object'}}, {});
  const quick = JSON.parse(calls.at(-1).body);
  assert.deepEqual([quick.thinking, quick.max_tokens, quick.fallbacks, quick.output_config], [{type: 'disabled'}, 100, undefined, {effort: 'low'}]); assert.match(quick.system[0].text, /JSON/);
});

test('the check at the start leaves aside what is set up wrongly, and keeps what is only busy', async () => {
  const chosen = {VOICE_TTS_PROVIDER: 'elevenlabs', ELEVENLABS_API_KEY: 'eleven-secret', ELEVENLABS_FEMALE_VOICE_ID: 'her', ELEVENLABS_VOICE_ID: 'him',
    VOICE_STT_PROVIDER: 'acme', ACME_KEY: 'acme-secret', STT_PROVIDER_ACME: {url: 'https://ears.acme.test/listen', keyVariable: 'ACME_KEY'},
    LLM_MODEL: 'brain/b1', LLM_PROVIDER_BRAIN: {url: 'https://brain.test/v1', keyVariable: 'ACME_KEY'}};
  const quiet = {log() {}};
  assert.ok((await checkProviders(quiet)).every(line => !/NU/.test(line))); assert.equal(calls.length, 0, 'the defaults are not tried');
  use(chosen);
  const good = call => call.url.includes('elevenlabs') ? new Response(Buffer.from('ID3 audio')) : call.url.includes('ears') ? json({text: 'Hello'})
    : JSON.parse(call.body).stream ? sse([{choices: [{delta: {content: '{"reply":"Hei"}'}, finish_reason: 'stop'}]}, '[DONE]']) : json({choices: [{finish_reason: 'stop', message: {content: '{"reply":"Hei"}'}}]});
  answer = good;
  let lines = await checkProviders(quiet);
  assert.ok(lines.every(line => /verificat în/.test(line)), lines.join('\n')); assert.equal(calls.length, 4);
  assert.deepEqual(config.PARTS.map(part => config.active(part).name), ['elevenlabs', 'acme', 'brain', 'brain', 'brain']);

  answer = call => (call.url.includes('elevenlabs') ? json({detail: 'bad key eleven-secret'}, 401) : call.url.includes('ears') ? json({}, 503) : json({choices: [{finish_reason: 'stop', message: {content: 'Hei'}}]}));
  lines = await checkProviders(quiet);
  assert.match(lines[0], /NU merge: cheia nu este acceptată.*cod 401.*Folosesc cartesia/); assert.ok(!lines.join().includes('eleven-secret'));
  assert.match(lines[1], /rămâne ales/); assert.match(lines[3], /"json": "object"/);
  assert.deepEqual(config.PARTS.map(part => config.active(part).name), ['cartesia', 'acme', 'openai', 'openai', 'openai']);
  assert.equal(conversationSettings().streamModel, 'gpt-4.1-mini', 'the default is used whole');
  answer = () => new Response(Buffer.from('ID3'));
  assert.equal((await lessonSpeech({text: 'Etter kontrollen', voice: 'nora'})).headers['X-Audio-Provider'], 'cartesia');
});

const ELEVEN = {ELEVENLABS_API_KEY: 'eleven-secret', ELEVENLABS_FEMALE_VOICE_ID: 'her', ELEVENLABS_VOICE_ID: 'him'};
const ACME = {ACME_KEY: 'acme-secret', TTS_PROVIDER_ACME: {url: 'https://voice.acme.test/{voice}', keyVariable: 'ACME_KEY', voices: {default: 'ana'}}};
// Who speaks, as the app is told, for one voice in one language.
let line = 0;
const speaks = async (voice, locale) => (await lessonSpeech({text: `Hei ${line++}`, voice, locale})).headers['X-Audio-Provider'];

test('each voice and each language can have a provider of its own, and the rest stay as they were', async () => {
  use({...ELEVEN, ...ACME, VOICE_TTS_MIX: {male: 'ElevenLabs', ro: 'openai', de: {nora: 'acme', male: 'cartesia'}}});
  assert.deepEqual(config.problems(), []);
  assert.equal(await speaks('nora', 'no-NO'), 'cartesia'); assert.equal(await speaks('female', 'no-NO'), 'cartesia');
  assert.equal(await speaks('male', 'no-NO'), 'elevenlabs'); assert.match(calls.at(-1).url, /\/him\?/);
  // The language is named more exactly than the voice.
  assert.equal(await speaks('nora', 'de-DE'), 'acme'); assert.equal(await speaks('male', 'de-DE'), 'cartesia'); assert.equal(await speaks('female', 'de-DE'), 'cartesia');
  assert.equal((await feedbackSpeech('Bravo!', undefined, 'ro')).provider, 'openai'); assert.equal((await feedbackSpeech('Well done!', undefined, 'en')).provider, 'cartesia');
  // The general choice may be another one, with some voices given back to Cartesia.
  use({VOICE_TTS_PROVIDER: 'acme', VOICE_TTS_MIX: {nora: 'cartesia'}});
  assert.deepEqual([await speaks('nora', 'fr-FR'), await speaks('female', 'fr-FR'), await speaks('male', 'fr-FR')], ['cartesia', 'acme', 'acme']);
});

test('the same sentence spoken by two providers is never mixed up, and the older route asks for the right voice', async () => {
  use({...ELEVEN, VOICE_TTS_MIX: {male: 'elevenlabs'}});
  for (const [voice, provider] of [['male', 'elevenlabs'], ['nora', 'cartesia'], ['male', 'elevenlabs-cache'], ['nora', 'cartesia-cache']])
    assert.equal((await lessonSpeech({text: 'To stemmer.', voice, locale: 'no-NO'})).headers['X-Audio-Provider'], provider);
  const http = require('node:http'), server = require('express')().use(require('./routes/speech')).listen(0);
  await new Promise(ready => server.once('listening', ready));
  const ask = query => new Promise((done, failed) => http.get(`http://127.0.0.1:${server.address().port}/?${query}`, res => { res.resume(); done(res.headers['x-audio-provider']); }).on('error', failed));
  assert.equal(await ask('text=God+dag&voice=male&provider=cartesia'), 'elevenlabs'); assert.equal(await ask('text=God+dag&voice=female&provider=cartesia'), 'cartesia');
  server.closeAllConnections(); server.close();
});

test('Cartesia and ElevenLabs both speak while the sentence is written, each for its own voices', () => {
  use({...ELEVEN, VOICE_TTS_MIX: {male: 'elevenlabs', de: {nora: 'elevenlabs'}, es: 'openai'}});
  const opened = [];
  class Socket extends EventEmitter { constructor(url) { super(); this.readyState = 0; opened.push(new URL(url).host); } send() {} close() {} }
  for (const [voice, locale] of [['nora', 'no-NO'], ['male', 'no-NO'], ['nora', 'de-DE'], ['nora', 'es-ES']]) {
    const speech = openLessonSpeech({voice, locale, Socket});
    if (locale === 'es-ES') assert.equal(speech, null, 'each sentence is made whole'); else speech.cancel();
  }
  assert.deepEqual(opened, ['api.cartesia.ai', 'api.elevenlabs.io', 'api.elevenlabs.io']);
  // Both are made ready for a reply, because its language is not known yet.
  assert.equal(require('./providers/speech').cartesiaSpeaks(), true);
  use({VOICE_TTS_MIX: {nora: 'elevenlabs'}}); assert.equal(require('./providers/speech').cartesiaSpeaks(), false);
});

test('a mistake in the mix touches only the voices it is about', async () => {
  for (const [mix, expected] of [['{male: elevenlabs}', /VOICE_TTS_MIX.*JSON/], [{narrator: 'openai'}, /„narrator”.*nora, female, male/], [{xx: 'openai'}, /„xx”/], [{male: {nb: 'openai'}}, /„male”/], [{nb: {tutor: 'openai'}}, /„nb”/], [{nb: 3}, /„nb”/]]) {
    config.reset(); use({...ACME, VOICE_TTS_PROVIDER: 'acme', VOICE_TTS_MIX: mix});
    assert.match(config.problems()[0].detail, expected); assert.equal(config.problems()[0].part, 'mix');
    assert.equal(await speaks('male', 'no-NO'), 'acme', 'the general choice stays');
    assert.match((await checkProviders({log() {}}))[1], /^Vocile alese separat: NU le pot folosi\. .*Folosesc acme\.$/);
  }
  delete process.env.VOICE_TTS_PROVIDER; config.reset();
  // One provider has no key, another no voice for women, a third does not speak the language.
  use({VOICE_TTS_MIX: {male: 'elevenlabs', ro: 'openai', de: 'acme'}, TTS_PROVIDER_ACME: {...ACME.TTS_PROVIDER_ACME, languages: ['nb']}});
  assert.deepEqual(config.problems().map(({part}) => part), ['tts:elevenlabs', 'tts:acme']);
  assert.match(config.problems()[0].detail, /ELEVENLABS_API_KEY/); assert.match(config.problems()[1].detail, /„de”/);
  assert.deepEqual([await speaks('male', 'no-NO'), await speaks('nora', 'de-DE'), await speaks('nora', 'ro-RO')], ['cartesia', 'cartesia', 'openai']);
  // Only the voices really given to ElevenLabs must be chosen there.
  use({ELEVENLABS_API_KEY: 'x', ELEVENLABS_VOICE_ID: 'him'}); delete process.env.TTS_PROVIDER_ACME; use({VOICE_TTS_MIX: {male: 'elevenlabs'}});
  assert.deepEqual(config.problems(), []);
  use({VOICE_TTS_MIX: {female: 'elevenlabs'}}); assert.match(config.problems()[0].detail, /ELEVENLABS_FEMALE_VOICE_ID/);
  assert.ok(!printed.join().includes('secret'));
});

test('the check at the start tries each place in the mix and gives up only the provider that fails', async () => {
  use({...ELEVEN, ...ACME, VOICE_TTS_MIX: {male: 'elevenlabs', ro: 'elevenlabs', de: {nora: 'acme'}, nora: 'cartesia'}});
  const heard = [];
  let lines = await checkProviders({log: text => heard.push(text)});
  assert.equal(lines.length, 8); assert.deepEqual(heard, lines.map(text => 'PROVIDERI | ' + text));
  assert.equal(lines[0], 'Vocea: cartesia'); assert.match(lines[1], /^Vocea pentru bărbat, ro: elevenlabs, verificat în/);
  assert.match(lines[2], /^Vocea pentru de \(Nora\): acme, verificat în/); assert.equal(lines[3], 'Vocea pentru Nora: cartesia'); assert.equal(lines[4], 'Urechile: deepgram');
  assert.deepEqual(calls.map(({url}) => url.replace(/\?.*/, '').split('/').at(-1)).sort(), ['ana', 'her', 'him']);
  // A wrong voice at ElevenLabs leaves acme and Cartesia alone; a busy acme stays chosen.
  answer = call => (call.url.includes('elevenlabs') ? json({detail: 'no such voice'}, 404) : json({}, 503));
  lines = await checkProviders({log() {}});
  assert.match(lines[1], /elevenlabs NU merge: .*cod 404.*Folosesc cartesia/); assert.match(lines[2], /acme, rămâne ales/);
  answer = () => new Response(Buffer.from('ID3'));
  assert.deepEqual([await speaks('male', 'no-NO'), await speaks('nora', 'de-DE'), await speaks('female', 'no-NO')], ['cartesia', 'acme', 'cartesia']);
});
