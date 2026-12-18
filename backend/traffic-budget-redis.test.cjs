const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTrafficBudget } = require('./traffic-budget.cjs');
const { createRedisReservation } = require('./traffic-budget-redis.cjs');

const reply = result => new Response(JSON.stringify({ result }), { status: 200 });
const setup = fetchImpl => createRedisReservation({ url: 'https://redis.example.test', token: 'test', fetchImpl });

test('a reservation is shared across backend instances and respects stored limits', async () => {
  const replies = [['reserved', 0], ['limited', 59], ['exhausted', 0]];
  let reservations = 0;
  let upstreamCalls = 0;
  const fetchImpl = async (url, options) => {
    assert.equal(url.origin, 'https://redis.example.test');
    assert.equal(options.headers.Authorization, 'Bearer test');
    assert.equal(options.redirect, 'error');
    const [command, , keys, key, max, window] = JSON.parse(options.body);
    assert.deepEqual([command, keys, key, max, window], ['EVAL', '1', 'aerotrack:traffic-budget:public:v1', '20', '60000']);
    reservations++;
    return reply(replies.shift());
  };
  const provider = async () => ({ serial: ++upstreamCalls });
  const first = createTrafficBudget(provider, { reserve: setup(fetchImpl) });
  assert.deepEqual(await Promise.all([first(20, -89), first(20.01, -89)]), [{ serial: 1 }, { serial: 1 }]);
  assert.equal(reservations, 1);
  const afterRestart = createTrafficBudget(provider, { reserve: setup(fetchImpl) });
  await assert.rejects(afterRestart(21, -89), { name: 'Error', message: 'Traffic refresh temporarily limited', retryAfter: 59 });
  await assert.rejects(afterRestart(21, -89), /budget exhausted/);
  assert.equal(upstreamCalls, 1);
});

test('a missing, invalid, or unavailable durable budget makes no upstream request', async () => {
  const responses = [() => reply(['invalid', 0]), () => reply(null), () => new Response('', { status: 503 }), () => { throw new Error('private detail'); }];
  let calls = 0;
  const query = createTrafficBudget(async () => { calls++; }, { reserve: setup(() => responses.shift()()) });
  for (let i = 0; i < 4; i++) await assert.rejects(query(20, -89), /budget (state unavailable|storage unavailable)/);
  assert.equal(calls, 0);
});
