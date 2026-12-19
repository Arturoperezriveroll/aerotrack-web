const AIRPORT_API = 'https://aviationweather.gov/api/data/airport';
const CACHE_TTL = 24 * 60 * 60 * 1000;
const EMPTY_TTL = 10 * 60 * 1000;

function numeric(value, min = -Infinity, max = Infinity) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max ? number : null;
}

async function fetchAirportRecords(icao, fetchImpl = fetch) {
  const url = new URL(AIRPORT_API);
  url.search = new URLSearchParams({ ids: icao, format: 'json' });
  const response = await fetchImpl(url, {
    headers: { accept: 'application/json', 'user-agent': 'AeroTrack/1.0 (educational project)' },
    signal: AbortSignal.timeout(7000),
    redirect: 'error'
  });
  if (response.status === 204) return [];
  if (!response.ok) throw new Error('Airport provider rejected the request');
  return response.json();
}

function createAirportLookup(getRecords = fetchAirportRecords, { now = Date.now, maxEntries = 256 } = {}) {
  const cache = new Map();
  const pending = new Map();

  return async function lookup(icao) {
    const cached = cache.get(icao);
    if (cached && cached.expiresAt > now()) return cached.airport;
    if (pending.has(icao)) return pending.get(icao);
    const request = Promise.resolve().then(() => getRecords(icao)).then(records => {
      if (!Array.isArray(records)) throw new Error('Unexpected Airport Info response');
      const record = records.find(item => String(item?.icaoId || '').toUpperCase() === icao);
      // Airport Info's schema example KMCI elev=313 corresponds to FAA AIP 1026.9 ft.
      // Keep raw meters; never replace the local catalog or infer feet from magnitude.
      const airport = record ? {
        icao,
        name: typeof record.name === 'string' ? record.name.trim() || null : null,
        latitude: numeric(record.lat, -90, 90),
        longitude: numeric(record.lon, -180, 180),
        elevation: numeric(record.elev),
        elevationUnit: 'm',
        source: 'NOAA/AWC Airport Info'
      } : null;
      cache.delete(icao);
      if (cache.size >= maxEntries) cache.delete(cache.keys().next().value);
      cache.set(icao, { airport, expiresAt: now() + (airport ? CACHE_TTL : EMPTY_TTL) });
      return airport;
    }).finally(() => pending.delete(icao));
    pending.set(icao, request);
    return request;
  };
}

module.exports = { createAirportLookup, fetchAirportRecords };
