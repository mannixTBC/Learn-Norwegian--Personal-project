// One socket per open conversation, in both directions, for as long as the
// screen is open: the learner's dictation goes up, transcripts and Nora's
// streamed turns come down. The account is checked once when it opens.
//
// A turn is still served by the ordinary HTTP route, called inside this
// process, so quota, access, validation and saving stay in one place.
const { randomBytes } = require('node:crypto');
const http = require('node:http');
const { WebSocket, WebSocketServer } = require('ws');
const speech = require('./dialogueSpeech');

const PATH = '/api/conversations/v2/link';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const local = address => ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(address);
// secret -> the account a link proved. Never leaves this process.
const links = new Map();
const open = new Map();
const TRUST = 10*60000, LIFETIME = 60*60000, WARM = 90000;

const known = req => {
  const secret = req.headers['x-nordlingo-link'];
  const link = typeof secret === 'string' && links.get(secret);
  return link && local(req.socket?.remoteAddress) && req.headers.authorization === 'Bearer ' + link.identity.accessToken ? link : undefined;
};
// The account of a turn sent over a link, while its last full check is recent.
// Afterwards the route checks the same token in full again and renew() restarts the period.
exports.identity = req => { const link = known(req); return link && link.until > Date.now() ? link.identity : undefined; };
exports.renew = req => { const link = known(req); if (link) link.until = Date.now() + TRUST; };

// The session a link's last turn saved, and what the link may do ahead of a turn.
let engine;
exports.sessions = {
  engine(value) { engine = value; },
  key: req => known(req)?.secret,
  has: (req, id) => known(req)?.cache?.id === id,
  get(req, id, owner, revision) {
    const cache = known(req)?.cache;
    return cache && cache.id === id && cache.owner === owner && cache.snapshot.revision === revision ? structuredClone(cache.snapshot) : undefined;
  },
  put(req, id, owner, snapshot) { const link = known(req); if (link) link.cache = { id, owner, snapshot:structuredClone(snapshot) }; },
};

const refuse = (socket, status) => { socket.write('HTTP/1.1 ' + status + '\r\nConnection: close\r\n\r\n'); socket.destroy(); };

// The language the route for dictation tickets would use for this client, or nothing.
function dictationLanguage(req) {
  try {
    const { hears, languageCode } = require('./deepgramTranscription');
    const { languageMiddleware, requireTranscriptionLanguage } = require('./languageContext');
    let language = null;
    const res = { set() { return res; }, status() { return res; }, json() { return res; } };
    languageMiddleware({ headers:req.headers, get:name => req.headers[name.toLowerCase()], baseUrl:'/api/transcription', method:'POST', query:{} },
      res, () => { language = languageCode(requireTranscriptionLanguage()); });
    return language && hears(language) ? language : null;
  } catch { return null; }
}

