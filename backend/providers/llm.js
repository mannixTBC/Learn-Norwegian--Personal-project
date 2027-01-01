'use strict';
// The brains other than OpenAI's own: Claude, Gemini and any service that speaks the
// OpenAI format, described by an LLM_PROVIDER_<NAME> variable. Each one is offered behind
// the single call the tutors use, chat.completions.create, and answers in its shape.
const config = require('./config');
const {fill, headers} = require('./http');

// Models that think before they answer count those thoughts in the length limit.
const THINKING = 3000;
const GEMINI = {url: 'https://generativelanguage.googleapis.com/v1beta/openai', extra: {reasoning_effort: 'low'}, extraTokens: THINKING};
const clients = new Map();
const once = (key, make) => { if (!clients.has(key)) clients.set(key, make()); return clients.get(key); };

function asObject(messages, format) {
  const schema = format.json_schema?.schema;
  const rule = 'Answer with one JSON object and nothing else: no code fences, no text around it.'
    + (schema ? ' It must follow this JSON Schema exactly, with its fields written in this order: ' + JSON.stringify(schema) : '');
  const at = messages.findIndex(message => message.role === 'system');
  return at < 0 ? [{role: 'system', content: rule}, ...messages] : messages.map((message, index) => (index === at ? {...message, content: message.content + '\n\n' + rule} : message));
}

// Only what the OpenAI format has everywhere is sent; the rest is up to the description.
function compatible(name, about, model) {
  const url = about.url.replace(/\/+$/, '').replace(/\/chat\/completions$/, ''), sent = about.headers && headers(about.headers, about.key);
  const client = once(JSON.stringify([url, about.key, sent]), () => new (require('openai').default)({apiKey: about.key || 'none', baseURL: url, defaultHeaders: sent,
    organization: null, project: null, maxRetries: 0, fetch: (...request) => globalThis.fetch(...request)}));
  return body => {
    const {messages, response_format: format, max_completion_tokens: limit, temperature, stream, stream_options} = body;
    const loose = format && about.json === 'object';
    const request = {model, messages: loose ? asObject(messages, format) : messages, [about.tokensField || 'max_tokens']: limit + (about.extraTokens || 0),
      ...(temperature === undefined ? {} : {temperature}), ...(format ? {response_format: loose ? {type: 'json_object'} : format} : {}),
      ...(stream ? {stream, stream_options} : {}), ...fill(about.extra || {}, {model})};
    for (const field of about.drop || []) delete request[field];
    return options => client.chat.completions.create(request, options);
  };
}

const STOPS = {end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', model_context_window_exceeded: 'length', refusal: 'content_filter'};
const spent = usage => ({prompt_tokens: (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0),
  completion_tokens: usage.output_tokens || 0, prompt_tokens_details: {cached_tokens: usage.cache_read_input_tokens || 0}});

function claude(model, steady) {
  const key = config.env('ANTHROPIC_API_KEY');
  const {transformJSONSchema} = require('@anthropic-ai/sdk/lib/transform-json-schema');
  const client = once('claude' + key, () => new (require('@anthropic-ai/sdk').default)({apiKey: key, maxRetries: 0, fetch: (...request) => globalThis.fetch(...request)}));
  // When one of these declines a request, Anthropic answers it with another of its models.
  const rescued = /^claude-(fable-5-[12]|opus-5(-[56])?|sonnet-5-[56])$/.test(model), quick = model.startsWith('claude-haiku-5');
  const messagesApi = rescued ? client.beta.messages : client.messages;
  return body => {
    // Claude refuses limits on length and number in a schema; its library moves them into the
    // descriptions. The tutors check every answer themselves in any case.
    const format = body.response_format, schema = format?.json_schema && transformJSONSchema(format.json_schema.schema);
    const given = format && !schema ? asObject(body.messages, format) : body.messages;
    const system = given.filter(message => message.role === 'system').map(message => message.content);
    const talk = given.filter(message => message.role !== 'system').map(({role, content}) => ({role, content}));
    // A conversation here always begins with the learner; in lessons the tutor opens it.
    if (talk[0]?.role !== 'user') talk.unshift({role: 'user', content: '(The conversation begins.)'});
    const request = {model, max_tokens: body.max_completion_tokens + (quick ? 0 : THINKING), messages: talk,
      // A conversation's instructions are the same from turn to turn, so they are paid in full once.
      ...(system.length ? {system: system.map((text, index) => ({type: 'text', text, ...(steady && !index ? {cache_control: {type: 'ephemeral'}} : {})}))} : {}),
      ...(quick ? {thinking: {type: 'disabled'}} : {}),
      output_config: {...(/^claude-(haiku-4|sonnet-4-5)/.test(model) ? {} : {effort: 'low'}), ...(schema ? {format: {type: 'json_schema', schema}} : {})},
      ...(rescued ? {betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default'} : {})};
    return async options => {
      if (body.stream) return written(await messagesApi.create({...request, stream: true}, options));
      const answer = await messagesApi.create(request, options);
      const refused = answer.stop_reason === 'refusal', blocks = answer.content.filter(block => block.type === 'text');
      // With a schema the answer is the last text; otherwise it may come in several.
      const text = schema ? blocks.at(-1)?.text || '' : blocks.map(block => block.text).join('');
      return {model: answer.model, usage: spent(answer.usage), choices: [{index: 0, finish_reason: STOPS[answer.stop_reason] || 'invalid',
        message: {role: 'assistant', content: refused ? null : text, refusal: refused ? 'refused' : null}}]};
    };
  };
}
// Claude's events as the chunks of a streamed OpenAI answer.
async function* written(stream) {
  let usage = {};
  const part = (delta, finish_reason = null) => ({choices: [{index: 0, delta, finish_reason}]});
  try {
    for await (const event of stream) {
      if (event.type === 'message_start') usage = {...event.message.usage};
      else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') yield part({content: event.delta.text});
      else if (event.type === 'message_delta') {
        for (const [name, count] of Object.entries(event.usage || {})) if (typeof count === 'number') usage[name] = count;
        const reason = event.delta.stop_reason;
        if (reason === 'refusal') yield part({refusal: 'refused'}, STOPS.refusal);
        else if (reason) yield part({}, STOPS[reason] || 'invalid');
      }
    }
    yield {choices: [], usage: spent(usage)};
  } finally { stream.controller?.abort(); }
}

// Who thinks for a task (reply, chat or feedback), or null for OpenAI's own client.
function thinker(role) {
  const chosen = config.active(role);
  if (chosen.name === 'openai') return null;
  const prepare = chosen.custom ? compatible(chosen.name, chosen.custom, chosen.model)
    : chosen.name === 'anthropic' ? claude(chosen.model, role === 'reply') : compatible('gemini', {...GEMINI, key: config.env('GEMINI_API_KEY')}, chosen.model);
  return {name: chosen.name, model: chosen.model, chat: {completions: {create: (body, options) => prepare(body)({...options, maxRetries: 0})}}};
}

module.exports = {thinker};
