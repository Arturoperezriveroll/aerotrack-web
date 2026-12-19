const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, readFileSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { once } = require('node:events');
const { createTrafficBudget } = require('./traffic-budget.cjs');
const { createTrafficServer } = require('./traffic.cjs');

function trial(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aerotrack-budget-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let time = 0;
  return { options: { stateFile: join(dir, 'budget.json'), now: () => time },
    advance: ms => { time += ms; } };
}

test('localhost: share same-zone data and limit other zones for 15 seconds', async t => {
  const { options, advance } = trial(t);
  const calls = [];
  const budget = createTrafficBudget(async (...point) => {
    calls.push(point);
    return { simulated: false, ac: [] };
  }, options);
  const server = createTrafficServer(budget);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const query = lat => fetch(`http://127.0.0.1:${server.address().port}/api/traffic?lat=${lat}&lon=-89.64`);
  for (const response of await Promise.all([query(20.92), query(20.94)])) {
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { simulated: false, ac: [] });
  }
  assert.deepEqual(calls, [[20.9, -89.6]]);
  advance(14_000);
  const limited = await query(22);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '1');
  assert.equal(calls.length, 1);
  advance(1_000);
  assert.equal((await query(20.92)).status, 200);
  assert.equal(calls.length, 2);
});

test('failed attempts count; the 250-call daily ceiling survives restart and resets at UTC midnight', async t => {
  const { options, advance } = trial(t);
  let calls = 0;
  const provider = async () => {
    if (++calls === 1) throw new Error('provider unavailable');
    return { ac: [] };
  };
  let query = createTrafficBudget(provider, options);
  await assert.rejects(query(20, -89), /provider unavailable/);
  query = createTrafficBudget(provider, options);
  await assert.rejects(query(21, -89), /temporarily limited/);
  for (let i = 1; i < 250; i++) {
    advance(15_000);
    await query(20, -89);
  }
  assert.deepEqual(await query(20, -89), { ac: [] });
  advance(15_000);
  query = createTrafficBudget(provider, options);
  await assert.rejects(query(20, -89), error => {
    assert.equal(error.message, 'Traffic daily budget exhausted');
    assert.equal(error.retryAfter, 86_400 - 250 * 15);
    return true;
  });
  assert.equal(calls, 250);
  advance(86_400_000 - 250 * 15_000);
  await query(20, -89);
  assert.equal(calls, 251);
  assert.equal(JSON.parse(readFileSync(options.stateFile)).count, 1);
});

test('legacy counter is preserved on its UTC day and the global interval survives midnight', async t => {
  const { options, advance } = trial(t);
  advance(86_400_000 - 5_000);
  writeFileSync(options.stateFile, JSON.stringify({ count: 20, lastCallAt: options.now() - 15_000 }));
  let calls = 0;
  const provider = async () => { calls++; return { ac: [] }; };
  await createTrafficBudget(provider, options)(20, -89);
  assert.equal(JSON.parse(readFileSync(options.stateFile)).count, 21);
  advance(5_000);
  const query = createTrafficBudget(provider, options);
  await assert.rejects(query(21, -89), error => error.retryAfter === 10);
  advance(10_000);
  await query(21, -89);
  assert.equal(calls, 2);
  assert.equal(JSON.parse(readFileSync(options.stateFile)).count, 1);
});

test('localhost: daily exhaustion returns 429 with automatic retry time', async t => {
  const { options, advance } = trial(t);
  advance(86_400_000 - 30_000);
  writeFileSync(options.stateFile, JSON.stringify({ count: 250, lastCallAt: options.now() - 15_000 }));
  let calls = 0;
  const server = createTrafficServer(createTrafficBudget(async () => ({ ac: [], calls: ++calls }), options));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const query = () => fetch(`http://127.0.0.1:${server.address().port}/api/traffic?lat=20&lon=-89`);
  const limited = await query();
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '30');
  assert.deepEqual(await limited.json(), { error: 'Traffic daily budget exhausted' });
  assert.equal(calls, 0);
  advance(30_000);
  const resumed = await query();
  assert.equal(resumed.status, 200);
  assert.equal(calls, 1);
});
