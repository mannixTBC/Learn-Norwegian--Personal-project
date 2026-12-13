const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Per-user limit for pronunciation calls, which spend the Azure Speech quota.
// In-memory and per instance: it resets when the service restarts.
function createPronunciationLimit({ perMinute = 12, perDay = 300, now = Date.now } = {}) {
  const calls = new Map();
  return (userId, unlimited = false) => {
    if (unlimited) return true;
    const time = now();
    for (const [id, stamps] of calls) {
      if (!stamps.length || time - stamps[stamps.length - 1] >= DAY_MS) calls.delete(id);
    }
    const recent = (calls.get(userId) || []).filter((stamp) => time - stamp < DAY_MS);
    const lastMinute = recent.filter((stamp) => time - stamp < MINUTE_MS).length;
    if (recent.length >= perDay || lastMinute >= perMinute) {
      calls.set(userId, recent);
      return false;
    }
    recent.push(time);
    calls.set(userId, recent);
    return true;
  };
}

module.exports = { createPronunciationLimit };
