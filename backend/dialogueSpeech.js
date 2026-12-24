// How many voice seconds a dialogue turn uses. What the learner dictated is
// measured from the transcription provider's own clock and kept here until the
// turn it belongs to is saved. Nothing but seconds is kept.
const KEEP = 60 * 60000, READ_ALOUD = 12, MOST = 900;
const spoken = new Map();

const read = text => (typeof text === 'string' ? text.trim().length / READ_ALOUD : 0);
const key = (owner, session) => owner + ':' + session;

// Dictation outside a conversation (lessons) names no session and is not kept.
exports.note = (owner, session, seconds) => {
  if (!owner || typeof session !== 'string' || !session || !(seconds > 0)) return;
  const now = Date.now();
  for (const [id, entry] of spoken) if (entry.until <= now) spoken.delete(id);
  const id = key(owner, session);
  spoken.set(id, { seconds:Math.min(MOST, (spoken.get(id)?.seconds || 0) + seconds), until:now + KEEP });
};

// The longest moment the provider reported for one utterance.
exports.clock = () => {
  let end = 0;
  return { hear(event) { const at = Number(event?.start) + Number(event?.duration); if (at > end) end = at; }, get seconds() { return end; } };
};

// The learner's part and Nora's reply, once per saved turn. Written text counts
// as long as it takes to read aloud, and so does speech measured elsewhere.
exports.settle = (owner, session, { text, source, reply }) => {
  const id = key(owner, session), entry = spoken.get(id);
  spoken.delete(id);
  const heard = entry && entry.until > Date.now() ? entry.seconds : 0;
  const learner = heard + (source === 'voice' && heard ? 0 : read(text));
  return Math.max(1, Math.min(MOST, Math.ceil(learner + read(reply))));
};
