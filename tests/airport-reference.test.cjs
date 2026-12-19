const assert = require('node:assert/strict');
const { test } = require('node:test');
const manager = require('../JS/mapaProject/aviation_layer_manager.js');

function airportDetails(icao) {
  return manager.buildFeatureDetails({
    layer: { id: 'aviation-aerodromes-point' },
    properties: { icao, name: 'Local airport', elev_ft: 165, data_source: 'AIP Mexico' },
    geometry: { type: 'Point', coordinates: [-92.01559025, 17.53301544] }
  });
}

function mockPopup(icao) {
  const details = airportDetails(icao);
  const initialHtml = manager.detailsHtml(details);
  const container = { innerHTML: 'Loading', isConnected: true };
  const popup = { getElement: () => ({ querySelector: () => container }) };
  return { details, initialHtml, container, popup };
}

test('airport comparison displays independent names, coordinates, meters and approximate feet; cached response is reused', async () => {
  const { details, initialHtml, container, popup } = mockPopup('MMPQ');
  let requests = 0;
  const fetchImpl = async url => {
    requests++;
    assert.equal(url, '/api/weather/airport?ids=MMPQ');
    return { ok: true, json: async () => ({ airport: { icao: 'MMPQ', name: 'PALENQUE INTERNATIONAL',
      latitude: 17.5334, longitude: -92.0162, elevation: 48, elevationUnit: 'm' } }) };
  };
  assert.match(initialHtml, /Local airport/);
  assert.match(initialHtml, /165 ft/);
  assert.match(initialHtml, /Datos de referencia · NOAA\/AWC/);
  assert.match(initialHtml, /More aerodrome information/);
  await manager.loadPopupAirportReference(details, popup, fetchImpl);
  await manager.loadPopupAirportReference(details, popup, fetchImpl);
  assert.equal(requests, 1);
  for (const text of ['PALENQUE INTERNATIONAL', '17.533400°', '-92.016200°', '48 m (≈ 157 ft)', '165 ft', 'AIP Mexico']) {
    assert.ok(container.innerHTML.includes(text), text);
  }
  assert.doesNotMatch(manager.formatAirportReference(details, { elevation: null, elevationUnit: 'm' }), /0 m \(/);
  assert.match(manager.formatAirportReference(details, { name: '<script>', elevation: 0, elevationUnit: 'm' }), /&lt;script&gt;[\s\S]*0 m \(≈ 0 ft\)/);
});

test('no data and provider failure update only the reference area', async () => {
  for (const [icao, response, expected] of [
    ['ZZZZ', { ok: true, json: async () => ({ airport: null }) }, /No NOAA\/AWC airport reference found/],
    ['XXXX', { ok: false, status: 502 }, /NOAA\/AWC airport reference unavailable/]
  ]) {
    const { details, initialHtml, container, popup } = mockPopup(icao);
    await manager.loadPopupAirportReference(details, popup, async () => response);
    assert.match(container.innerHTML, expected);
    assert.match(initialHtml, /165 ft/);
    assert.match(initialHtml, /More aerodrome information/);
    assert.match(initialHtml, /Latest METAR/);
  }
});

test('an airport response cannot overwrite a closed popup', async () => {
  const { details, container, popup } = mockPopup('MMMD');
  const pending = manager.loadPopupAirportReference(details, popup, async () => ({
    ok: true, json: async () => ({ airport: { icao: 'MMMD', name: 'MERIDA INTERNATIONAL AIRPORT' } })
  }));
  container.isConnected = false;
  await pending;
  assert.equal(container.innerHTML, 'Loading');
});
