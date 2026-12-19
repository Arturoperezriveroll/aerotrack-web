const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));
const collection = read('JS/geojson/mexico_aerodromes.geojson');
const reference = read('reference/mexico-international-airports.json');
const airports = new Map(collection.features.map(feature => [feature.properties.icao, feature]));

test('Mexican catalog covers the reference inventory without duplicate ICAO codes', () => {
  const codes = reference.codes.split(' ');
  assert.equal(new Set(codes).size, 67);
  assert.equal(airports.size, collection.features.length);
  assert.equal(collection.metadata.record_count, collection.features.length);
  assert.deepEqual(codes.filter(code => !airports.has(code)), []);
});

test('supplement matches the exported catalog and records source and elevation units', () => {
  for (const candidate of reference.additions) {
    const p = candidate.properties;
    assert.deepEqual(airports.get(p.icao), candidate);
    const [lon, lat] = candidate.geometry.coordinates;
    assert.ok(lon >= -119 && lon <= -86 && lat >= 14 && lat <= 33);
    assert.equal(p.elev_ft, Math.round(p.elev_m / 0.3048));
    assert.match(p.source_url, /^https:\/\//);
    assert.ok(p.reference_note);
    assert.equal(p.rwy_primary, undefined);
    assert.equal(p.tower_frequency, undefined);
  }
  assert.ok(collection.metadata.recovered_records.some(record => record.icao === 'MMZH'));
  assert.ok(!collection.metadata.excluded_records.some(record => record.icao === 'MMZH'));
});
