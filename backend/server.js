const app = require('./app');
const PORT = process.env.PORT || 5000;
const server = require('node:http').createServer(app);

// The providers chosen on the server are tried before the first learner arrives.
require('./providers/check').checkProviders().catch(error => console.error('providers-check-failed', error.name)).then(() => server.listen(PORT, () => {
  console.log('Server ruleaza pe http://localhost:' + PORT);
  const {textModelSettings} = require('./textModel');
  console.log('tutor-models', {chat:textModelSettings('chat').model, feedback:textModelSettings('feedback').model});
}));

// Sockets: the conversation link, else the one-ticket dictation of older clients.
const dictation = require('./liveDictation');
const link = require('./conversationLink').create({port:PORT,
  authenticate:require('./middleware/authSupabaseUser').requireAuth,
  reserve:require('./routes/transcription').reserve,
  unlimited:require('./androidTestAccess').isAndroidTestUser});
server.on('upgrade', (req,socket,head) => { if (!link(req,socket,head)) dictation.upgrade(req,socket,head); });

// A new version has taken over (Railway sends SIGTERM to the old one). Open conversations
// move to it as soon as they are quiet, and what is being said or written is finished here.
let working = 0;
server.on('request', (req,res) => { working++; res.once('close', () => { working--; }); });
process.once('SIGTERM', () => {
  const until = Date.now() + 25000;
  setInterval(() => { if ((link.leave() + dictation.busy() + working) === 0 || Date.now() > until) process.exit(0); }, 250);
});
