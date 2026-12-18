const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const script = readFileSync(join(__dirname, '../service-worker.js'), 'utf8');
const scope = 'http://localhost:8080/aerotrack/';

function worker({ offline, cached } = {}) {
  const handlers = {};
  const writes = [];
  runInNewContext(script, {
    URL, Response,
    self: {
      location: new URL(scope),
      registration: { scope },
      addEventListener: (type, listener) => { handlers[type] = listener; }
    },
    fetch: async () => {
      if (offline) throw new Error('offline');
      return new Response('online');
    },
    caches: {
      match: async () => cached,
      open: async () => ({ put: async request => { writes.push(request.url); } })
    }
  });
  return {
    writes,
    request(path, method = 'GET') {
      let response;
      handlers.fetch({
        request: { url: new URL(path, scope).href, method },
        respondWith: value => { response = value; }
      });
      return response;
    }
  };
}

test('external requests, POST, API and runtime config bypass the worker', () => {
  const sw = worker();
  assert.equal(sw.request('https://events.mapbox.com/events/v2', 'POST'), undefined);
  assert.equal(sw.request('https://api.mapbox.com/style'), undefined);
  assert.equal(sw.request('data/catalog.json', 'POST'), undefined);
  assert.equal(sw.request('api/traffic'), undefined);
  assert.equal(sw.request('config.local.js'), undefined);
  assert.deepEqual(sw.writes, []);
});

test('local GET caches a successful response', async () => {
  const sw = worker();
  assert.equal(await (await sw.request('data/catalog.json')).text(), 'online');
  assert.deepEqual(sw.writes, [scope + 'data/catalog.json']);
});

test('offline local GET returns a cache hit or a real 503 response', async () => {
  const cached = new Response('cached');
  assert.equal(await worker({ offline: true, cached }).request('app.js'), cached);
  assert.equal((await worker({ offline: true }).request('app.js')).status, 503);
  assert.equal((await worker({ offline: true }).request('data/catalog.json')).status, 503);
});
