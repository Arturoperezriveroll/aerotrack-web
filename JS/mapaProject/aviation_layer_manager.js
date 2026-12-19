(function (root, factory) {
  const api = factory();

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }

  root.AeroTrackAviationLayers = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  const GROUPS = {
    airspace: { label: 'Airspace', enabled: true },
    airways: { label: 'Airways', enabled: true },
    navaids: { label: 'VOR', enabled: true },
    fixes: { label: 'Fixes', enabled: true },
    aerodromes: { label: 'Aerodromes', enabled: true }
  };
  const BASEMAP_DIMMER_SOURCE_ID = 'aviation-basemap-dimmer-source';
  const BASEMAP_DIMMER_LAYER_ID = 'aviation-basemap-dimmer';
  const SELECTION_SOURCE_ID = 'aviation-selection-source';
  const metarCache = new Map();
  const METAR_CACHE_MAX_AGE_MS = 60 * 1000;
  const airportReferenceCache = new Map();
  const airportReferencePending = new Map();
  const AIRPORT_REFERENCE_TTL = 24 * 60 * 60 * 1000;
  const AIRPORT_REFERENCE_EMPTY_TTL = 10 * 60 * 1000;
  const AIRSPACE_CLASS_COLORS = {
    B: '#2563eb',
    C: '#c026d3',
    D: '#2563eb',
    E: '#c026d3',
    F: '#d97706',
    G: '#64748b'
  };

  const AIRSPACE_SOURCES = [
    { id: 'aviation-sector-1', data: './JS/geojson/SEC1.json', geometry: 'line', color: '#0f766e', lineOpacity: 0.55, lineWidth: 1.3 },
    { id: 'aviation-sector-2', data: './JS/geojson/sector2.json', geometry: 'line', color: '#0f766e', lineOpacity: 0.55, lineWidth: 1.3 },
    { id: 'aviation-sector-3', data: './JS/geojson/sector3.json', geometry: 'line', color: '#0f766e', lineOpacity: 0.55, lineWidth: 1.3 },
    { id: 'aviation-sector-4', data: './JS/geojson/sector4pol.json', geometry: 'line', color: '#0f766e', lineOpacity: 0.55, lineWidth: 1.3 },
    { id: 'aviation-sector-5', data: './JS/geojson/sector5pol.json', geometry: 'line', color: '#0f766e', lineOpacity: 0.55, lineWidth: 1.3 },
    { id: 'aviation-sector-6', data: './JS/geojson/sector6pol.json', geometry: 'line', color: '#0f766e', lineOpacity: 0.55, lineWidth: 1.3 },
    { id: 'aviation-mid-acc', data: './JS/geojson/midacctrack.json', geometry: 'line', color: '#0f766e', lineOpacity: 0.65, lineWidth: 1.5 },
    { id: 'aviation-cme-tma', data: './JS/geojson/cmetma.json?v=20261118d', geometry: 'polygon', color: AIRSPACE_CLASS_COLORS.D, lineDasharray: [6, 4] },
    { id: 'aviation-tgz-tma', data: './JS/geojson/tgztma.json?v=20261118b', geometry: 'polygon', color: AIRSPACE_CLASS_COLORS.D, lineDasharray: [6, 4] },
    { id: 'aviation-vsa-tma', data: './JS/geojson/vsaTma.json?v=20261118d', geometry: 'polygon', color: AIRSPACE_CLASS_COLORS.D, lineDasharray: [6, 4] },
    { id: 'aviation-adatap', data: './JS/geojson/adatap.json?v=20261118b', geometry: 'polygon', color: AIRSPACE_CLASS_COLORS.F, lineDasharray: [2, 2] }
  ];

  const state = {
    enabled: false,
    groups: Object.fromEntries(Object.entries(GROUPS).map(([key, value]) => [key, value.enabled])),
    layerIdsByGroup: Object.fromEntries(Object.keys(GROUPS).map((key) => [key, []])),
    map: null,
    control: null,
    popup: null,
    interactionRegistered: false
  };

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function formatCoordinate(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number.toFixed(6) : 'Not available';
  }

  function propertyFlag(value) {
    return value === true || String(value).toLowerCase() === 'true';
  }

  function featureCategory(layerId) {
    if (layerId.startsWith('aviation-aerodromes')) return 'Aerodrome';
    if (layerId.startsWith('aviation-vors')) return 'VOR';
    if (layerId.startsWith('aviation-fixes')) return 'Fix';
    if (layerId.startsWith('aviation-airways')) return 'Airway';
    return 'Airspace';
  }

  function buildFeatureDetails(feature) {
    const properties = feature?.properties || {};
    const category = featureCategory(feature?.layer?.id || '');
    const name = properties.Name || properties.name || category;
    const description = category === 'Aerodrome'
      ? buildAerodromeDescription(properties)
      : properties.description || properties.Description || '';
    const geometryType = feature?.geometry?.type || '';
    const airspaceClass = String(properties.airspaceClass || '').trim().toUpperCase();
    const isPointFeature = geometryType === 'Point';
    const explicitLatitude = Number(
      properties.coordinateLatitude ?? properties.centerLatitude
    );
    const explicitLongitude = Number(
      properties.coordinateLongitude ?? properties.centerLongitude
    );
    const hasExplicitAreaCoordinates =
      !isPointFeature &&
      propertyFlag(properties.showCoordinates) &&
      Number.isFinite(explicitLatitude) &&
      Number.isFinite(explicitLongitude);
    const pointCoordinates = isPointFeature
      ? feature.geometry.coordinates
      : hasExplicitAreaCoordinates
        ? [explicitLongitude, explicitLatitude]
        : [];

    return {
      category,
      name: String(name),
      icao: category === 'Aerodrome' ? String(properties.icao || '').trim().toUpperCase() : '',
      aerodromeSummary: category === 'Aerodrome' ? buildAerodromeSummary(properties) : '',
      localAirportElevation: properties.elev_ft,
      localAirportSource: String(properties.data_source || 'local airports.db snapshot'),
      description: String(description || ''),
      accentColor: category === 'Airspace'
        ? (AIRSPACE_CLASS_COLORS[airspaceClass] || '#0f766e')
        : category === 'Aerodrome' ? '#be123c' : '#0f766e',
      showCoordinates: isPointFeature || hasExplicitAreaCoordinates,
      coordinateLabel: hasExplicitAreaCoordinates
        ? String(properties.coordinateLabel || 'Reference point')
        : '',
      longitude: formatCoordinate(pointCoordinates?.[0]),
      latitude: formatCoordinate(pointCoordinates?.[1])
    };
  }

  function buildAerodromeSummary(properties) {
    const codes = [properties.icao, properties.iata]
      .map((value) => String(value || '').trim().toUpperCase())
      .filter(Boolean)
      .join(' / ');
    const items = [codes];
    if (properties.elev_ft !== undefined && properties.elev_ft !== null && String(properties.elev_ft).trim() !== '') {
      items.push(`${properties.elev_ft} ft`);
    }
    if (String(properties.rwy_primary || '').trim()) items.push(`RWY ${properties.rwy_primary}`);
    return items.filter(Boolean).join(' · ');
  }

  function buildAerodromeDescription(properties) {
    const lines = [];
    const add = (label, value) => {
      if (value !== undefined && value !== null && String(value).trim() !== '' && String(value) !== '0') {
        lines.push(`${label}: ${value}`);
      }
    };
    add('ICAO', properties.icao);
    add('IATA', properties.iata);
    add('Type', properties.type);
    add('Municipality', properties.municipality);
    add('State', properties.state);
    add('Elevation', properties.elev_ft !== null && properties.elev_ft !== undefined
      ? `${properties.elev_ft} ft`
      : '');
    add('Operator', properties.operator);
    add('Operating hours', properties.ops_hours);
    add('Traffic', properties.traffic);
    add('TWR', properties.tower_frequency);
    add('Runways', properties.rwy_count);
    add('Primary runway', properties.rwy_primary);
    add('Surface', properties.rwy_surface);
    add('Fuel', properties.fuel_types);
    add('Procedures', properties.procedures);
    if (propertyFlag(properties.has_ils) || String(properties.has_ils) === '1') lines.push('ILS: available');
    if (propertyFlag(properties.has_rnav) || String(properties.has_rnav) === '1') lines.push('RNAV: available');
    add('Database updated', properties.last_updated);
    lines.push(`Source: ${properties.data_source || 'local airports.db snapshot'}`);
    add('Reference note', properties.reference_note);
    lines.push('Verify against the current Mexico AIP before operational use.');
    return lines.join('\n');
  }

  function detailsHtml(details) {
    const descriptionSections = details.description
      ? details.description.split(/\r?\n\s*\r?\n/)
      : [];
    const description = details.description
      ? `<div class="aviation-popup-description">${descriptionSections.length === 1
          ? escapeHtml(details.description).replace(/\r?\n/g, '<br>')
          : descriptionSections.map((section) => {
            const [heading, ...lines] = section.split(/\r?\n/);
            if (!lines.length) return escapeHtml(heading);
            return `<section class="aviation-popup-section">
              <div class="aviation-popup-section-title">${escapeHtml(heading)}</div>
              <div>${lines.map(escapeHtml).join('<br>')}</div>
            </section>`;
          })
          .join('')}</div>`
      : '<div class="aviation-popup-unavailable">Frequency and schedule: not available in the current data.</div>';

    const coordinateHeading = details.coordinateLabel
      ? `<div class="aviation-popup-coordinate-heading">${escapeHtml(details.coordinateLabel)}</div>`
      : '';
    const coordinates = details.showCoordinates
      ? `${coordinateHeading}<dl>
        <dt>Latitude</dt><dd>${escapeHtml(details.latitude)}°</dd>
        <dt>Longitude</dt><dd>${escapeHtml(details.longitude)}°</dd>
      </dl>`
      : '';
    const metar = details.category === 'Aerodrome' && /^[A-Z0-9]{4}$/.test(details.icao)
      ? `<section class="aviation-popup-metar" data-metar-station="${escapeHtml(details.icao)}">
          <div class="aviation-popup-metar-heading">Latest METAR</div>
          <div class="aviation-popup-metar-status">Loading ${escapeHtml(details.icao)} observation…</div>
        </section>`
      : '';

    if (details.category === 'Aerodrome') {
      const reference = /^[A-Z]{4}$/.test(details.icao)
        ? `<section class="aviation-popup-airport-reference" data-airport-icao="${escapeHtml(details.icao)}">
          <div class="aviation-popup-metar-heading">Datos de referencia · NOAA/AWC</div>
          <div class="aviation-popup-airport-reference-result" role="status">Loading airport reference…</div>
        </section>` : '';
      const expandedInformation = `<details class="aviation-popup-more">
        <summary>More aerodrome information</summary>
        ${description}
        ${coordinates}
      </details>`;
      return `<article class="aviation-popup-card aviation-popup-aerodrome" style="--aviation-popup-accent: ${escapeHtml(details.accentColor || '#be123c')}">
        <div class="aviation-popup-type">${escapeHtml(details.category)}</div>
        <h3>${escapeHtml(details.name)}</h3>
        <div class="aviation-popup-aerodrome-summary">${escapeHtml(details.aerodromeSummary || details.icao)}</div>
        ${metar}
        ${reference}
        ${expandedInformation}
      </article>`;
    }

    return `<article class="aviation-popup-card" style="--aviation-popup-accent: ${escapeHtml(details.accentColor || '#0f766e')}">
      <div class="aviation-popup-type">${escapeHtml(details.category)}</div>
      <h3>${escapeHtml(details.name)}</h3>
      ${description}
      ${coordinates}
    </article>`;
  }

  function formatMetarObservationTime(report) {
    const timestamp = report?.reportTime || (Number.isFinite(Number(report?.obsTime))
      ? new Date(Number(report.obsTime) * 1000).toISOString()
      : '');
    const date = new Date(timestamp);
    if (!timestamp || Number.isNaN(date.getTime())) return 'Time unavailable';
    const ageMinutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60000));
    return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC · ${ageMinutes} min old`;
  }

  function formatPopupMetar(report) {
    const category = String(report?.fltCat || 'N/A').toUpperCase();
    const direction = Number.isFinite(Number(report?.wdir))
      ? `${String(Math.round(Number(report.wdir))).padStart(3, '0')}°`
      : String(report?.wdir || 'VRB');
    const speed = Number(report?.wspd);
    const gust = Number(report?.wgst);
    const wind = Number.isFinite(speed)
      ? `${direction} ${Math.round(speed)} kt${Number.isFinite(gust) ? ` G${Math.round(gust)} kt` : ''}`
      : 'Not reported';
    const visibility = report?.visib !== undefined && report?.visib !== null
      ? `${report.visib} SM`
      : 'Not reported';
    const temperature = Number.isFinite(Number(report?.temp)) ? `${Math.round(Number(report.temp))} °C` : '—';
    const dewPoint = Number.isFinite(Number(report?.dewp)) ? `${Math.round(Number(report.dewp))} °C` : '—';
    const altimeterHpa = Number(report?.altim);
    const altimeter = Number.isFinite(altimeterHpa)
      ? `${altimeterHpa.toFixed(1)} hPa / ${(altimeterHpa * 0.029529983).toFixed(2)} inHg`
      : 'Not reported';

    return `<div class="aviation-popup-metar-summary">
      <div class="aviation-popup-metar-topline">
        <span class="aviation-popup-flight-category aviation-popup-flight-category-${escapeHtml(category.toLowerCase())}">${escapeHtml(category)}</span>
        <span>${escapeHtml(formatMetarObservationTime(report))}</span>
      </div>
      <dl>
        <dt>Wind</dt><dd>${escapeHtml(wind)}</dd>
        <dt>Visibility</dt><dd>${escapeHtml(visibility)}</dd>
        <dt>Temp / dew</dt><dd>${escapeHtml(`${temperature} / ${dewPoint}`)}</dd>
        <dt>Altimeter</dt><dd>${escapeHtml(altimeter)}</dd>
      </dl>
      <code>${escapeHtml(report?.rawOb || 'Raw METAR unavailable')}</code>
      <small>Situational awareness only. Verify official operational sources.</small>
    </div>`;
  }

  async function loadPopupMetar(station, popup) {
    const container = popup?.getElement?.()?.querySelector('.aviation-popup-metar');
    if (!container || !/^[A-Z0-9]{4}$/.test(station)) return;
    const cached = metarCache.get(station);
    if (cached && Date.now() - cached.savedAt < METAR_CACHE_MAX_AGE_MS) {
      container.innerHTML = `<div class="aviation-popup-metar-heading">Latest METAR</div>${formatPopupMetar(cached.report)}`;
      return;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(`/api/weather/metar?ids=${encodeURIComponent(station)}&format=json`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      const report = Array.isArray(payload) ? payload[0] : payload;
      if (!report?.rawOb) throw new Error('No current report');
      metarCache.set(station, { report, savedAt: Date.now() });
      if (popup !== state.popup) return;
      const currentContainer = popup.getElement()?.querySelector('.aviation-popup-metar');
      if (currentContainer) {
        currentContainer.innerHTML = `<div class="aviation-popup-metar-heading">Latest METAR</div>${formatPopupMetar(report)}`;
      }
    } catch (error) {
      if (popup !== state.popup) return;
      const currentContainer = popup.getElement()?.querySelector('.aviation-popup-metar');
      if (currentContainer) {
        const message = error.name === 'AbortError'
          ? 'METAR request timed out.'
          : `No current METAR was found for ${station}.`;
        currentContainer.innerHTML = `<div class="aviation-popup-metar-heading">Latest METAR</div><div class="aviation-popup-metar-status aviation-popup-metar-error">${escapeHtml(message)}</div>`;
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  function referenceNumber(value) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function formatReferenceCoordinate(value) {
    const numeric = referenceNumber(value);
    return numeric === null ? '—' : `${numeric.toFixed(6)}°`;
  }

  function formatAirportReference(details, airport) {
    if (!airport) return '<div class="aviation-popup-metar-status">No NOAA/AWC airport reference found. Local catalog remains available.</div>';
    const localElevation = referenceNumber(details.localAirportElevation);
    const elevation = airport.elevationUnit === 'm' ? referenceNumber(airport.elevation) : null;
    const rows = [
      ['Name', details.name, airport.name],
      ['Latitude', formatReferenceCoordinate(details.latitude), formatReferenceCoordinate(airport.latitude)],
      ['Longitude', formatReferenceCoordinate(details.longitude), formatReferenceCoordinate(airport.longitude)],
      ['Elevation', localElevation === null ? '—' : `${localElevation} ft`,
        elevation === null ? '—' : `${elevation} m (≈ ${Math.round(elevation / 0.3048)} ft)`],
      ['Source', details.localAirportSource, 'NOAA/AWC Airport Info']
    ];
    return `<table class="aviation-airport-reference-table">
      <caption>Reference comparison · not for operational use</caption>
      <thead><tr><th scope="col">Field</th><th scope="col">AeroTrack</th><th scope="col">NOAA/AWC</th></tr></thead>
      <tbody>${rows.map(([label, local, remote]) => `<tr><th scope="row">${escapeHtml(label)}</th>
        <td>${escapeHtml(local ?? '—')}</td><td>${escapeHtml(remote ?? '—')}</td></tr>`).join('')}</tbody>
    </table>`;
  }

  function requestAirportReference(icao, fetchImpl = fetch) {
    const cached = airportReferenceCache.get(icao);
    if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.airport);
    if (airportReferencePending.has(icao)) return airportReferencePending.get(icao);
    const apiOrigin = typeof window !== 'undefined' ? window.AEROTRACK_CONFIG?.apiOrigin || '' : '';
    const request = Promise.resolve().then(async () => {
      const response = await fetchImpl(`${apiOrigin}/api/weather/airport?ids=${encodeURIComponent(icao)}`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(12000)
      });
      if (!response.ok) throw new Error('Airport reference unavailable');
      const payload = await response.json();
      if (!payload || !Object.hasOwn(payload, 'airport') ||
          (payload.airport !== null && payload.airport?.icao !== icao)) {
        throw new Error('Unexpected airport reference');
      }
      const airport = payload.airport;
      airportReferenceCache.delete(icao);
      if (airportReferenceCache.size >= 128) airportReferenceCache.delete(airportReferenceCache.keys().next().value);
      airportReferenceCache.set(icao, { airport, expiresAt: Date.now() +
        (airport ? AIRPORT_REFERENCE_TTL : AIRPORT_REFERENCE_EMPTY_TTL) });
      return airport;
    }).finally(() => airportReferencePending.delete(icao));
    airportReferencePending.set(icao, request);
    return request;
  }

  async function loadPopupAirportReference(details, popup, fetchImpl = fetch) {
    if (!/^[A-Z]{4}$/.test(details.icao)) return;
    const container = popup?.getElement?.()?.querySelector('.aviation-popup-airport-reference-result');
    if (!container) return;
    const stillCurrent = () => container.isConnected !== false &&
      popup.getElement()?.querySelector('.aviation-popup-airport-reference-result') === container;
    try {
      const airport = await requestAirportReference(details.icao, fetchImpl);
      if (stillCurrent()) container.innerHTML = formatAirportReference(details, airport);
    } catch {
      if (stillCurrent()) container.innerHTML =
        '<div class="aviation-popup-metar-status aviation-popup-metar-error">NOAA/AWC airport reference unavailable. Local catalog remains available.</div>';
    }
  }

  function shouldHighlightFeature(details) {
    return details?.category !== 'Airspace';
  }

  function interactiveLayerIds() {
    return Object.values(state.layerIdsByGroup).flat().filter((layerId) =>
      !layerId.endsWith('-label') && state.map?.getLayer(layerId)
    );
  }

  function clearFeatureSelection(removePopup = true) {
    state.map?.getSource(SELECTION_SOURCE_ID)?.setData({
      type: 'FeatureCollection',
      features: []
    });
    if (removePopup && state.popup) {
      const popup = state.popup;
      state.popup = null;
      popup.remove();
    }
  }

  function registerInteractions(map) {
    if (state.interactionRegistered) return;
    state.interactionRegistered = true;

    map.on('click', (event) => {
      if (!state.enabled) return;
      const layerIds = interactiveLayerIds();
      if (!layerIds.length) {
        clearFeatureSelection();
        return;
      }
      const feature = map.queryRenderedFeatures(event.point, { layers: layerIds })[0];
      if (!feature) {
        clearFeatureSelection();
        return;
      }

      const details = buildFeatureDetails(feature);
      if (state.popup) {
        const previousPopup = state.popup;
        state.popup = null;
        previousPopup.remove();
      }
      map.getSource(SELECTION_SOURCE_ID)?.setData(
        shouldHighlightFeature(details)
          ? {
              type: 'Feature',
              properties: feature.properties || {},
              geometry: feature.geometry
            }
          : {
              type: 'FeatureCollection',
              features: []
            }
      );
      const popup = new mapboxgl.Popup({
        closeButton: true,
        maxWidth: '310px',
        className: 'aviation-feature-popup'
      })
        .setLngLat(event.lngLat)
        .setHTML(detailsHtml(details));
      popup.on('close', () => {
        if (state.popup === popup) {
          state.popup = null;
          clearFeatureSelection(false);
        }
      });
      state.popup = popup;
      popup.addTo(map);
      if (details.category === 'Aerodrome' && details.icao) {
        loadPopupMetar(details.icao, popup);
        loadPopupAirportReference(details, popup);
      }
    });

    map.on('mousemove', (event) => {
      if (!state.enabled) {
        map.getCanvas().style.cursor = '';
        return;
      }
      const layerIds = interactiveLayerIds();
      const hasFeature = layerIds.length && map.queryRenderedFeatures(event.point, { layers: layerIds }).length;
      map.getCanvas().style.cursor = hasFeature ? 'pointer' : '';
    });
  }

  function visibilityFor(group) {
    return state.enabled && state.groups[group] ? 'visible' : 'none';
  }

  function addTrackedLayer(map, definition, group, beforeId) {
    if (map.getLayer(definition.id)) {
      return;
    }
    map.addLayer(definition, beforeId);
    state.layerIdsByGroup[group].push(definition.id);
  }

  function addBasemapDimmer(map) {
    if (!map.getSource(BASEMAP_DIMMER_SOURCE_ID)) {
      map.addSource(BASEMAP_DIMMER_SOURCE_ID, {
        type: 'geojson',
        data: {
          type: 'Feature',
          properties: {},
          geometry: {
            type: 'Polygon',
            coordinates: [[
              [-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]
            ]]
          }
        }
      });
    }
    if (!map.getLayer(BASEMAP_DIMMER_LAYER_ID)) {
      map.addLayer({
        id: BASEMAP_DIMMER_LAYER_ID,
        type: 'fill',
        source: BASEMAP_DIMMER_SOURCE_ID,
        layout: { visibility: state.enabled ? 'visible' : 'none' },
        paint: { 'fill-color': '#ffffff', 'fill-opacity': 0.5 }
      });
    }
  }

  function addSelectionLayers(map) {
    if (!map.getSource(SELECTION_SOURCE_ID)) {
      map.addSource(SELECTION_SOURCE_ID, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] }
      });
    }

    [
      {
        id: 'aviation-selection-line', type: 'line', source: SELECTION_SOURCE_ID,
        filter: ['in', ['geometry-type'], ['literal', ['LineString', 'Polygon']]],
        paint: { 'line-color': '#facc15', 'line-width': 5, 'line-opacity': 1 }
      },
      {
        id: 'aviation-selection-point', type: 'circle', source: SELECTION_SOURCE_ID,
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': 9,
          'circle-color': 'rgba(250, 204, 21, 0.25)',
          'circle-stroke-color': '#facc15',
          'circle-stroke-width': 3
        }
      }
    ].forEach((definition) => {
      if (!map.getLayer(definition.id)) map.addLayer(definition);
    });
  }

  function addAirspaceLayers(map) {
    AIRSPACE_SOURCES.forEach((item) => {
      if (!map.getSource(item.id)) {
        map.addSource(item.id, { type: 'geojson', data: item.data });
      }

      if (item.geometry === 'polygon') {
        addTrackedLayer(map, {
          id: `${item.id}-fill`,
          type: 'fill',
          source: item.id,
          minzoom: 3,
          layout: { visibility: visibilityFor('airspace') },
          paint: {
            'fill-color': item.color,
            'fill-opacity': 0.2
          }
        }, 'airspace');
      }

      addTrackedLayer(map, {
        id: `${item.id}-line`,
        type: 'line',
        source: item.id,
        minzoom: 3,
        layout: { visibility: visibilityFor('airspace') },
        paint: {
          'line-color': item.color,
          'line-width': item.lineWidth || ['interpolate', ['linear'], ['zoom'], 3, 1.8, 9, 3],
          'line-opacity': item.lineOpacity ?? 1,
          ...(item.lineDasharray ? { 'line-dasharray': item.lineDasharray } : {})
        }
      }, 'airspace');

      addTrackedLayer(map, {
        id: `${item.id}-label`,
        type: 'symbol',
        source: item.id,
        minzoom: 5,
        layout: {
          visibility: visibilityFor('airspace'),
          'symbol-placement': item.geometry === 'line' ? 'line' : 'point',
          'text-field': ['coalesce', ['get', 'Name'], ['get', 'name'], ''],
          'text-size': 11,
          'text-letter-spacing': 0.08,
          'text-allow-overlap': false
        },
        paint: {
          'text-color': item.color,
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.3
        }
      }, 'airspace');
    });
  }

  function addAirwayLayers(map) {
    const airwaySources = [
      {
        id: 'aviation-airways-rnav',
        data: './JS/geojson/airways_rnav.geojson?v=20261123b',
        color: '#2563eb',
        dasharray: [1, 0]
      },
      {
        id: 'aviation-airways-conventional',
        data: './JS/geojson/airways_conventional.geojson?v=20261123b',
        color: '#111827',
        dasharray: [3, 2]
      }
    ];

    airwaySources.forEach((airway) => {
      if (!map.getSource(airway.id)) {
        map.addSource(airway.id, { type: 'geojson', data: airway.data });
      }

      addTrackedLayer(map, {
        id: `${airway.id}-line`,
        type: 'line',
        source: airway.id,
        minzoom: 4,
        layout: { visibility: visibilityFor('airways') },
        paint: {
          'line-color': airway.color,
          'line-width': ['interpolate', ['linear'], ['zoom'], 4, 1.2, 9, 2.2],
          'line-opacity': 0.88,
          'line-dasharray': airway.dasharray
        }
      }, 'airways');

      addTrackedLayer(map, {
        id: `${airway.id}-label`,
        type: 'symbol',
        source: airway.id,
        minzoom: 6,
        layout: {
          visibility: visibilityFor('airways'),
          'symbol-placement': 'line-center',
          'text-field': ['coalesce', ['get', 'Name'], ['get', 'name'], ''],
          'text-size': 10,
          'text-allow-overlap': false
        },
        paint: {
          'text-color': airway.color,
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.4
        }
      }, 'airways');
    });
  }

  function addFixLayers(map) {
    const sourceId = 'aviation-fixes';
    if (!map.getSource(sourceId)) {
      map.addSource(sourceId, { type: 'geojson', data: './JS/geojson/FIXES1.json?v=20261117a' });
    }

    addTrackedLayer(map, {
      id: 'aviation-fixes-point',
      type: 'circle',
      source: sourceId,
      minzoom: 7,
      layout: { visibility: visibilityFor('fixes') },
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 3, 11, 5.5],
        'circle-color': '#475569',
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 1.2,
        'circle-opacity': 0.9
      }
    }, 'fixes');

    addTrackedLayer(map, {
      id: 'aviation-fixes-label',
      type: 'symbol',
      source: sourceId,
      minzoom: 7,
      layout: {
        visibility: visibilityFor('fixes'),
        'text-field': ['coalesce', ['get', 'Name'], ['get', 'name'], ''],
        'text-size': ['interpolate', ['linear'], ['zoom'], 7, 11, 11, 14],
        'text-offset': [0, 1.2],
        'text-allow-overlap': false
      },
      paint: {
        'text-color': '#111827',
        'text-halo-color': '#ffffff',
        'text-halo-width': 1.8
      }
    }, 'fixes');
  }

  async function addAerodromeLayers(map) {
    const sourceId = 'aviation-aerodromes';
    if (!map.getSource(sourceId)) {
      map.addSource(sourceId, {
        type: 'geojson',
        data: './JS/geojson/mexico_aerodromes.geojson?v=mx-intl1'
      });
    }

    const symbolLoaded = await loadMapImage(
      map,
      'aviation-aerodrome-symbol',
      './JS/svg/aerodrome-map-symbol.svg'
    );

    addTrackedLayer(map, {
      id: 'aviation-aerodromes-point',
      type: symbolLoaded ? 'symbol' : 'circle',
      source: sourceId,
      minzoom: 4.5,
      layout: symbolLoaded ? {
        visibility: visibilityFor('aerodromes'),
        'icon-image': 'aviation-aerodrome-symbol',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 4.5, 0.38, 9, 0.52, 13, 0.65],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true
      } : { visibility: visibilityFor('aerodromes') },
      paint: symbolLoaded ? {} : {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 4.5, 3.5, 9, 6.5, 13, 8],
        'circle-color': '#ffffff',
        'circle-stroke-color': '#be123c',
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 4.5, 1.5, 10, 2.5],
        'circle-opacity': 0.94
      }
    }, 'aerodromes');

    addTrackedLayer(map, {
      id: 'aviation-aerodromes-label',
      type: 'symbol',
      source: sourceId,
      minzoom: 6.5,
      layout: {
        visibility: visibilityFor('aerodromes'),
        'text-field': ['coalesce', ['get', 'icao'], ''],
        'text-size': ['interpolate', ['linear'], ['zoom'], 6.5, 10, 11, 13],
        'text-offset': [0, 1.15],
        'text-allow-overlap': false
      },
      paint: {
        'text-color': '#881337',
        'text-halo-color': '#ffffff',
        'text-halo-width': 1.8
      }
    }, 'aerodromes');
  }

  function convertVorData(records) {
    return {
      type: 'FeatureCollection',
      features: (records || []).map((record) => ({
        type: 'Feature',
        properties: { Name: String(record?.nombre || '').trim().toUpperCase() },
        geometry: {
          type: 'Point',
          coordinates: [
            Number(record?.coordenadas?.longitud),
            Number(record?.coordenadas?.latitud)
          ]
        }
      })).filter((feature) =>
        feature.properties.Name && feature.geometry.coordinates.every(Number.isFinite)
      )
    };
  }

  function loadMapImage(map, imageId, url) {
    if (map.hasImage(imageId)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const image = new Image(64, 64);
      image.onload = () => {
        if (!map.hasImage(imageId)) map.addImage(imageId, image, { pixelRatio: 2 });
        resolve(true);
      };
      image.onerror = () => resolve(false);
      image.src = url;
    });
  }

  async function addVorLayers(map) {
    const sourceId = 'aviation-vors';
    if (!map.getSource(sourceId)) {
      map.addSource(sourceId, { type: 'geojson', data: './JS/geojson/vores_full.geojson?v=20261117a' });
    }

    const symbolLoaded = await loadMapImage(
      map,
      'aviation-vor-symbol',
      './JS/svg/vor-map-symbol.svg'
    );

    addTrackedLayer(map, {
      id: 'aviation-vors-point',
      type: symbolLoaded ? 'symbol' : 'circle',
      source: sourceId,
      minzoom: 4,
      layout: symbolLoaded ? {
        visibility: visibilityFor('navaids'),
        'icon-image': 'aviation-vor-symbol',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 4, 0.72, 9, 1.05],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true
      } : { visibility: visibilityFor('navaids') },
      paint: symbolLoaded ? {} : {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 5, 9, 8],
        'circle-color': '#ffffff',
        'circle-stroke-color': '#7c3aed',
        'circle-stroke-width': 2.5
      }
    }, 'navaids');

    addTrackedLayer(map, {
      id: 'aviation-vors-label',
      type: 'symbol',
      source: sourceId,
      minzoom: 5,
      layout: {
        visibility: visibilityFor('navaids'),
        'text-field': ['coalesce', ['get', 'Name'], ''],
        'text-size': ['interpolate', ['linear'], ['zoom'], 5, 12, 10, 15],
        'text-offset': [0, 1.4],
        'text-allow-overlap': false
      },
      paint: {
        'text-color': '#6d28d9',
        'text-halo-color': '#ffffff',
        'text-halo-width': 1.9
      }
    }, 'navaids');
  }

  function applyVisibility() {
    if (!state.map) {
      return;
    }
    Object.entries(state.layerIdsByGroup).forEach(([group, layerIds]) => {
      const visibility = visibilityFor(group);
      layerIds.forEach((layerId) => {
        if (state.map.getLayer(layerId)) {
          state.map.setLayoutProperty(layerId, 'visibility', visibility);
        }
      });
    });
    if (state.map.getLayer(BASEMAP_DIMMER_LAYER_ID)) {
      state.map.setLayoutProperty(
        BASEMAP_DIMMER_LAYER_ID,
        'visibility',
        state.enabled ? 'visible' : 'none'
      );
    }
    state.control?.update?.();
  }

  function setEnabled(enabled) {
    state.enabled = Boolean(enabled);
    if (!state.enabled) {
      clearFeatureSelection();
    }
    applyVisibility();
  }

  function setGroupEnabled(group, enabled) {
    if (!(group in state.groups)) {
      return;
    }
    state.groups[group] = Boolean(enabled);
    if (enabled) {
      state.enabled = true;
    }
    applyVisibility();
  }

  function createControl() {
    let container;
    let toggle;
    let layersToggle;
    let panel;
    let panelOpen = false;
    const inputs = new Map();

    return {
      onAdd() {
        container = document.createElement('div');
        container.className = 'mapboxgl-ctrl aviation-map-control';

        toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'aviation-map-toggle';
        toggle.textContent = 'Aviation';
        toggle.setAttribute('aria-pressed', 'false');
        toggle.addEventListener('click', () => setEnabled(!state.enabled));
        container.appendChild(toggle);

        layersToggle = document.createElement('button');
        layersToggle.type = 'button';
        layersToggle.className = 'aviation-layers-toggle';
        layersToggle.textContent = 'Layers';
        layersToggle.setAttribute('aria-expanded', 'false');
        layersToggle.setAttribute('aria-label', 'Show aviation layer options');
        layersToggle.addEventListener('click', () => {
          panelOpen = !panelOpen;
          container.classList.toggle('is-panel-open', panelOpen);
          layersToggle.setAttribute('aria-expanded', String(panelOpen));
          layersToggle.setAttribute(
            'aria-label',
            panelOpen ? 'Hide aviation layer options' : 'Show aviation layer options'
          );
        });
        container.appendChild(layersToggle);

        panel = document.createElement('div');
        panel.className = 'aviation-layer-panel';
        Object.entries(GROUPS).forEach(([group, definition]) => {
          const label = document.createElement('label');
          const input = document.createElement('input');
          input.type = 'checkbox';
          input.checked = state.groups[group];
          input.addEventListener('change', () => setGroupEnabled(group, input.checked));
          inputs.set(group, input);
          label.append(input, document.createTextNode(definition.label));
          panel.appendChild(label);
        });
        const legend = document.createElement('div');
        legend.className = 'aviation-map-legend';
        legend.innerHTML = `
          <span><i class="legend-swatch legend-airspace"></i>Airspace</span>
          <span><i class="legend-swatch legend-airway"></i>RNAV</span>
          <span><i class="legend-swatch legend-conventional"></i>Conventional</span>
          <span><i class="legend-dot legend-vor"></i>VOR</span>
          <span><i class="legend-dot legend-fix"></i>Fix</span>
          <span><i class="legend-dot legend-aerodrome"></i>Aerodrome</span>`;
        panel.appendChild(legend);
        container.appendChild(panel);
        this.update();
        return container;
      },
      onRemove() {
        container?.remove();
      },
      update() {
        if (!container) {
          return;
        }
        container.classList.toggle('is-active', state.enabled);
        if (!state.enabled && panelOpen) {
          panelOpen = false;
          container.classList.remove('is-panel-open');
          layersToggle.setAttribute('aria-expanded', 'false');
          layersToggle.setAttribute('aria-label', 'Show aviation layer options');
        }
        toggle.setAttribute('aria-pressed', String(state.enabled));
        toggle.textContent = state.enabled ? 'Aviation on' : 'Aviation';
        inputs.forEach((input, group) => {
          input.checked = state.groups[group];
        });
      }
    };
  }

  async function initialize(map) {
    if (!map || state.map === map) {
      return;
    }
    state.map = map;
    addBasemapDimmer(map);
    addAirspaceLayers(map);
    addAirwayLayers(map);
    addFixLayers(map);

    state.control = createControl();
    map.addControl(state.control, 'top-left');

    try {
      await addVorLayers(map);
    } catch (error) {
      console.warn('AeroTrack VOR layer unavailable:', error);
    }
    try {
      await addAerodromeLayers(map);
    } catch (error) {
      console.warn('AeroTrack aerodrome layer unavailable:', error);
    }
    addSelectionLayers(map);
    registerInteractions(map);
    applyVisibility();
  }

  return {
    AIRSPACE_CLASS_COLORS,
    AIRSPACE_SOURCES,
    GROUPS,
    convertVorData,
    buildFeatureDetails,
    detailsHtml,
    formatPopupMetar,
    formatAirportReference,
    loadPopupAirportReference,
    shouldHighlightFeature,
    initialize,
    setEnabled,
    setGroupEnabled
  };
});
