'use strict';
// What the providers described by variables have in common: filling in a description,
// one request with a time limit, and reading a field of the answer.
const MAX_ANSWER = 12_000_000;
const fail = (message, status, extra) => Object.assign(new Error(message), {status, ...extra});
// What the provider answered, for the check at the start alone: it is never logged or
// passed on with the error, because in use it may repeat the learner's words.
async function said(error, response) {
  const text = await response.text().catch(() => '');
  return Object.defineProperty(error, 'said', {value: text.slice(0, 600), enumerable: false});
}

// "{speed}" alone becomes the value itself, so a number stays a number; inside a longer
// text it is written into it. A field whose value is not known for this request is left out.
function fill(template, values) {
  if (typeof template === 'string') {
    const alone = /^\{(\w+)\}$/.exec(template);
    if (alone && Object.hasOwn(values, alone[1])) return values[alone[1]];
    return template.replace(/\{(\w+)\}/g, (whole, name) => (Object.hasOwn(values, name) ? String(values[name] ?? '') : whole));
  }
  if (Array.isArray(template)) return template.map(entry => fill(entry, values)).filter(entry => entry !== undefined);
  if (template && typeof template === 'object')
    return Object.fromEntries(Object.entries(template).map(([name, entry]) => [name, fill(entry, values)]).filter(([, entry]) => entry !== undefined));
  return template;
}
const address = (template, values) => template.replace(/\{(\w+)\}/g, (whole, name) => (Object.hasOwn(values, name) ? encodeURIComponent(String(values[name] ?? '')) : whole));
const headers = (given, key) => fill(given || (key ? {Authorization: 'Bearer {key}'} : {}), {key});

// "data.audio" or "results.0.text"
const field = (value, path) => String(path).split('.').reduce((at, name) => (at === null || at === undefined ? undefined : at[name]), value);

async function request(url, options, {signal, timeout = 25_000, provider, message, event}) {
  const limit = AbortSignal.timeout(timeout);
  let response;
  try {
    // A key must not follow a redirect to another address.
    response = await fetch(url, {...options, redirect: 'error', signal: signal ? AbortSignal.any([signal, limit]) : limit});
  } catch (error) {
    if (signal?.aborted) throw error;
    throw Object.defineProperty(fail(message, limit.aborted ? 504 : 502, {provider}), 'cause', {value: error, enumerable: false});
  }
  if (response.ok) return response;
  console.warn(JSON.stringify({event, provider, status: response.status}));
  throw await said(fail(message, response.status === 429 ? 429 : 502, {provider, providerStatus: response.status}), response);
}

async function bytes(response, message) {
  const parts = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > MAX_ANSWER) { response.body.cancel?.().catch(() => {}); throw fail(message, 502); }
    parts.push(chunk);
  }
  return Buffer.concat(parts, size);
}

module.exports = {fail, said, fill, address, headers, field, request, bytes};
