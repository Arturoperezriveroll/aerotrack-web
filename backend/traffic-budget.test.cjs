const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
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

test('localhost: share same-zone data and limit other zones until the minute expires', async t => {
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
  advance(59_000);
  const limited = await query(22);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '1');
  assert.equal(calls.length, 1);
  advance(1_000);
  assert.equal((await query(20.92)).status, 200);
  assert.equal(calls.length, 2);
});

test('failed attempts count and the 20-call ceiling survives restart', async t => {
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
  for (let i = 1; i < 20; i++) {
    advance(60_000);
    await query(20, -89);
  }
  assert.deepEqual(await query(20, -89), { ac: [] });
  advance(60_000);
  query = createTrafficBudget(provider, options);
  await assert.rejects(query(20, -89), /budget exhausted/);
  assert.equal(calls, 20);
});
