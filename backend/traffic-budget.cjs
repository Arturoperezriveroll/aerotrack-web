const { mkdirSync, readFileSync, renameSync, writeFileSync } = require('node:fs');
const { dirname } = require('node:path');

const WINDOW_MS = 15_000;
const DAY_MS = 86_400_000;
const MAX_CALLS = 250;

class TrafficLimitError extends Error {
  constructor(message, retryAfter) {
    super(message);
    this.retryAfter = retryAfter;
  }
}

function createTrafficBudget(provider, { stateFile, now = Date.now }) {
  let state = { count: 0, lastCallAt: null };
  try {
    state = JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (!Number.isInteger(state?.count) || state.count < 0 || state.count > MAX_CALLS ||
      (state.count === 0 ? state.lastCallAt !== null :
        !Number.isSafeInteger(state.lastCallAt) || state.lastCallAt < 0)) {
    throw new Error('Invalid traffic budget state');
  }
  const cache = new Map();
  const pending = new Map();

  return async (lat, lon) => {
    const time = now();
    const zoneLat = Math.round(lat * 10) / 10;
    const zoneLon = Math.round(lon * 10) / 10;
    const zone = `${zoneLat},${zoneLon}`;
    for (const [key, entry] of cache) if (entry.until <= time) cache.delete(key);
    if (cache.has(zone)) return cache.get(zone).data;
    if (pending.has(zone)) return pending.get(zone);

    // Derive the UTC day from the persisted timestamp, including legacy trial state.
    // Keep the last call timestamp across midnight to enforce the global interval.
    const day = Math.floor(time / DAY_MS);
    const lastDay = state.lastCallAt === null ? null : Math.floor(state.lastCallAt / DAY_MS);
    const count = lastDay === null || day > lastDay ? 0 : state.count;
    const remaining = state.lastCallAt === null ? 0 : WINDOW_MS - (time - state.lastCallAt);
    if (count >= MAX_CALLS) {
      const untilNextDay = (lastDay + 1) * DAY_MS - time;
      throw new TrafficLimitError('Traffic daily budget exhausted', Math.ceil(Math.max(untilNextDay, remaining) / 1000));
    }
    if (remaining > 0) {
      throw new TrafficLimitError('Traffic refresh temporarily limited', Math.ceil(remaining / 1000));
    }

    // Reserve before calling upstream; failed calls also count against the budget.
    const next = { count: count + 1, lastCallAt: time };
    mkdirSync(dirname(stateFile), { recursive: true, mode: 0o700 });
    writeFileSync(stateFile + '.tmp', JSON.stringify(next), { mode: 0o600 });
    renameSync(stateFile + '.tmp', stateFile);
    state = next;
    const refresh = Promise.resolve().then(() => provider(zoneLat, zoneLon))
      .then(data => {
        cache.set(zone, { data, until: time + WINDOW_MS });
        return data;
      }).finally(() => pending.delete(zone));
    pending.set(zone, refresh);
    return refresh;
  };
}

module.exports = { createTrafficBudget, TrafficLimitError };
