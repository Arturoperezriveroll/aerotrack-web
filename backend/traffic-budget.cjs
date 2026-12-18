const { mkdirSync, readFileSync, renameSync, writeFileSync } = require('node:fs');
const { dirname } = require('node:path');

const WINDOW_MS = 60_000;
const MAX_CALLS = 20;

class TrafficLimitError extends Error {
  constructor(message, retryAfter) {
    super(message);
    this.retryAfter = retryAfter;
  }
}

function createFileReservation(stateFile, now) {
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
  return () => {
    const time = now();
    if (state.count >= MAX_CALLS) throw new TrafficLimitError('Traffic trial budget exhausted');
    const remaining = state.lastCallAt === null ? 0 : WINDOW_MS - (time - state.lastCallAt);
    if (remaining > 0) {
      throw new TrafficLimitError('Traffic refresh temporarily limited', Math.ceil(remaining / 1000));
    }

    // Reserve before calling upstream; failed calls also count against the budget.
    const next = { count: state.count + 1, lastCallAt: time };
    mkdirSync(dirname(stateFile), { recursive: true, mode: 0o700 });
    writeFileSync(stateFile + '.tmp', JSON.stringify(next), { mode: 0o600 });
    renameSync(stateFile + '.tmp', stateFile);
    state = next;
  };
}

function createTrafficBudget(provider, { stateFile, now = Date.now, reserve = createFileReservation(stateFile, now) }) {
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

    const refresh = Promise.resolve().then(reserve).then(() => provider(zoneLat, zoneLon))
      .then(data => {
        cache.set(zone, { data, until: now() + WINDOW_MS });
        return data;
      }).finally(() => pending.delete(zone));
    pending.set(zone, refresh);
    return refresh;
  };
}

module.exports = { createTrafficBudget, TrafficLimitError, MAX_CALLS, WINDOW_MS };
