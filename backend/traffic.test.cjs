const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { createTrafficServer, simulateTraffic } = require('./traffic.cjs');
const { createRapidApiTraffic } = require('./rapidapi.cjs');

test('RapidAPI adapter uses a fixed destination and keeps credentials out of the result', async () => {
  const ac = [{ hex: 'abc123', t: 'A320', category: 'A2' }];
  const query = createRapidApiTraffic({ key: 'fake-test-key', fetchImpl: async (url, options) => {
    assert.equal(url, 'https://adsbexchange-com1.p.rapidapi.com/v2/lat/20/lon/-89/dist/250/');
    assert.equal(options.headers['x-rapidapi-key'], 'fake-test-key');
    assert.equal(options.redirect, 'error');
    return { ok: true, json: async () => ({ ac, metadata: 'not forwarded' }) };
  } });
  assert.deepEqual(await query(20, -89), { simulated: false, ac });
});

test('RapidAPI mode rejects missing credentials and does not fabricate traffic on errors', async () => {
  assert.throws(() => createRapidApiTraffic(), /requires a server-side/);
  const query = createRapidApiTraffic({ key: 'fake-test-key', fetchImpl: async () => ({ ok: false, status: 429 }) });
  await assert.rejects(query(20, -89), /provider rejected/);
});

test('localhost traffic endpoint validates before calling its data source', async t => {
  const calls = [];
  const server = createTrafficServer((lat, lon) => {
    calls.push([lat, lon]);
    if (lat === 0) throw new Error('private provider error');
    return simulateTraffic(lat, lon);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const query of ['lat=91&lon=0', 'lat=0&lon=-181', 'lat=&lon=0',
    'lat=1&lat=2&lon=0', 'lat=1e2&lon=0', 'lat=1', 'lat=NaN&lon=0']) {
    const response = await fetch(`${base}/api/traffic?${query}`);
    assert.equal(response.status, 400, query);
    await response.json();
  }
  const post = await fetch(`${base}/api/traffic`, { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET');
  assert.deepEqual(calls, []);
  const valid = await fetch(`${base}/api/traffic?lat=20.936&lon=-89.659`);
  assert.equal(valid.status, 200);
  assert.equal(valid.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await valid.json(), simulateTraffic(20.936, -89.659));
  assert.deepEqual(calls, [[20.936, -89.659]]);
  const unavailable = await fetch(`${base}/api/traffic?lat=0&lon=0`);
  assert.equal(unavailable.status, 502);
  assert.deepEqual(await unavailable.json(), { error: 'Traffic service unavailable' });
});
