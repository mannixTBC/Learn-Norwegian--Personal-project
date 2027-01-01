const { randomBytes } = require('node:crypto');
const { WebSocket, WebSocketServer } = require('ws');
const tickets = new Map();

// spoken(seconds), when given, learns how long the utterance was.
exports.issue = (language, release, spoken) => {
  const id = randomBytes(32).toString('hex');
  const timeout = setTimeout(() => { tickets.delete(id); release(); }, 15000);
  tickets.set(id, {language, release, spoken, timeout});
  return id;
};

// One utterance at the transcription provider. It may be opened before the
// learner speaks: until use() it is only kept alive and carries no audio.
// connect is replaced in tests.
exports.open = (language, connect = defaultConnect) => {
  const upstream = connect(language);
  let bytes=0, closing=false, ended=false, handlers;
  const alive = setInterval(() => {
    if (upstream.readyState===WebSocket.OPEN) upstream.send('{"type":"KeepAlive"}');
  }, 4000);
  const end = ok => {
    if (ended) return;
    ended=true; clearInterval(alive);
    try { upstream.terminate(); } catch {}
    handlers?.end(ok);
  };
  upstream.on('error', () => end(false));
  upstream.on('close', code => end(closing && code===1000));
  upstream.on('open', () => handlers?.ready());
  upstream.on('message', data => {
    let event;
    try { event=JSON.parse(data); } catch { return; }
    if (event.type==='Results') handlers?.results(event);
  });
  const usable = () => !ended && !closing && upstream.readyState===WebSocket.OPEN;
  return {
    language,
    get ended() { return ended; },
    // ready() once audio may be sent, results(event) for each transcript, end(ok) exactly once.
    use(next) {
      handlers=next; clearInterval(alive);
      if (ended) next.end(false);
      else if (upstream.readyState===WebSocket.OPEN) next.ready();
    },
    audio(data) {
      if (!usable() || (bytes+=data.length)>1000000) return false;
      upstream.send(data); return true;
    },
    finish() {
      if (!usable()) return false;
      closing=true; upstream.send('{"type":"CloseStream"}'); return true;
    },
    cancel() { end(false); },
  };
};

// Another provider chosen on the server answers in the same events as Deepgram.
function defaultConnect(language) {
  const other = require('./providers/transcription').listener(language);
  if (other) return other.connect(language);
  const region = process.env.DEEPGRAM_REGION || 'eu';
  const host = region === 'global' ? 'api.deepgram.com' : 'api.eu.deepgram.com';
  const query = new URLSearchParams({model:'nova-3', language,
    interim_results:'true', punctuate:'true',endpointing:'300'});
  return new WebSocket('wss://' + host + '/v1/listen?' + query,
    {headers:{Authorization:'Token '+process.env.DEEPGRAM_API_KEY},handshakeTimeout:6000});
}

const wsServer = new WebSocketServer({noServer:true, maxPayload:65536});
// The one-ticket socket of clients without the conversation link.
exports.upgrade = (req,socket,head) => {
  const path = /^\/api\/transcription\/live\/([0-9a-f]{64})$/.exec(req.url);
  const ticket = path && tickets.get(path[1]);
  if (!ticket) return socket.destroy();
  tickets.delete(path[1]);
  clearTimeout(ticket.timeout);
  socket.once('close',ticket.release);
  wsServer.handleUpgrade(req,socket,head,client => {
    const shutdown = () => { if(client.readyState===WebSocket.OPEN)client.close(1011); };
    const timeout=setTimeout(shutdown,70000);
    const dictation=exports.open(ticket.language),clock=require('./dialogueSpeech').clock();
    dictation.use({
      ready(){if(client.readyState===WebSocket.OPEN)client.send('{"type":"ready"}');},
      results(event){clock.hear(event);if(client.readyState===WebSocket.OPEN)client.send(JSON.stringify(event));},
      end(ok){ticket.spoken?.(clock.seconds);if(client.readyState===WebSocket.OPEN)client.close(ok?1000:1011);},
    });
    client.on('error',shutdown);
    client.on('close',()=>{clearTimeout(timeout);dictation.cancel();});
    client.on('message',(data,binary)=>{
      if(binary?dictation.audio(data):data.toString()==='finish'&&dictation.finish())return;
      shutdown();
    });
  });
};
exports.busy = () => wsServer.clients.size;
exports.attach = server => server.on('upgrade', exports.upgrade);
