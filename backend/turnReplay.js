const crypto = require('node:crypto');

// A signed lesson token names one exact state of the dialogue, so the same token
// with the same message can only be a repeated request: a double tap, or a retry
// after the reply was lost on the way. It gets the first answer, not a second
// evaluation and a second charge. Kept in this process only; after a restart a
// repeat is evaluated again, as before.
const createTurnReplay = ({ ttlMs = 5 * 60_000, maxEntries = 300, now = Date.now } = {}) => {
  const entries = new Map();
  return (parts, work) => {
    const key = crypto.createHash('sha256').update(JSON.stringify(parts)).digest('base64url');
    for (const [id, entry] of entries) if (entry.expires <= now()) entries.delete(id);
    const known = entries.get(key);
    if (known) return known.answer;
    while (entries.size >= maxEntries) entries.delete(entries.keys().next().value);
    const entry = { expires: now() + ttlMs, answer: Promise.resolve().then(work) };
    entries.set(key, entry);
    // A failed turn must stay repeatable.
    entry.answer.catch(() => { if (entries.get(key) === entry) entries.delete(key); });
    return entry.answer;
  };
};

module.exports = { createTurnReplay };
