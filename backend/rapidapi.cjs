const HOST = 'adsbexchange-com1.p.rapidapi.com';

function createRapidApiTraffic({ key, fetchImpl = fetch } = {}) {
  if (typeof key !== 'string' || !key.trim()) {
    throw new Error('RapidAPI mode requires a server-side ADSB_RAPIDAPI_KEY');
  }
  return async (lat, lon) => {
    const url = `https://${HOST}/v2/lat/${lat}/lon/${lon}/dist/250/`;
    const response = await fetchImpl(url, {
      headers: { 'x-rapidapi-host': HOST, 'x-rapidapi-key': key.trim(), accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(7000)
    });
    if (!response.ok) throw new Error('Traffic provider rejected the request');
    const data = await response.json();
    if (!Array.isArray(data?.ac)) throw new Error('Unexpected traffic response');
    return { simulated: false, ac: data.ac };
  };
}

module.exports = { createRapidApiTraffic };
