const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { createTrafficServer, simulateTraffic } = require('./traffic.cjs');
const { createAirportLookup, fetchAirportRecords } = require('./airport-info.cjs');

const mmpq = { icaoId: 'MMPQ', name: 'PALENQUE INTERNATIONAL', lat: 17.5334,
  lon: -92.0162, elev: 48, runways: [{ id: '10/28' }], freqs: 'unused' };
const mmmd = { icaoId: 'MMMD', name: 'MERIDA INTERNATIONAL AIRPORT', lat: '20.9317',
  lon: '-89.6575', elev: '10' };

test('AWC adapter uses the exact airport endpoint and handles 204 and failures', async () => {
  const args = [];
  const records = await fetchAirportRecords('MMPQ', async (url, options) => {
    args.push(url.href);
    assert.ok(options.signal);
    assert.equal(options.redirect, 'error');
    return { ok: true, status: 200, json: async () => [mmpq] };
  });
  assert.deepEqual(records, [mmpq]);
  assert.deepEqual(args, ['https://aviationweather.gov/api/data/airport?ids=MMPQ&format=json']);
  assert.deepEqual(await fetchAirportRecords('MMPQ', async () => ({ status: 204 })), []);
  await assert.rejects(fetchAirportRecords('MMPQ', async () => ({ status: 503, ok: false })));
});

test('localhost endpoint: found, no data and upstream error, with cache and ICAO validation', async t => {
  const calls = [];
  const server = createTrafficServer(simulateTraffic, { getAirport: async icao => {
    calls.push(icao);
    if (icao === 'MMPQ') return [mmmd, mmpq];
    if (icao === 'MMMD') return [mmmd];
    if (icao === 'ZZZZ') return [];
    throw new Error('NOAA failed');
  } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/weather/airport`;
  for (const query of ['', '?ids=MM', '?ids=M1PQ', '?ids=MMPQ&ids=MMMD', '?ids=MMPQ,MMMD']) {
    assert.equal((await fetch(base + query)).status, 400);
  }
  assert.equal((await fetch(base, { method: 'POST' })).status, 405);
  assert.deepEqual(calls, []);
  const responses = await Promise.all([fetch(base + '?ids=mmpq'), fetch(base + '?ids=MMPQ')]);
  for (const res of responses) {
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { airport: { icao: 'MMPQ', name: mmpq.name,
      latitude: 17.5334, longitude: -92.0162, elevation: 48, elevationUnit: 'm', source: 'NOAA/AWC Airport Info' } });
  }
  assert.equal((await (await fetch(base + '?ids=MMMD')).json()).airport.elevation, 10);
  for (let i = 0; i < 2; i++) assert.deepEqual(await (await fetch(base + '?ids=ZZZZ')).json(), { airport: null });
  const failure = await fetch(base + '?ids=XXXX');
  assert.equal(failure.status, 502);
  assert.deepEqual(await failure.json(), { error: 'Airport reference unavailable' });
  assert.deepEqual(calls, ['MMPQ', 'MMMD', 'ZZZZ', 'XXXX']);
  assert.equal((await fetch(base + '?ids=XXXX')).status, 502);
  assert.equal(calls.filter(icao => icao === 'XXXX').length, 2);
});

test('positive and empty cache expire; unknown values are not converted into zero', async () => {
  let time = 0;
  let calls = 0;
  const lookup = createAirportLookup(async icao => {
    calls++;
    return icao === 'MMPQ' ? [{ icaoId: icao, lat: null, lon: '', elev: null }] : [];
  }, { now: () => time });
  const found = await lookup('MMPQ');
  assert.equal(found.latitude, null);
  assert.equal(found.longitude, null);
  assert.equal(found.elevation, null);
  await lookup('ZZZZ');
  time += 10 * 60 * 1000;
  await lookup('MMPQ');
  await lookup('ZZZZ');
  assert.equal(calls, 3);
  time += 24 * 60 * 60 * 1000;
  await lookup('MMPQ');
  assert.equal(calls, 4);
});
