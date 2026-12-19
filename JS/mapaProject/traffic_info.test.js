const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'traffic_info.js'), 'utf8');
const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, '../../data/aircraft-types.json'), 'utf8'));

test('localhost uses the same-origin simulated API when no hosted origin is configured', async () => {
  const requests = [];
  const context = vm.createContext({
    window: {},
    URLSearchParams,
    fetch: async (url) => {
      requests.push(url);
      return new Response(JSON.stringify({ simulated: true, ac: [{ flight: 'SIM001', t: 'A320' }] }));
    }
  });
  const result = await vm.runInContext(
    source.slice(0, source.indexOf('void loadAircraftTypeCatalog();')) +
    '\nfetchTrafficData(20.936, -89.659);', context
  );
  assert.deepEqual(requests, ['/api/traffic?lat=20.936&lon=-89.659']);
  assert.equal(result.simulated, true);
  assert.equal(result.ac[0].flight, 'SIM001');
});

test('B772 shows sourced type WTC without changing reported WTC or marker size', async () => {
  const details = { querySelectorAll: () => [] };
  const context = vm.createContext({
    URL,
    document: {
      baseURI: 'http://localhost:8080/',
      getElementById: id => id === 'aircraftDetails' ? details : null,
    },
    fetch: async () => ({ ok: true, json: async () => catalog }),
  });
  const size = await vm.runInContext(source.slice(0, source.indexOf('void loadAircraftTypeCatalog();')) + `
    (async () => {
      await loadAircraftTypeCatalog();
      const aircraft = { hex: 'abc123', t: 'B772', category: 'A5', type: 'adsb_icao' };
      updateAircraftDetails(aircraft);
      return getAircraftWakeSize(aircraft);
    })();
  `, context);
  assert.equal(size, null);
  assert.match(details.innerHTML, /ADS-B CATEGORY<\/span><strong>A5<\/strong>/);
  assert.match(details.innerHTML, /WTC<\/span><strong>UNK<\/strong>/);
  assert.match(details.innerHTML, /Aircraft profile/);
  assert.match(details.innerHTML, /MANUFACTURER<\/span><strong>Boeing<\/strong>/);
  assert.match(details.innerHTML, /MODEL<\/span><strong>777-200<\/strong>/);
  assert.match(details.innerHTML, /WTC BY TYPE<\/span><strong>H \(Heavy\)<\/strong>/);
  assert.match(details.innerHTML, /href="https:\/\/www\.faa\.gov\/[^"]+"[^>]*>FAA JO 7360\.1K<\/a>/);
});

test('429 preserves aircraft and their details, waits for Retry-After and resumes', async () => {
  let now = 1000;
  let calls = 0;
  let clears = 0;
  const renders = [];
  const notice = { hidden: true };
  const details = { innerHTML: 'selected aircraft details' };
  const replies = [
    new Response(JSON.stringify({ ac: [{ hex: 'first' }] })),
    new Response('{}', { status: 429, headers: { 'Retry-After': '45' } }),
    new Response(JSON.stringify({ ac: [{ hex: 'second' }] })),
    new Response(JSON.stringify({ error: 'Traffic daily budget exhausted' }), { status: 429, headers: { 'Retry-After': '3600' } }),
    new Response(JSON.stringify({ ac: [{ hex: 'third' }] })),
    new Response(JSON.stringify({ error: 'Traffic trial budget exhausted' }), { status: 429 }),
  ];
  const context = vm.createContext({
    Date: class extends Date { static now() { return now; } },
    URLSearchParams,
    window: { AEROTRACK_CONFIG: { apiOrigin: 'https://api.example.test' } },
    fetch: async url => {
      assert.equal(url, 'https://api.example.test/api/traffic?lat=20&lon=-89');
      calls++;
      return replies.shift();
    },
    document: { getElementById: id => ({
      trafficRefreshNotice: notice, aircraftDetails: details
    })[id] },
    recordRender: ac => renders.push(ac[0].hex),
    recordClear: () => { clears++; },
  });
  vm.runInContext(source.slice(0, source.indexOf('void loadAircraftTypeCatalog();')) + `
    addAircraftMarkers = recordRender;
    clearAircraftMarkers = recordClear;
  `, context);
  const update = () => vm.runInContext('updateAircraft({ lat: 20, lon: -89 })', context);
  await update();
  assert.equal(await update(), true);
  assert.match(notice.textContent, /Traffic update pending/);
  assert.equal(notice.hidden, false);
  assert.equal(details.innerHTML, 'selected aircraft details');
  assert.deepEqual(renders, ['first']);
  now += 44_999;
  await update();
  assert.equal(calls, 2);
  now++;
  await update();
  assert.deepEqual(renders, ['first', 'second']);
  assert.equal(notice.hidden, true);
  await update();
  assert.match(notice.textContent, /daily limit reached/);
  now += 3_599_999;
  await update();
  assert.equal(calls, 4);
  assert.match(notice.textContent, /daily limit reached/);
  assert.deepEqual(renders, ['first', 'second']);
  now++;
  await update();
  assert.deepEqual(renders, ['first', 'second', 'third']);
  assert.equal(notice.hidden, true);
  await update();
  assert.match(notice.textContent, /trial limit reached/);
  now += 120_000;
  await update();
  assert.equal(calls, 6);
  assert.equal(clears, 0);
  assert.equal(vm.runInContext("getTrafficRetryDelay('Thu, 01 Jan 1970 00:01:00 GMT', 1000)", context), 59_000);
});

