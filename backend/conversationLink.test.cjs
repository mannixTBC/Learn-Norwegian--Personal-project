const {test} = require('node:test');
const assert = require('node:assert/strict');
const {once, EventEmitter} = require('node:events');
const {randomUUID} = require('node:crypto');
const express = require('express');
const {WebSocket} = require('ws');
const link = require('./conversationLink');
const dictation = require('./liveDictation');

const owner = randomUUID(), session = randomUUID();

// A transcription provider that records what it is sent.
function provider() {
  const made = [];
  const connect = language => {
    const upstream = Object.assign(new EventEmitter(), {language, readyState:WebSocket.CONNECTING, sent:[],
      send(data) { this.sent.push(Buffer.isBuffer(data) ? data : String(data)); },
      terminate() { this.readyState = WebSocket.CLOSED; this.terminated = true; },
      accept() { this.readyState = WebSocket.OPEN; this.emit('open'); }});
    made.push(upstream); return upstream;
  };
  return {made, open:language => dictation.open(language, connect)};
}

async function fixture(t, options = {}) {
  const state = {checks:0, served:[], reserved:0, released:0, stt:provider()};
  const authenticate = (req, res, next) => {
    state.checks++;
    if (req.headers.authorization !== 'Bearer good') return res.status(401).json({});
    Object.assign(req, {userId:owner, accessToken:'good', verifiedUser:{id:owner}, userEmail:null});
    next();
  };
  const app = express();
  app.post('/api/conversations/v2/sessions/:id/turns', (req, res, next) => {
    const proved = link.identity(req);
    if (proved) { Object.assign(req, proved); return next(); }
    authenticate(req, res, () => { link.renew(req); next(); });
  }, express.json(), (req, res) => {
    state.served.push({owner:req.userId, body:req.body, linked:!!req.get('X-NordLingo-Link'), client:req.get('X-NordLingo-Client'), wav:req.get('X-NordLingo-Turn-Audio')});
    if (req.body.text === 'conflict') return res.status(409).json({code:'REVISION_CONFLICT'});
    res.set('Content-Type', 'text/event-stream; charset=utf-8');
    res.write('data: ' + JSON.stringify({type:'text', text:'Hei.'}) + '\n\n');
    res.write('data: ' + JSON.stringify({type:'audio', text:'Hei.', audio:'QUJD'}) + '\n\n');
    if (req.body.text === 'hang') return state.hung = res.on('close', () => { state.closed = true; });
    res.end('data: ' + JSON.stringify({type:'result', body:{id:req.params.id, revision:2}}) + '\n\n');
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  process.env.DEEPGRAM_API_KEY ||= 'test';
  const upgrade = link.create({port, authenticate, enabled:() => options.enabled !== false, openDictation:state.stt.open,
    reserve() { if (state.busy) throw Object.assign(new Error('busy'), {code:'STT_RATE_LIMIT'}); state.reserved++; return () => { state.released++; }; }});
  server.on('upgrade', (req, socket, head) => { if (!upgrade(req, socket, head)) socket.destroy(); });
  const sockets = [];
  t.after(() => { for (const socket of sockets) socket.terminate(); server.close(); server.closeAllConnections(); });
  const connect = (token = 'good') => {
    const socket = new WebSocket('ws://127.0.0.1:' + port + link.PATH, {headers:{Authorization:'Bearer ' + token, 'X-NordLingo-Client':'android'}});
    sockets.push(socket);
    const messages = [], waiting = [];
    socket.on('message', data => { messages.push(JSON.parse(data)); for (const check of [...waiting]) check(); });
    const until = match => new Promise(resolve => {
      const check = () => { const found = messages.find(match); if (found) { waiting.splice(waiting.indexOf(check), 1); resolve(found); } };
      waiting.push(check); check();
    });
    return {socket, messages, until, say:message => socket.send(JSON.stringify(message))};
  };
  return {state, port, connect, leave:upgrade.leave};
}

test('an account that cannot be proved gets no link', async t => {
  const {connect} = await fixture(t);
  const {socket} = connect('bad');
  const [error] = await once(socket, 'error');
  assert.match(error.message, /401/);
});

test('a disabled server refuses the link so the app keeps its ordinary requests', async t => {
  const {connect} = await fixture(t, {enabled:false});
  const [error] = await once(connect().socket, 'error');
  assert.match(error.message, /404/);
});

test('a turn is streamed down the link without a second account check', async t => {
  const {state, connect} = await fixture(t);
  const client = connect();
  assert.deepEqual(await client.until(m => m.type === 'ready'), {type:'ready', dictation:true});
  client.say({type:'turn', id:'a', session, body:{commandId:randomUUID(), expectedRevision:1, text:'Hei'}});
  const end = await client.until(m => m.type === 'turn-end');
  assert.deepEqual(end, {type:'turn-end', id:'a', status:200});
  assert.deepEqual(client.messages.filter(m => m.type === 'turn').map(m => m.event.type), ['text', 'audio', 'result']);
  assert.equal(client.messages.find(m => m.event?.type === 'result').event.body.id, session);
  assert.equal(state.checks, 1);
  assert.deepEqual({...state.served[0], body:undefined}, {owner, body:undefined, linked:true, client:'android', wav:undefined});
});

test('a refused turn reaches the app with its status and code', async t => {
  const {connect} = await fixture(t);
  const client = connect();
  await client.until(m => m.type === 'ready');
  client.say({type:'turn', id:'b', session, body:{commandId:randomUUID(), expectedRevision:1, text:'conflict'}});
  assert.deepEqual(await client.until(m => m.type === 'turn-end'), {type:'turn-end', id:'b', status:409, body:{code:'REVISION_CONFLICT'}});
  client.say({type:'turn', id:'c', session:'nope', body:{}});
  assert.equal((await client.until(m => m.id === 'c')).status, 400);
});

test('when a new version takes over, quiet links close at once and a busy one after its turn', async t => {
  const {connect, leave} = await fixture(t);
  const quiet = connect(), busy = connect();
  await Promise.all([quiet, busy].map(client => client.until(m => m.type === 'ready')));
  busy.say({type:'turn', id:'g', session, body:{commandId:randomUUID(), expectedRevision:1, text:'hang'}});
  await busy.until(m => m.event?.type === 'audio');
  const gone = once(quiet.socket, 'close');
  assert.equal(leave(), 2);
  assert.equal((await gone)[0], 1001);
  assert.equal(leave(), 1); assert.equal(busy.socket.readyState, WebSocket.OPEN);
  const ended = once(busy.socket, 'close');
  busy.say({type:'abort', id:'g'});
  const timer = setInterval(leave, 10); await ended; clearInterval(timer);
  assert.equal(leave(), 0);
});

test('an abandoned turn stops on the server', async t => {
  const {state, connect} = await fixture(t);
  const client = connect();
  await client.until(m => m.type === 'ready');
  client.say({type:'turn', id:'d', session, body:{commandId:randomUUID(), expectedRevision:1, text:'hang'}});
  await client.until(m => m.event?.type === 'audio');
  client.say({type:'abort', id:'d'});
  while (!state.closed) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(client.messages.some(m => m.type === 'turn-end'), false);
});

test('the link secret proves nothing from outside the link', async t => {
  const {state, port, connect} = await fixture(t);
  await connect().until(m => m.type === 'ready');
  const response = await fetch('http://127.0.0.1:' + port + '/api/conversations/v2/sessions/' + session + '/turns',
    {method:'POST', headers:{'Content-Type':'application/json', 'X-NordLingo-Link':'0'.repeat(64)}, body:'{}'});
  assert.equal(response.status, 401);
  assert.equal(state.served.length, 0);
});

test('dictation uses a provider connection opened before the learner speaks', async t => {
  const {state, connect} = await fixture(t);
  const client = connect();
  await client.until(m => m.type === 'ready');
  client.say({type:'prepare'});
  while (!state.stt.made.length) await new Promise(resolve => setTimeout(resolve, 5));
  const upstream = state.stt.made[0];
  assert.equal(upstream.language, 'no');
  upstream.accept();
  client.say({type:'listen', id:'u1'});
  await client.until(m => m.type === 'listening' && m.id === 'u1');
  assert.equal(state.stt.made.length, 1);
  client.socket.send(Buffer.from([1, 2, 3]));
  client.say({type:'finish', id:'u1'});
  while (upstream.sent.length < 2) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(upstream.sent, [Buffer.from([1, 2, 3]), '{"type":"CloseStream"}']);
  upstream.emit('message', JSON.stringify({type:'Results', is_final:true, channel:{alternatives:[{transcript:'Hei'}]}}));
  upstream.emit('close', 1000);
  assert.equal((await client.until(m => m.type === 'heard')).event.channel.alternatives[0].transcript, 'Hei');
  assert.deepEqual(await client.until(m => m.type === 'heard-end'), {type:'heard-end', id:'u1', ok:true});
  assert.deepEqual([state.reserved, state.released], [1, 1]);
});

test('a prepared connection that died is replaced, and a busy account is told so', async t => {
  const {state, connect} = await fixture(t);
  const client = connect();
  await client.until(m => m.type === 'ready');
  client.say({type:'prepare'});
  while (!state.stt.made.length) await new Promise(resolve => setTimeout(resolve, 5));
  state.stt.made[0].accept();
  client.say({type:'listen', id:'u2'});
  await client.until(m => m.type === 'listening');
  state.stt.made[0].emit('close', 1006);
  while (state.stt.made.length < 2) await new Promise(resolve => setTimeout(resolve, 5));
  state.stt.made[1].accept();
  client.say({type:'cancel', id:'u2'});
  assert.deepEqual(await client.until(m => m.type === 'heard-end'), {type:'heard-end', id:'u2', ok:false});
  assert.equal(state.released, 1);
  state.busy = true;
  client.say({type:'listen', id:'u3'});
  assert.deepEqual(await client.until(m => m.id === 'u3'), {type:'heard-end', id:'u3', ok:false, code:'STT_RATE_LIMIT'});
});

test('a link remembers the session its turn saved and begins the next turn from the words heard', async t => {
  const {state, port, connect} = await fixture(t);
  const begun = [], reads = [], cancelled = [];
  link.sessions.engine({
    read: async (id, who) => { reads.push(id); return {id, ownerId:who, revision:4}; },
    prestart(key, who, snapshot, command) { begun.push({who, revision:snapshot.revision, command}); return true; },
    cancel(key) { cancelled.push(key); },
  });
  t.after(() => link.sessions.engine(undefined));
  const client = connect();
  await client.until(m => m.type === 'ready');
  const commandId = randomUUID();
  client.say({type:'listen', id:'u5', turn:{session, commandId, expectedRevision:4}});
  while (!state.stt.made.length) await new Promise(resolve => setTimeout(resolve, 5));
  const upstream = state.stt.made[0];
  upstream.accept();
  await client.until(m => m.type === 'listening');
  assert.deepEqual(reads, [session]);
  const heard = (transcript, is_final) => upstream.emit('message', JSON.stringify({type:'Results', is_final, channel:{alternatives:[{transcript}]}}));
  heard('Jeg liker', true); heard('fis', false);
  assert.equal(begun.length, 0);
  client.say({type:'finish', id:'u5'});
  while (!begun.length) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(begun[0], {who:owner, revision:4, command:{type:'turn', commandId, expectedRevision:4, text:'Jeg liker fis', source:'voice'}});
  heard('fisk.', true); heard('fisk.', true);
  assert.deepEqual(begun.map(b => b.command.text), ['Jeg liker fis', 'Jeg liker fisk.', 'Jeg liker fisk. fisk.']);
  upstream.emit('close', 1000);
  await client.until(m => m.type === 'heard-end');
  assert.equal(begun.length, 3);
  // Another revision than the remembered one begins nothing.
  client.say({type:'listen', id:'u6', turn:{session, commandId:randomUUID(), expectedRevision:9}});
  while (state.stt.made.length < 2) await new Promise(resolve => setTimeout(resolve, 5));
  state.stt.made[1].accept();
  await client.until(m => m.type === 'listening' && m.id === 'u6');
  state.stt.made[1].emit('message', JSON.stringify({type:'Results', is_final:true, channel:{alternatives:[{transcript:'Hei'}]}}));
  client.say({type:'finish', id:'u6'});
  state.stt.made[1].emit('close', 1000);
  await client.until(m => m.type === 'heard-end' && m.id === 'u6');
  assert.equal(begun.length, 3);
  // The remembered session answers only its own link, session, owner and revision.
  const request = {headers:{'x-nordlingo-link':'0'.repeat(64), authorization:'Bearer good'}, socket:{remoteAddress:'127.0.0.1'}};
  assert.equal(link.sessions.key(request), undefined);
  assert.equal(link.sessions.get(request, session, owner, 4), undefined);
  const before = cancelled.length;
  client.socket.close();
  while (cancelled.length === before) await new Promise(resolve => setTimeout(resolve, 5));
});

test('a conversation named when it opens is read and warmed before its first turn, once', async t => {
  const {connect} = await fixture(t);
  const reads = [], warmed = [];
  link.sessions.engine({
    read: async (id, who) => { reads.push(id); return id === session ? {id, ownerId:who, revision:0} : null; },
    warm(snapshot) { warmed.push(snapshot?.id); },
  });
  t.after(() => link.sessions.engine(undefined));
  const client = connect();
  await client.until(m => m.type === 'ready');
  const other = randomUUID();
  client.say({type:'prepare', session});
  client.say({type:'prepare', session});
  client.say({type:'prepare', session:'not-a-session'});
  client.say({type:'prepare', session:other});
  while (reads.length < 2 || warmed.length < 2) await new Promise(resolve => setTimeout(resolve, 5));
  await new Promise(resolve => setTimeout(resolve, 20));
  // Opening the link warms in general; the conversation it then names is warmed as itself.
  assert.deepEqual(reads, [session, other]);
  assert.deepEqual(warmed, [undefined, session]);
});

test('closing the link releases what it held', async t => {
  const {state, connect} = await fixture(t);
  const client = connect();
  await client.until(m => m.type === 'ready');
  client.say({type:'listen', id:'u4'});
  while (!state.stt.made.length) await new Promise(resolve => setTimeout(resolve, 5));
  client.socket.close();
  while (!state.released) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(state.stt.made[0].terminated, true);
});
test('a pause heard while the learner still speaks begins the turn, and more words stop it', async t => {
  const {state, connect} = await fixture(t);
  const begun = [], cancelled = [];
  link.sessions.engine({
    read: async (id, who) => ({id, ownerId:who, revision:4}),
    prestart(key, who, snapshot, command) { begun.push(command.text); return true; },
    cancel(key) { cancelled.push(key); },
  });
  process.env.CONVERSATION_V2_AHEAD_PAUSES = 'true';
  t.after(() => { link.sessions.engine(undefined); delete process.env.CONVERSATION_V2_AHEAD_PAUSES; });
  const client = connect();
  await client.until(m => m.type === 'ready');
  client.say({type:'listen', id:'p1', turn:{session, commandId:randomUUID(), expectedRevision:4}});
  while (!state.stt.made.length) await new Promise(resolve => setTimeout(resolve, 5));
  const upstream = state.stt.made[0];
  upstream.accept();
  await client.until(m => m.type === 'listening');
  await new Promise(resolve => setTimeout(resolve, 20));
  const heard = (transcript, is_final, speech_final) => upstream.emit('message', JSON.stringify({type:'Results', is_final, speech_final, channel:{alternatives:[{transcript}]}}));
  const seen = async () => { client.say({type:'prepare'}); await new Promise(resolve => setTimeout(resolve, 20)); };
  // A finished part without a pause begins nothing; a pause does.
  heard('Jeg liker', true, false); await seen();
  assert.deepEqual(begun, []);
  heard('fisk.', true, true); await seen();
  assert.deepEqual(begun, ['Jeg liker fisk.']);
  // More words stop that start, and the next pause begins again.
  heard('og', false, false); await seen();
  assert.equal(cancelled.length, 1);
  heard('og ris.', true, true); await seen();
  assert.deepEqual(begun, ['Jeg liker fisk.', 'Jeg liker fisk. og ris.']);
  // Released with the same words: nothing is begun twice.
  client.say({type:'finish', id:'p1'}); await seen();
  assert.equal(begun.length, 2);
  upstream.emit('close', 1000);
  await client.until(m => m.type === 'heard-end');
});

test('what was dictated is kept for its conversation in seconds, also when it is cancelled', async t => {
  const speech = require('./dialogueSpeech'), {state, connect} = await fixture(t), client = connect(), id = randomUUID();
  await client.until(m => m.type === 'ready');
  client.say({type:'prepare', session:id});
  while (!state.stt.made[0]) await new Promise(done => setImmediate(done));
  state.stt.made[0].accept();
  client.say({type:'listen', id:'m1'});
  await client.until(m => m.type === 'listening');
  state.stt.made[0].emit('message', JSON.stringify({type:'Results', start:0, duration:3.5, is_final:true, channel:{alternatives:[{transcript:'Hei.'}]}}));
  state.stt.made[0].emit('message', JSON.stringify({type:'Results', start:3.5, duration:2, channel:{alternatives:[{transcript:''}]}}));
  await client.until(m => m.type === 'heard');
  client.say({type:'cancel', id:'m1'});
  await client.until(m => m.type === 'heard-end');
  assert.equal(speech.settle(owner, id, {text:'Hei.', source:'voice', reply:''}), 6);
});