// options: port of this server, authenticate (the account check of the HTTP routes),
// reserve (the shared dictation guard), unlimited(req), openDictation, enabled.
exports.create = ({ port, authenticate, reserve, unlimited = () => false, openDictation = require('./liveDictation').open,
  enabled = () => process.env.CONVERSATION_V2_ENABLED === 'true' }) => {
  const server = new WebSocketServer({ noServer:true, maxPayload:65536 });
  const agent = new http.Agent({ keepAlive:true });
  // Closes the links on which nothing is being said, so that the app opens them again on
  // the server's new version, and returns how many are still open.
  upgrade.leave = () => { for (const client of server.clients) client.rest?.(); return server.clients.size; };
  return upgrade;
  // Returns false when the request is not for the link.
  function upgrade(req, socket, head) {
    if (req.url !== PATH) return false;
    if (!enabled()) { refuse(socket, '404 Not Found'); return true; }
    socket.on('error', () => {});
    let settled = false;
    const deny = status => { if (!settled) { settled = true; refuse(socket, status); } };
    const res = { status(code) { this.code = code; return this; }, json() { deny(this.code === 403 ? '403 Forbidden' : this.code >= 500 ? '503 Service Unavailable' : '401 Unauthorized'); return this; } };
    Promise.resolve(authenticate(req, res, () => {
      if (settled) return;
      settled = true;
      if (socket.destroyed) return;
      if ((open.get(req.userId) || 0) >= 3) return refuse(socket, '429 Too Many Requests');
      server.handleUpgrade(req, socket, head, client => serve(client, req));
    })).catch(() => deny('503 Service Unavailable'));
    return true;
  }

  function serve(client, req) {
    const owner = req.userId, secret = randomBytes(32).toString('hex'), token = req.accessToken;
    const link = { secret, until:Date.now() + TRUST, identity:{ verifiedUser:req.verifiedUser, userId:owner, userEmail:req.userEmail, accessToken:token } };
    links.set(secret, link); open.set(owner, (open.get(owner) || 0) + 1);
    const language = dictationLanguage(req);
    const turns = new Map();
    let dictation, warm, warmTimer, beating = true, conversation;
    const send = message => { if (client.readyState === WebSocket.OPEN) client.send(typeof message === 'string' ? message : JSON.stringify(message)); };
    const life = setTimeout(() => client.close(1000), LIFETIME);
    const beat = setInterval(() => {
      if (!beating) return client.terminate();
      beating = false; client.ping();
    }, 25000);
    client.on('pong', () => { beating = true; });

    const dropWarm = () => { clearTimeout(warmTimer); warm?.cancel(); warm = undefined; };
    // Connects to the transcription provider before the learner speaks, for a short while only.
    function prepare() {
      if (!language || dictation || (warm && !warm.ended)) return;
      dropWarm();
      warm = openDictation(language);
      warmTimer = setTimeout(dropWarm, WARM);
    }
    // Reads a conversation of this learner's before its turn arrives, and has the model
    // ready for it. Once per conversation, and a few conversations per link at most.
    const preloaded = new Set();
    function preload(wanted) {
      if (!engine || !uuid.test(wanted) || link.cache?.id === wanted || preloaded.has(wanted) || preloaded.size >= 5) return;
      preloaded.add(wanted);
      Promise.resolve().then(() => engine.read(wanted, owner)).then(snapshot => {
        if (!snapshot || snapshot.ownerId !== owner || link.cache?.id === wanted || !links.has(secret)) return;
        link.cache = { id:wanted, owner, snapshot };
        try { engine.warm?.(snapshot); } catch {}
      }).catch(() => { preloaded.delete(wanted); });
    }
    // The turn the app will send if this utterance comes out as heard so far.
    const expected = turn => turn && uuid.test(turn.session) && uuid.test(turn.commandId) && Number.isSafeInteger(turn.expectedRevision)
      ? { session:turn.session, commandId:turn.commandId, expectedRevision:turn.expectedRevision } : undefined;
    // Begins that turn's model work from the words heard so far. It is used only
    // if the turn then arrives with exactly these words.
    function ahead(current) {
      const text = current.text.trim(), turn = current.turn;
      if (!turn || !engine || !text || text.length > 1200 || text === current.begun) return;
      const cache = link.cache;
      if (!cache || cache.id !== turn.session || cache.snapshot.revision !== turn.expectedRevision) return;
      try {
        if (engine.prestart(secret, owner, cache.snapshot, { type:'turn', commandId:turn.commandId, expectedRevision:turn.expectedRevision, text, source:'voice' })) current.begun = text;
      } catch {}
    }
    function listen(id, turn) {
      if (typeof id !== 'string' || id.length > 64) return;
      if (!language || dictation) return send({ type:'heard-end', id, ok:false });
      let release;
      try { release = reserve(owner, unlimited(req)); }
      catch (error) { return send({ type:'heard-end', id, ok:false, code:error.code }); }
      const current = dictation = { id, sent:false, turn:expected(turn), said:'', text:'', early:0, timer:setTimeout(() => current.source.cancel(), 70000) };
      // The first turn of a link has no remembered session yet: read it while the learner speaks.
      if (current.turn) preload(current.turn.session);
      const spokenIn = current.turn?.session || conversation || link.cache?.id, clock = speech.clock();
      const attach = (source, prepared) => {
        current.source = source;
        source.use({
          ready() { send({ type:'listening', id }); },
          results(event) {
            clock.hear(event);
            send('{"type":"heard","id":' + JSON.stringify(id) + ',"event":' + JSON.stringify(event) + '}');
            // The app's own rule: final parts add up, and the newest part may still change.
            const part = event.channel?.alternatives?.[0]?.transcript;
            if (typeof part !== 'string' || !part) return;
            current.text = [current.said, part].filter(Boolean).join(' ');
            if (event.is_final) current.said = current.text;
            if (current.finishing) ahead(current);
            // While the learner still holds the button: a pause the provider heard begins
            // the turn from the words so far, a few times at most, and more words stop it.
            else if (process.env.CONVERSATION_V2_AHEAD_PAUSES === 'true') {
              if (current.begun && current.text.trim() !== current.begun) { current.begun = undefined; try { engine?.cancel(secret); } catch {} }
              if (event.is_final && event.speech_final === true && current.early < 3 && !current.begun) {
                ahead(current);
                if (current.begun) { current.early++; current.begunAt = Date.now(); }
              }
            }
          },
          end(ok) {
            if (current.source !== source) return;
            // A connection prepared earlier that failed before carrying audio is replaced once.
            if (!ok && prepared && !current.sent && !current.cancelled && client.readyState === WebSocket.OPEN) return attach(openDictation(language), false);
            // What the app keeps is the final parts alone.
            if (ok && current.finishing) { current.text = current.said; ahead(current); }
            clearTimeout(current.timer); release();
            speech.note(owner, spokenIn, clock.seconds);
            if (dictation === current) dictation = undefined;
            send({ type:'heard-end', id, ok });
          },
        });
      };
      const prepared = warm && !warm.ended ? warm : undefined;
      warm = undefined; clearTimeout(warmTimer);
      attach(prepared || openDictation(language), !!prepared);
    }
    client.rest = () => { if (!dictation && !turns.size) client.close(1001); };
    const stopDictation = () => { if (dictation) { dictation.cancelled = true; dictation.source.cancel(); } };

    function turn({ id, session, body, audio }) {
      if (typeof id !== 'string' || id.length > 64) return;
      const fail = status => send({ type:'turn-end', id, status });
      if (!uuid.test(session) || !body || typeof body !== 'object' || turns.has(id) || turns.size >= 2) return fail(400);
      const payload = Buffer.from(JSON.stringify(body));
      if (payload.length > 16000) return fail(413);
      conversation = session;
      prepare();
      const request = http.request({ host:'127.0.0.1', port, agent, method:'POST', path:'/api/conversations/v2/sessions/' + session + '/turns',
        headers:{ authorization:'Bearer ' + token, 'x-nordlingo-link':secret, 'content-type':'application/json', 'content-length':payload.length,
          accept:'text/event-stream', 'x-nordlingo-turn-stream':'1', ...(audio === 'wav' || audio === 'pcm' ? { 'x-nordlingo-turn-audio':audio } : {}),
          ...(req.headers['x-nordlingo-client'] ? { 'x-nordlingo-client':req.headers['x-nordlingo-client'] } : {}) } });
      turns.set(id, request);
      const done = message => { if (turns.get(id) === request) { turns.delete(id); send(message); } };
      request.on('error', () => done({ type:'turn-end', id, status:0 }));
      request.on('response', response => {
        response.setEncoding('utf8');
        let pending = '';
        const stream = /text\/event-stream/.test(response.headers['content-type'] || '');
        response.on('data', chunk => {
          pending += chunk;
          if (!stream) { if (pending.length > 200000) request.destroy(); return; }
          let end;
          while ((end = pending.indexOf('\n\n')) >= 0) {
            const frame = pending.slice(0, end); pending = pending.slice(end + 2);
            if (frame.startsWith('data: ') && turns.get(id) === request) send('{"type":"turn","id":' + JSON.stringify(id) + ',"event":' + frame.slice(6) + '}');
          }
        });
        response.on('error', () => done({ type:'turn-end', id, status:0 }));
        response.on('end', () => {
          let json;
          if (!stream) try { json = JSON.parse(pending); } catch {}
          done({ type:'turn-end', id, status:response.statusCode, ...(json === undefined ? {} : { body:json }) });
        });
      });
      request.end(payload);
    }

    client.on('message', (data, binary) => {
      if (binary) { if (dictation) { dictation.sent = true; if (!dictation.source.audio(data)) stopDictation(); } return; }
      let message;
      try { message = JSON.parse(data.toString()); } catch { return client.close(1008); }
      if (!message || typeof message !== 'object') return client.close(1008);
      if (message.type === 'prepare') { prepare(); if (typeof message.session === 'string') { if (uuid.test(message.session)) conversation = message.session; preload(message.session); } }
      else if (message.type === 'listen') listen(message.id, message.turn);
      else if (message.type === 'finish') {
        if (dictation?.id !== message.id) return;
        if (!dictation.source.finish()) return stopDictation();
        // An early start is dropped after a few seconds: begin again rather than trust an old one.
        if (dictation.begunAt && Date.now() - dictation.begunAt > 5000) dictation.begun = undefined;
        dictation.finishing = true; ahead(dictation);
      }
      else if (message.type === 'cancel') { if (dictation?.id === message.id) stopDictation(); }
      else if (message.type === 'turn') turn(message);
      else if (message.type === 'abort') { const request = turns.get(message.id); if (request) { turns.delete(message.id); request.destroy(); } }
      else client.close(1008);
    });
    client.on('error', () => client.terminate());
    client.on('close', () => {
      clearTimeout(life); clearInterval(beat);
      links.delete(secret);
      const count = (open.get(owner) || 1) - 1;
      if (count) open.set(owner, count); else open.delete(owner);
      for (const request of turns.values()) request.destroy();
      turns.clear(); stopDictation(); dropWarm(); engine?.cancel(secret);
    });
    send({ type:'ready', dictation:!!language });
    // The learner has opened a conversation: have the model ready for its first turn.
    try { engine?.warm?.(); } catch {}
  }
};
exports.PATH = PATH;
