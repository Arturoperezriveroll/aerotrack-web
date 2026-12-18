const { MAX_CALLS, WINDOW_MS, TrafficLimitError } = require('./traffic-budget.cjs');

// Read, check and reserve in one Redis operation. A missing budget never starts a new trial.
const RESERVE = `
  local fields = redis.call('HMGET', KEYS[1], 'count', 'lastCallAt')
  local count = tonumber(fields[1])
  local last = tonumber(fields[2])
  local max = tonumber(ARGV[1])
  local window = tonumber(ARGV[2])
  if not count or count < 0 or count > max or count % 1 ~= 0 or
     not last or last < 0 or last % 1 ~= 0 or ((count == 0) ~= (last == 0)) then
    return {'invalid', 0}
  end
  if count >= max then return {'exhausted', 0} end
  local clock = redis.call('TIME')
  local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
  local remaining = window - (now - last)
  if last > 0 and remaining > 0 then return {'limited', math.ceil(remaining / 1000)} end
  redis.call('HSET', KEYS[1], 'count', count + 1, 'lastCallAt', now)
  return {'reserved', 0}
`;

function createRedisReservation({ url, token, fetchImpl = fetch }) {
  if (!url || !token?.trim()) throw new Error('Both Upstash Redis settings are required');
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password ||
      endpoint.pathname !== '/' || endpoint.search || endpoint.hash) {
    throw new Error('UPSTASH_REDIS_REST_URL must be an HTTPS origin');
  }
  return async () => {
    let result;
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token.trim()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(['EVAL', RESERVE, '1', 'aerotrack:traffic-budget:public:v1', String(MAX_CALLS), String(WINDOW_MS)]),
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) throw new Error();
      ({ result } = await response.json());
    } catch {
      throw new Error('Traffic budget storage unavailable');
    }
    if (Array.isArray(result)) {
      const [status, retryAfter] = result;
      if (status === 'reserved') return;
      if (status === 'exhausted') throw new TrafficLimitError('Traffic trial budget exhausted');
      if (status === 'limited' && Number.isSafeInteger(retryAfter) && retryAfter > 0) {
        throw new TrafficLimitError('Traffic refresh temporarily limited', retryAfter);
      }
    }
    throw new Error('Traffic budget state unavailable or invalid');
  };
}

module.exports = { createRedisReservation };
