const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const source = readFileSync(join(__dirname, '../JS/mapaProject/traffic_info.js'), 'utf8');
const catalog = require('../data/aircraft-types.json');

test('compact header, distinct fields and persistent expanded sections', async () => {
  let sections = [];
  const details = { querySelectorAll: () => sections };
  const context = {
    URL, document: { baseURI: 'http://localhost/', getElementById: id => id === 'aircraftDetails' ? details : null },
    fetch: async () => ({ok:true, json: async () => catalog})
  };
  const run = code => runInNewContext(code, context);
  await run(source.slice(0, source.indexOf('void loadAircraftTypeCatalog();')) + `
    loadAircraftTypeCatalog().then(() => updateAircraftDetails({
      flight:'UAL1172', hex:'abc123', t:'B738', category:'A3', alt_baro:36000,
      alt_geom:38250, gs:452, track:75, true_heading:76, seen_pos:0.6, seen:0.2,
      nav_altitude_mcp:36000, nic:8
    }));
  `);
  assert.match(details.innerHTML, /UAL1172<\/span><\/h3>\s*<p>Boeing 737-800 \(B738\)/);
  assert.match(details.innerHTML, /data-section="Identification" open/);
  assert.match(details.innerHTML, /data-section="Aircraft profile" open/);
  assert.match(details.innerHTML, /data-section="Position and movement" open/);
  for (const [field, value] of [['BARO ALT','36,000 ft'], ['GEOMETRIC ALT','38,250 ft'],
    ['TRACK','075°'], ['TRUE HEADING','076°'], ['POSITION AGE','0.6 s ago'],
    ['ADS-B CATEGORY','A3'], ['WTC','UNK']]) {
    assert.ok(details.innerHTML.includes(`<span>${field}</span><strong>${value}</strong>`), field);
  }
  for (const title of ['Identification','Aircraft profile','Position and movement','Selected navigation','Status and atmosphere','Data quality']) {
    assert.ok(details.innerHTML.includes(`data-section="${title}" open`));
  }
  sections = [
    {dataset: {section: 'Identification'}, open: false},
    {dataset: {section: 'Aircraft profile'}, open: false},
    {dataset: {section: 'Position and movement'}, open: true},
    {dataset: {section: 'Selected navigation'}, open: false}
  ];
  run('updateAircraftDetails({...selectedAircraft, seen_pos: undefined})');
  assert.doesNotMatch(details.innerHTML, /data-section="Identification" open/);
  assert.doesNotMatch(details.innerHTML, /data-section="Aircraft profile" open/);
  assert.match(details.innerHTML, /data-section="Position and movement" open/);
  assert.doesNotMatch(details.innerHTML, /data-section="Selected navigation" open/);
  assert.match(details.innerHTML, /data-section="Data quality" open/);
  assert.match(details.innerHTML, /POSITION AGE<\/span><strong>—/);
  assert.match(details.innerHTML, /MESSAGE AGE<\/span><strong>0.2 s ago/);
  run("updateAircraftDetails({hex:'def456', flight:'UNKNOWN', t:'ZZZZ', gs:null, track:null, lat:20, nav_altitude_mcp:10000})");
  assert.match(details.innerHTML, /<p>ZZZZ<\/p>/);
  assert.match(details.innerHTML, /data-section="Identification" open/);
  assert.match(details.innerHTML, /data-section="Position and movement" open/);
  assert.match(details.innerHTML, /data-section="Selected navigation" open/);
  assert.doesNotMatch(details.innerHTML, /data-section="Aircraft profile"/);
  assert.match(details.innerHTML, /GROUND SPEED<\/span><strong>—/);
  assert.match(details.innerHTML, /TRACK<\/span><strong>—/);
});
