const app = require('./app');
const PORT = process.env.PORT || 5000;

const server = app.listen(PORT, () => {
  console.log('Server ruleaza pe http://localhost:' + PORT);
  const {textModelSettings} = require('./textModel');
  console.log('tutor-models', {chat:textModelSettings('chat').model, feedback:textModelSettings('feedback').model});
});

// Sockets: the conversation link, else the one-ticket dictation of older clients.
const dictation = require('./liveDictation');
const link = require('./conversationLink').create({port:PORT,
  authenticate:require('./middleware/authSupabaseUser').requireAuth,
  reserve:require('./routes/transcription').reserve,
  unlimited:require('./androidTestAccess').isAndroidTestUser});
server.on('upgrade', (req,socket,head) => { if (!link(req,socket,head)) dictation.upgrade(req,socket,head); });