for (const failure of [false, true]) {
  test(failure ? 'catalog network failure keeps code' : 'one subdirectory fetch enriches known types only', async () => {
    const details = { querySelectorAll: () => [] };
    let fetchCount = 0;
    let settle;
    const pending = new Promise((resolve, reject) => {
      settle = () => failure ? reject(new Error('offline')) :
        resolve({ ok: true, json: async () => catalog });
    });
    const context = vm.createContext({
      URL,
      document: {
        baseURI: 'https://example.test/aerotrack-web/',
        getElementById: id => id === 'aircraftDetails' ? details : null,
      },
      fetch: url => {
        fetchCount++;
        assert.equal(url.href, 'https://example.test/aerotrack-web/data/aircraft-types.json');
        return pending;
      },
    });
    const startup = source.indexOf('void loadAircraftTypeCatalog();');
    assert.ok(startup > 0);
    const load = vm.runInContext(source.slice(0, startup) + `
      const first = loadAircraftTypeCatalog();
      updateAircraftDetails({ hex: 'abc123', t: 'a320', category: 'A2' });
      loadAircraftTypeCatalog() === first ? first : null;
    `, context);
    assert.ok(load);
    assert.match(details.innerHTML, /<strong>a320<\/strong>/);
    settle();
    await load;
    assert.equal(fetchCount, 1);
    assert.match(details.innerHTML, /ICAO TYPE DESIGNATOR<\/span><strong>a320<\/strong>/);
    if (failure) {
      assert.doesNotMatch(details.innerHTML, /Aircraft profile/);
    } else {
      assert.match(details.innerHTML, /Aircraft profile/);
      assert.match(details.innerHTML, /MANUFACTURER<\/span><strong>Airbus<\/strong>/);
      assert.match(details.innerHTML, /MODEL<\/span><strong>A320<\/strong>/);
    }
    assert.match(details.innerHTML, /ADS-B CATEGORY<\/span><strong>A2<\/strong>/);
    assert.match(details.innerHTML, /WTC<\/span><strong>UNK<\/strong>/);
    vm.runInContext("updateAircraftDetails({ hex: 'abc123', t: 'zZzZ' })", context);
    assert.match(details.innerHTML, /<strong>zZzZ<\/strong>/);
    assert.doesNotMatch(details.innerHTML, /Aircraft profile/);
  });
}

for (const [name, fields, expected, icon] of [
  ['explicit simulated M', { type: 'simulation', wtc: 'M' }, 'M', 'm'],
  ['explicit simulated J', { type: 'simulation', wtc: 'J' }, 'J', 'h'],
  ['missing WTC', {}, 'UNK', 'neutral'],
  ['ADS-B emitter category only', { category: 'A5' }, 'UNK', 'neutral'],
  ['invalid simulated WTC', { type: 'simulation', wtc: 'L/M' }, 'UNK', 'neutral'],
  ['undocumented live field', { type: 'adsb_icao', wtc: 'M' }, 'UNK', 'neutral'],
]) {
  test(name, () => {
    const details = { querySelectorAll: () => [] };
    const rendered = [];
    const element = () => ({
      classes: new Set(),
      setAttribute() {},
      addEventListener() {},
      classList: {
        toggle() {},
        add(value) { this.owner.classes.add(value); },
      },
    });
    const createElement = () => {
      const el = element();
      el.classList.owner = el;
      return el;
    };
    class Marker {
      constructor(element) { this.element = element; }
      setLngLat() { return this; }
      setPopup() { return this; }
      setRotation() { return this; }
      addTo() { rendered.push(this.element); return this; }
    }
    class Popup {
      setHTML() { return this; }
      on() { return this; }
    }
    const context = vm.createContext({
      document: {
        createElement,
        getElementById: id => id === 'aircraftDetails' ? details : null,
      },
      mapboxgl: { Marker, Popup },
      mapboxMap: {},
      aircraft: { hex: 'abc123', t: 'A320', lat: 20, lon: -89, ...fields },
    });
    const startup = source.indexOf("document.getElementById('startTrackingFlights').addEventListener");
    assert.ok(startup > 0);
    vm.runInContext(source.slice(0, startup) + `
      clearAircraftMarkers = () => {};
      updateTrafficConflictLines = () => {};
      addAircraftMarkers([aircraft]);
      updateAircraftDetails(aircraft);
    `, context);
    assert.ok(rendered.some(el => el.classes.has('aircraft-marker-size-' + icon)));
    assert.match(details.innerHTML, new RegExp('WTC</span>\\s*<strong>' + expected + '</strong>'));
    assert.match(details.innerHTML, /ICAO TYPE DESIGNATOR<\/span>\s*<strong>A320<\/strong>/);
  });
}
