const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'traffic_info.js'), 'utf8');
const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, '../../data/aircraft-types.json'), 'utf8'));

for (const failure of [false, true]) {
  test(failure ? 'catalog network failure keeps code' : 'one subdirectory fetch enriches known types only', async () => {
    const details = {};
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
    const details = {};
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
