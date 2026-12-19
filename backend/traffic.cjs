const { createServer } = require('node:http');
const { readFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { createTrafficBudget, TrafficLimitError } = require('./traffic-budget.cjs');
const { createAirportLookup, fetchAirportRecords } = require('./airport-info.cjs');

function coordinate(params, name, limit) {
  const values = params.getAll(name);
  if (values.length !== 1 || !/^-?\d+(?:\.\d+)?$/.test(values[0])) return null;
  const number = Number(values[0]);
  return Number.isFinite(number) && Math.abs(number) <= limit ? number : null;
}

function simulateTraffic(lat, lon) {
  return { simulated: true, ac: [{
    hex: 'sim001', flight: 'SIM001', t: 'A320', lat, lon,
    alt_baro: 12000, gs: 245, track: 75, category: 'A2', type: 'simulation'
  }] };
}

async function fetchMetar(station) {
  const url = new URL('https://aviationweather.gov/api/data/metar');
  url.search = new URLSearchParams({ ids: station, format: 'json' });
  const response = await fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'AeroTrack/1.0 (educational project)' },
    signal: AbortSignal.timeout(7000)
  });
  if (response.status === 204) return [];
  if (!response.ok) throw new Error('Weather provider rejected the request');
  const reports = await response.json();
  if (!Array.isArray(reports)) throw new Error('Unexpected weather response');
  return reports;
}

function createTrafficServer(getTraffic = simulateTraffic, { webOrigin, getMetar = fetchMetar, getAirport = fetchAirportRecords } = {}) {
  const lookupAirport = createAirportLookup(getAirport);
  return createServer(async (req, res) => {
    if (webOrigin) {
      res.setHeader('Vary', 'Origin');
      if (req.headers.origin === webOrigin) {
        res.setHeader('Access-Control-Allow-Origin', webOrigin);
        res.setHeader('Access-Control-Expose-Headers', 'Retry-After');
      }
    }
    function send(status, data) {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      res.end(JSON.stringify(data));
    }

    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return send(400, { error: 'Invalid request URL' });
    }
    const weatherRequest = webOrigin && url.pathname === '/api/weather/metar';
    const airportRequest = url.pathname === '/api/weather/airport';
    if (!weatherRequest && !airportRequest && url.pathname !== '/api/traffic') return send(404, { error: 'Not found' });
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(405, { error: 'GET required' });
    }
    if (airportRequest) {
      const ids = url.searchParams.getAll('ids');
      if (ids.length !== 1 || !/^[A-Za-z]{4}$/.test(ids[0])) {
        return send(400, { error: 'Invalid ICAO airport' });
      }
      try {
        const airport = await lookupAirport(ids[0].toUpperCase());
        return send(200, { airport });
      } catch {
        return send(502, { error: 'Airport reference unavailable' });
      }
    }
    if (weatherRequest) {
      const stations = url.searchParams.getAll('ids');
      if (stations.length !== 1 || !/^[A-Z0-9]{4}$/.test(stations[0])) {
        return send(400, { error: 'Invalid ICAO station' });
      }
      try {
        return send(200, await getMetar(stations[0]));
      } catch {
        return send(502, { error: 'Weather service unavailable' });
      }
    }
    const lat = coordinate(url.searchParams, 'lat', 90);
    const lon = coordinate(url.searchParams, 'lon', 180);
    if (lat === null || lon === null) return send(400, { error: 'Invalid coordinates' });
    try {
      send(200, await getTraffic(lat, lon));
    } catch (error) {
      if (error instanceof TrafficLimitError) {
        if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
        return send(429, { error: error.message });
      }
      send(502, { error: 'Traffic service unavailable' });
    }
  });
}

if (require.main === module) {
  const host = process.env.TRAFFIC_HOST || '127.0.0.1';
  const port = Number(process.env.TRAFFIC_PORT || process.env.PORT || 8090);
  const mode = process.env.TRAFFIC_MODE || 'simulated';
  const webOrigin = process.env.AEROTRACK_WEB_ORIGIN;
  if (webOrigin) {
    const origin = new URL(webOrigin);
    if (origin.protocol !== 'https:' || origin.origin !== webOrigin) {
      throw new Error('AEROTRACK_WEB_ORIGIN must be an HTTPS origin without a path');
    }
  }
  if (!['simulated', 'rapidapi'].includes(mode)) throw new Error('Invalid TRAFFIC_MODE');
  const keyFile = process.env.ADSB_RAPIDAPI_KEY_FILE;
  const getTraffic = mode === 'rapidapi'
    ? createTrafficBudget(require('./rapidapi.cjs').createRapidApiTraffic({
      key: keyFile ? readFileSync(keyFile, 'utf8') : process.env.ADSB_RAPIDAPI_KEY
    }), {
      stateFile: process.env.TRAFFIC_BUDGET_FILE || join(homedir(), '.aerotrack', 'traffic-budget.json')
    })
    : simulateTraffic;
  createTrafficServer(getTraffic, { webOrigin })
    .listen(port, host, () => console.log(`Traffic (${mode}) listening on ${host}:${port}`));
}

module.exports = { createTrafficServer, simulateTraffic };
