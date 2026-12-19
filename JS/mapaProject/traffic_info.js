let aircraftMarkers = [];
let aircraftLabelMarkers = [];
let trackingInterval = null;
let uavSimulationInterval = null;
let uavSimulationElapsedSec = 0;
let selectedAircraft = null;
let isTrafficLoading = false;
let expandedAircraftPopup = null;
let trafficRetryAt = 0;
let trafficRetryNotice = '';
let trafficUpdatePending = false;
let trafficSession = 0;

const TRAFFIC_REFRESH_MS = 15000;
const TRAFFIC_CONFLICT_HORIZONTAL_NM = 5;
const TRAFFIC_CONFLICT_VERTICAL_FT = 1000;
const TRAFFIC_CONFLICT_LOOKAHEAD_SEC = 300;
const TRAFFIC_CONFLICT_STEP_SEC = 10;
const UAV_SIM_REFRESH_MS = 2000;
const UAV_SIM_ROUTE = [
  { name: 'SISAL', lat: 21.1667, lon: -90.0333 },
  { name: 'HUNUCMA', lat: 21.0176, lon: -89.8757 },
  { name: 'MERIDA', lat: 20.9674, lon: -89.5926 }
];
const UAV_SIM_CENTER = UAV_SIM_ROUTE[1];
const EARTH_RADIUS_NM = 3440.0695;
const TRAFFIC_CONFLICT_SOURCE_ID = 'traffic-conflict-projections';
const TRAFFIC_CONFLICT_LAYER_ID = 'traffic-conflict-safe-line';
const TRAFFIC_CONFLICT_LOSS_LAYER_ID = 'traffic-conflict-loss-line';
const TRAFFIC_CONFLICT_SEPARATION_LAYER_ID = 'traffic-conflict-separation-line';
const TRAFFIC_CONFLICT_POINT_SOURCE_ID = 'traffic-conflict-points';
const TRAFFIC_CONFLICT_POINT_LAYER_ID = 'traffic-conflict-points-circle';
const TRAFFIC_CONFLICT_LABEL_LAYER_ID = 'traffic-conflict-points-label';
const AIRLINE_LOGOS = Object.freeze({
  AMX: './assets/airline-logos/AMX.svg',
  AAL: './assets/airline-logos/AAL.svg',
  UAL: './assets/airline-logos/UAL.svg',
  DAL: './assets/airline-logos/DAL.svg',
  CMP: './assets/airline-logos/CMP.svg',
  VOI: './assets/airline-logos/VOI.svg',
  VIV: './assets/airline-logos/VIV.svg'
});

function setTrafficStatus(message, type = 'info') {
  const aircraftDetailsDiv = document.getElementById('aircraftDetails');
  if (!aircraftDetailsDiv) return;

  aircraftDetailsDiv.innerHTML = `<div class="traffic-status traffic-status-${type}">${message}</div>`;
}

function setTrafficRefreshNotice(message = '') {
  const notice = document.getElementById('trafficRefreshNotice');
  if (!notice) return;
  notice.textContent = message;
  notice.hidden = !message;
}

function setTrafficInfoHeading(aircraft = null) {
  const heading = document.getElementById('trafficInfoHeading');
  if (!heading) return;
  if (!aircraft) {
    heading.textContent = 'Traffic Info';
    return;
  }
  heading.innerHTML = `${getAirlineIdentityHtml(aircraft, 'traffic-heading-airline-logo')}<span>${escapeHtml(getAircraftName(aircraft))}</span>`;
}

function clearAircraftMarkers() {
  aircraftMarkers.forEach(marker => marker.remove());
  aircraftLabelMarkers.forEach(marker => marker.remove());
  aircraftMarkers = [];
  aircraftLabelMarkers = [];
  expandedAircraftPopup = null;
  clearTrafficConflictLines();
}

function getTrafficToggleButton() {
  return document.getElementById('startTrackingFlights');
}

function getUavSimulationButton() {
  return document.getElementById('simulateUav');
}

function isTrafficVisible() {
  return Boolean(trackingInterval || aircraftMarkers.length);
}

function setTrafficToggleState(isActive, isLoading = false) {
  const button = getTrafficToggleButton();
  if (!button) return;

  button.disabled = isLoading;
  button.setAttribute('aria-pressed', String(isActive));
  button.classList.toggle('is-active', isActive);
  button.classList.toggle('is-loading', isLoading);
  button.textContent = isLoading
    ? 'Loading...'
    : isActive
      ? 'Hide Web Traffic'
      : 'Show Web Traffic';
}

function setUavSimulationState(isActive) {
  const button = getUavSimulationButton();
  if (!button) return;

  button.setAttribute('aria-pressed', String(isActive));
  button.classList.toggle('is-active', isActive);
  button.textContent = isActive ? 'Stop UAV' : 'Sim UAV';
}

function stopTrafficTracking(message = 'Air traffic removed.') {
  trafficSession++;
  setTrafficRefreshNotice();
  if (trackingInterval) {
    clearInterval(trackingInterval);
    trackingInterval = null;
  }


  if (uavSimulationInterval) {
    clearInterval(uavSimulationInterval);
    uavSimulationInterval = null;
  }

  clearAircraftMarkers();
  selectedAircraft = null;
  setTrafficInfoHeading();
  setTrafficToggleState(false);
  setUavSimulationState(false);
  setTrafficStatus(message, 'info');
}

function getTrafficSearchCenter() {
  if (typeof currentLocation !== 'undefined' && currentLocation) {
    return { lat: currentLocation.lat, lon: currentLocation.lng, source: 'GPS' };
  }

  if (typeof mapboxMap !== 'undefined' && mapboxMap?.getCenter) {
    const center = mapboxMap.getCenter();
    return { lat: center.lat, lon: center.lng, source: 'map center' };
  }

  return { lat: 21, lon: -89.5, source: 'default' };
}

function hasValue(value) {
  return value !== undefined
    && value !== null
    && value !== ''
    && value !== 'Unknown'
    && value !== 'unknown';
}

function cleanText(value) {
  if (!hasValue(value)) return '';
  return String(value).trim();
}

function escapeHtml(value) {
  return cleanText(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function degToRad(degrees) {
  return degrees * Math.PI / 180;
}

function radToDeg(radians) {
  return radians * 180 / Math.PI;
}

function normalizeLongitude(degrees) {
  let result = (degrees + 180) % 360;
  if (result < 0) result += 360;
  return result - 180;
}

function distanceNm(pointA, pointB) {
  const lat1 = degToRad(pointA.lat);
  const lat2 = degToRad(pointB.lat);
  const dLat = degToRad(pointB.lat - pointA.lat);
  const dLon = degToRad(pointB.lon - pointA.lon);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  const centralAngle = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));

  return EARTH_RADIUS_NM * centralAngle;
}

function bearingDegrees(pointA, pointB) {
  const lat1 = degToRad(pointA.lat);
  const lat2 = degToRad(pointB.lat);
  const dLon = degToRad(pointB.lon - pointA.lon);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2)
    - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (radToDeg(Math.atan2(y, x)) + 360) % 360;
}

function pointAlongRoute(route, distanceTravelledNm) {
  let remainingNm = Math.max(0, distanceTravelledNm);

  for (let index = 0; index < route.length - 1; index += 1) {
    const from = route[index];
    const to = route[index + 1];
    const segmentNm = distanceNm(from, to);
    const track = bearingDegrees(from, to);

    if (remainingNm <= segmentNm) {
      return {
        ...projectPoint(from, track, remainingNm),
        track,
        segment: `${from.name} → ${to.name}`
      };
    }
    remainingNm -= segmentNm;
  }

  const destination = route[route.length - 1];
  const previous = route[route.length - 2];
  return {
    lat: destination.lat,
    lon: destination.lon,
    track: bearingDegrees(previous, destination),
    segment: destination.name
  };
}

function projectPoint(point, trackDeg, distanceNmValue) {
  const lat1 = degToRad(point.lat);
  const lon1 = degToRad(point.lon);
  const bearing = degToRad(trackDeg);
  const angularDistance = distanceNmValue / EARTH_RADIUS_NM;
  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinDistance = Math.sin(angularDistance);
  const cosDistance = Math.cos(angularDistance);
  const lat2 = Math.asin(sinLat1 * cosDistance + cosLat1 * sinDistance * Math.cos(bearing));
  const lon2 = lon1 + Math.atan2(
    Math.sin(bearing) * sinDistance * cosLat1,
    cosDistance - sinLat1 * Math.sin(lat2)
  );

  return {
    lat: radToDeg(lat2),
    lon: normalizeLongitude(radToDeg(lon2))
  };
}

function getAircraftName(aircraft) {
  return cleanText(aircraft.flight)
    || cleanText(aircraft.r)
    || cleanText(aircraft.hex)
    || 'Aircraft';
}

function getAirlineCode(aircraft) {
  const flight = cleanText(aircraft?.flight).toUpperCase().replace(/\s+/g, '');
  const registration = cleanText(aircraft?.r).toUpperCase().replace(/[\s-]+/g, '');
  const normalizedFlight = flight.replace(/-/g, '');

  // A registration used as the visible identifier is not an airline callsign.
  if (!flight || normalizedFlight === registration) return '';

  // Airline callsigns normally start with a three-letter ICAO designator and
  // contain a flight number. Requiring a digit avoids rendering badges for
  // registrations or other short textual identifiers.
  return flight.match(/^([A-Z]{3})(?=.*\d)/)?.[1] || '';
}

function getAirlineIdentityHtml(aircraft, logoClass = 'traffic-airline-logo') {
  const code = getAirlineCode(aircraft);
  const logoPath = AIRLINE_LOGOS[code];
  if (logoPath) {
    return `<img class="${logoClass}" src="${logoPath}" alt="${escapeHtml(code)} airline logo">`;
  }
  return code ? `<span class="traffic-airline-code" aria-label="Airline ICAO code ${escapeHtml(code)}">${escapeHtml(code)}</span>` : '';
}

function getAircraftWakeCategory(aircraft) {
  // ADS-B Exchange v2 documents category as emitter category, not WTC.
  // Only our controlled simulation currently defines an explicit WTC field.
  if (aircraft?.type !== 'simulation') return null;
  const wtc = cleanText(aircraft.wtc).toUpperCase();
  return /^[LMHJ]$/.test(wtc) ? wtc : null;
}

function getAircraftWakeSize(aircraft) {
  const wtc = getAircraftWakeCategory(aircraft);
  return wtc === 'J' ? 'H' : wtc;
}

function isAircraftOnGround(aircraft) {
  if (aircraft.on_ground === true) return true;

  return [aircraft.alt_baro, aircraft.alt_geom, aircraft.airground]
    .some(value => {
      if (typeof value !== 'string') return false;
      const normalized = value.trim().toLowerCase().replace(/[\s_-]/g, '');
      return normalized === 'ground' || normalized === 'gnd' || normalized === 'onground';
    });
}

function getAircraftAltitudeFt(aircraft) {
  if (Number.isFinite(aircraft.alt_baro)) return aircraft.alt_baro;
  if (Number.isFinite(aircraft.alt_geom)) return aircraft.alt_geom;
  return null;
}

function getAircraftNominalAltitudeFt(aircraft) {
  const altitudeFt = getAircraftAltitudeFt(aircraft);
  return Number.isFinite(altitudeFt)
    ? Math.round(altitudeFt / 100) * 100
    : null;
}

function getTrafficState(aircraft) {
  const altitudeFt = getAircraftNominalAltitudeFt(aircraft);
  const groundSpeedKt = Number(aircraft.gs);

  if (isAircraftOnGround(aircraft) ||
      !Number.isFinite(aircraft.lat) ||
      !Number.isFinite(aircraft.lon) ||
      !Number.isFinite(altitudeFt) ||
      !Number.isFinite(groundSpeedKt) ||
      !Number.isFinite(aircraft.track) ||
      groundSpeedKt <= 0) {
    return null;
  }

  return {
    aircraft,
    lat: aircraft.lat,
    lon: aircraft.lon,
    altitudeFt,
    groundSpeedKt,
    trackDeg: aircraft.track
  };
}

function projectTrafficState(state, timeSec) {
  const distanceAheadNm = state.groundSpeedKt * timeSec / 3600;
  return projectPoint(
    { lat: state.lat, lon: state.lon },
    state.trackDeg,
    distanceAheadNm
  );
}

function getMidpoint(pointA, pointB) {
  return {
    lat: (pointA.lat + pointB.lat) / 2,
    lon: (pointA.lon + pointB.lon) / 2
  };
}

function formatUtcTimeFromNow(offsetSec) {
  const date = new Date(Date.now() + offsetSec * 1000);
  return `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}:${String(date.getUTCSeconds()).padStart(2, '0')}Z`;
}

function getConflictProjectionFeatures(conflicts) {
  const features = [];

  conflicts.forEach((conflict, index) => {
    [conflict.aircraftA, conflict.aircraftB].forEach(aircraft => {
      const state = getTrafficState(aircraft);
      if (!state) return;

      const projectionTimeSec = TRAFFIC_CONFLICT_LOOKAHEAD_SEC;
      const lossStartSec = Math.max(0, Math.min(conflict.lossStartSec, projectionTimeSec));
      const lossEndSec = Math.max(lossStartSec, Math.min(conflict.lossEndSec, projectionTimeSec));
      const lossStartPoint = projectTrafficState(state, lossStartSec);
      const lossEndPoint = projectTrafficState(state, lossEndSec);
      const projectedPoint = projectTrafficState(state, projectionTimeSec);

      if (lossStartSec > 0) {
        features.push({
          type: 'Feature',
          properties: {
            featureType: 'trajectory-safe',
            conflictIndex: index,
            callsign: getAircraftName(aircraft)
          },
          geometry: {
            type: 'LineString',
            coordinates: [
              [state.lon, state.lat],
              [lossStartPoint.lon, lossStartPoint.lat]
            ]
          }
        });
      }

      if (lossEndSec > lossStartSec) {
        features.push({
          type: 'Feature',
          properties: {
            featureType: 'trajectory-conflict',
            conflictIndex: index,
            callsign: getAircraftName(aircraft)
          },
          geometry: {
            type: 'LineString',
            coordinates: [
              [lossStartPoint.lon, lossStartPoint.lat],
              [lossEndPoint.lon, lossEndPoint.lat]
            ]
          }
        });
      }

      if (lossEndSec < projectionTimeSec) {
        features.push({
          type: 'Feature',
          properties: {
            featureType: 'trajectory-safe',
            conflictIndex: index,
            callsign: getAircraftName(aircraft)
          },
          geometry: {
            type: 'LineString',
            coordinates: [
              [lossEndPoint.lon, lossEndPoint.lat],
              [projectedPoint.lon, projectedPoint.lat]
            ]
          }
        });
      }
    });

    if (Number.isFinite(conflict.cpaLatA) &&
        Number.isFinite(conflict.cpaLonA) &&
        Number.isFinite(conflict.cpaLatB) &&
        Number.isFinite(conflict.cpaLonB)) {
      features.push({
        type: 'Feature',
        properties: {
          featureType: 'separation',
          conflictIndex: index
        },
        geometry: {
          type: 'LineString',
          coordinates: [
            [conflict.cpaLonA, conflict.cpaLatA],
            [conflict.cpaLonB, conflict.cpaLatB]
          ]
        }
      });
    }
  });

  return features;
}

function getConflictPointFeatures(conflicts) {
  const features = [];

  conflicts.forEach((conflict, index) => {
    if (!Number.isFinite(conflict.convergenceLat) ||
        !Number.isFinite(conflict.convergenceLon) ||
        !Number.isFinite(conflict.cpaLatA) ||
        !Number.isFinite(conflict.cpaLonA) ||
        !Number.isFinite(conflict.cpaLatB) ||
        !Number.isFinite(conflict.cpaLonB)) {
      return;
    }

    [
      { lat: conflict.cpaLatA, lon: conflict.cpaLonA },
      { lat: conflict.cpaLatB, lon: conflict.cpaLonB }
    ].forEach(point => {
      features.push({
        type: 'Feature',
        properties: {
          featureType: 'position',
          conflictIndex: index
        },
        geometry: {
          type: 'Point',
          coordinates: [point.lon, point.lat]
        }
      });
    });

    features.push({
      type: 'Feature',
      properties: {
        featureType: 'label',
        conflictIndex: index,
        label: `CPA ${formatUtcTimeFromNow(conflict.timeSec)} / ${conflict.horizontalSepNm.toFixed(1)} NM`,
        detail: `${Math.round(conflict.timeSec)}s`
      },
      geometry: {
        type: 'Point',
        coordinates: [conflict.convergenceLon, conflict.convergenceLat]
      }
    });
  });

  return features;
}

function getEmptyFeatureCollection() {
  return {
    type: 'FeatureCollection',
    features: []
  };
}

function clearTrafficConflictLines() {
  if (typeof mapboxMap === 'undefined' || !mapboxMap?.getSource) return;

  try {
    [TRAFFIC_CONFLICT_SOURCE_ID, TRAFFIC_CONFLICT_POINT_SOURCE_ID].forEach(sourceId => {
      const source = mapboxMap.getSource(sourceId);
      if (source?.setData) {
        source.setData(getEmptyFeatureCollection());
      }
    });
  } catch (error) {
    console.warn('Unable to clear traffic conflict lines.', error);
  }
}

function updateTrafficConflictLines(conflicts, retryCount = 0) {
  if (typeof mapboxMap === 'undefined' || !mapboxMap?.getSource || !mapboxMap?.addSource) {
    if (retryCount < 12) {
      setTimeout(() => updateTrafficConflictLines(conflicts, retryCount + 1), 250);
    }
    return;
  }

  const data = {
    type: 'FeatureCollection',
    features: getConflictProjectionFeatures(conflicts)
  };
  const pointData = {
    type: 'FeatureCollection',
    features: getConflictPointFeatures(conflicts)
  };

  try {
    if (mapboxMap.getSource(TRAFFIC_CONFLICT_SOURCE_ID)) {
      mapboxMap.getSource(TRAFFIC_CONFLICT_SOURCE_ID).setData(data);
    } else {
      mapboxMap.addSource(TRAFFIC_CONFLICT_SOURCE_ID, {
        type: 'geojson',
        data
      });
    }

    if (mapboxMap.getSource(TRAFFIC_CONFLICT_POINT_SOURCE_ID)) {
      mapboxMap.getSource(TRAFFIC_CONFLICT_POINT_SOURCE_ID).setData(pointData);
    } else {
      mapboxMap.addSource(TRAFFIC_CONFLICT_POINT_SOURCE_ID, {
        type: 'geojson',
        data: pointData
      });
    }

    if (!mapboxMap.getLayer(TRAFFIC_CONFLICT_LAYER_ID)) {
      mapboxMap.addLayer({
        id: TRAFFIC_CONFLICT_LAYER_ID,
        type: 'line',
        source: TRAFFIC_CONFLICT_SOURCE_ID,
        filter: ['==', ['get', 'featureType'], 'trajectory-safe'],
        paint: {
          'line-color': '#f59e0b',
          'line-width': 3,
          'line-opacity': 0.9,
          'line-dasharray': [1.5, 1]
        }
      });
    }

    if (!mapboxMap.getLayer(TRAFFIC_CONFLICT_LOSS_LAYER_ID)) {
      mapboxMap.addLayer({
        id: TRAFFIC_CONFLICT_LOSS_LAYER_ID,
        type: 'line',
        source: TRAFFIC_CONFLICT_SOURCE_ID,
        filter: ['==', ['get', 'featureType'], 'trajectory-conflict'],
        paint: {
          'line-color': '#dc2626',
          'line-width': 4,
          'line-opacity': 1,
          'line-dasharray': [1.5, 1]
        }
      });
    }

    if (!mapboxMap.getLayer(TRAFFIC_CONFLICT_SEPARATION_LAYER_ID)) {
      mapboxMap.addLayer({
        id: TRAFFIC_CONFLICT_SEPARATION_LAYER_ID,
        type: 'line',
        source: TRAFFIC_CONFLICT_SOURCE_ID,
        filter: ['==', ['get', 'featureType'], 'separation'],
        paint: {
          'line-color': '#facc15',
          'line-width': 3,
          'line-opacity': 1
        }
      });
    }

    if (!mapboxMap.getLayer(TRAFFIC_CONFLICT_POINT_LAYER_ID)) {
      mapboxMap.addLayer({
        id: TRAFFIC_CONFLICT_POINT_LAYER_ID,
        type: 'circle',
        source: TRAFFIC_CONFLICT_POINT_SOURCE_ID,
        filter: ['==', ['get', 'featureType'], 'position'],
        paint: {
          'circle-radius': 6,
          'circle-color': '#facc15',
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2
        }
      });
    }

    if (!mapboxMap.getLayer(TRAFFIC_CONFLICT_LABEL_LAYER_ID)) {
      mapboxMap.addLayer({
        id: TRAFFIC_CONFLICT_LABEL_LAYER_ID,
        type: 'symbol',
        source: TRAFFIC_CONFLICT_POINT_SOURCE_ID,
        filter: ['==', ['get', 'featureType'], 'label'],
        layout: {
          'text-field': ['get', 'label'],
          'text-size': 13,
          'text-offset': [0, 1.4],
          'text-anchor': 'top',
          'text-allow-overlap': true
        },
        paint: {
          'text-color': '#ffffff',
          'text-halo-color': '#7f1d1d',
          'text-halo-width': 4,
          'text-halo-blur': 0.5
        }
      });
    }
  } catch (error) {
    if (retryCount < 12) {
      setTimeout(() => updateTrafficConflictLines(conflicts, retryCount + 1), 250);
      return;
    }

    console.warn('Unable to draw traffic conflict lines.', error);
  }
}

function refineSeparationCrossing(stateA, stateB, startSec, endSec, enteringConflict) {
  let lowSec = startSec;
  let highSec = endSec;

  for (let iteration = 0; iteration < 12; iteration += 1) {
    const midSec = (lowSec + highSec) / 2;
    const separationNm = distanceNm(
      projectTrafficState(stateA, midSec),
      projectTrafficState(stateB, midSec)
    );
    const isConflict = separationNm < TRAFFIC_CONFLICT_HORIZONTAL_NM;

    if (enteringConflict ? isConflict : !isConflict) {
      highSec = midSec;
    } else {
      lowSec = midSec;
    }
  }

  return (lowSec + highSec) / 2;
}

function findPairConflict(stateA, stateB) {
  const verticalSepFt = Math.abs(stateA.altitudeFt - stateB.altitudeFt);
  if (verticalSepFt >= TRAFFIC_CONFLICT_VERTICAL_FT) return null;

  const currentSepNm = distanceNm(stateA, stateB);
  let minSepNm = currentSepNm;
  let minTimeSec = 0;
  let minPointA = stateA;
  let minPointB = stateB;
  let wasInConflict = currentSepNm < TRAFFIC_CONFLICT_HORIZONTAL_NM;
  let lossStartSec = wasInConflict ? 0 : null;
  let lossEndSec = null;

  for (let timeSec = TRAFFIC_CONFLICT_STEP_SEC; timeSec <= TRAFFIC_CONFLICT_LOOKAHEAD_SEC; timeSec += TRAFFIC_CONFLICT_STEP_SEC) {
    const projectedA = projectTrafficState(stateA, timeSec);
    const projectedB = projectTrafficState(stateB, timeSec);
    const horizontalSepNm = distanceNm(projectedA, projectedB);
    const isInConflict = horizontalSepNm < TRAFFIC_CONFLICT_HORIZONTAL_NM;

    if (horizontalSepNm < minSepNm) {
      minSepNm = horizontalSepNm;
      minTimeSec = timeSec;
      minPointA = projectedA;
      minPointB = projectedB;
    }

    if (!wasInConflict && isInConflict && lossStartSec === null) {
      lossStartSec = refineSeparationCrossing(
        stateA,
        stateB,
        timeSec - TRAFFIC_CONFLICT_STEP_SEC,
        timeSec,
        true
      );
    } else if (wasInConflict && !isInConflict && lossEndSec === null) {
      lossEndSec = refineSeparationCrossing(
        stateA,
        stateB,
        timeSec - TRAFFIC_CONFLICT_STEP_SEC,
        timeSec,
        false
      );
    }

    wasInConflict = isInConflict;
  }

  if (lossStartSec === null || minSepNm >= TRAFFIC_CONFLICT_HORIZONTAL_NM) return null;
  if (lossEndSec === null) lossEndSec = TRAFFIC_CONFLICT_LOOKAHEAD_SEC;
  const convergencePoint = getMidpoint(minPointA, minPointB);

  return {
    aircraftA: stateA.aircraft,
    aircraftB: stateB.aircraft,
    timeSec: minTimeSec,
    horizontalSepNm: minSepNm,
    verticalSepFt,
    lossStartSec,
    lossEndSec,
    cpaLatA: minPointA.lat,
    cpaLonA: minPointA.lon,
    cpaLatB: minPointB.lat,
    cpaLonB: minPointB.lon,
    convergenceLat: convergencePoint.lat,
    convergenceLon: convergencePoint.lon
  };
}

function detectTrafficConflicts(aircraftData) {
  const states = aircraftData
    .map(getTrafficState)
    .filter(Boolean);
  const conflicts = [];

  for (let i = 0; i < states.length - 1; i += 1) {
    for (let j = i + 1; j < states.length; j += 1) {
      const conflict = findPairConflict(states[i], states[j]);
      if (conflict) conflicts.push(conflict);
    }
  }

  return conflicts.sort((a, b) => a.timeSec - b.timeSec || a.horizontalSepNm - b.horizontalSepNm);
}

function createConflictLookup(conflicts) {
  const lookup = new WeakMap();

  conflicts.forEach(conflict => {
    [conflict.aircraftA, conflict.aircraftB].forEach(aircraft => {
      const aircraftConflicts = lookup.get(aircraft) || [];
      aircraftConflicts.push(conflict);
      lookup.set(aircraft, aircraftConflicts);
    });
  });

  return lookup;
}

function getConflictOtherAircraft(conflict, aircraft) {
  return conflict.aircraftA === aircraft ? conflict.aircraftB : conflict.aircraftA;
}

function getAircraftConflictSummary(aircraft, conflicts) {
  if (!conflicts?.length) return '';

  const nearest = conflicts[0];
  const otherAircraft = getConflictOtherAircraft(nearest, aircraft);
  return `Conflict with ${escapeHtml(getAircraftName(otherAircraft))}: ${nearest.horizontalSepNm.toFixed(1)} NM / ${nearest.verticalSepFt.toFixed(0)} ft in ${Math.round(nearest.timeSec)}s`;
}

function getConflictListHtml(conflicts, trafficStatus = null) {
  if (trafficStatus?.type === 'solved' && !conflicts.length) {
    return `
      <div class="traffic-conflict-panel traffic-conflict-panel-solved">
        <strong>Conflict solved</strong>
        <span>${escapeHtml(trafficStatus.message)}</span>
      </div>
    `;
  }

  if (!conflicts.length) {
    return `
      <div class="traffic-conflict-panel traffic-conflict-panel-clear">
        <strong>No conflicts detected</strong>
      </div>
    `;
  }

  const items = conflicts.slice(0, 6).map(conflict => {
    const aircraftA = escapeHtml(getAircraftName(conflict.aircraftA));
    const aircraftB = escapeHtml(getAircraftName(conflict.aircraftB));
    const conflictTime = formatUtcTimeFromNow(conflict.timeSec);
    const convergencePoint = Number.isFinite(conflict.convergenceLat) && Number.isFinite(conflict.convergenceLon)
      ? `${conflict.convergenceLat.toFixed(3)}, ${conflict.convergenceLon.toFixed(3)}`
      : 'N/A';

    return `
      <li>
        <strong>${aircraftA} / ${aircraftB}</strong>
        <span>CPA ${Math.round(conflict.timeSec)}s / ${conflictTime} - ${convergencePoint} - ${conflict.horizontalSepNm.toFixed(1)} NM - ${conflict.verticalSepFt.toFixed(0)} ft</span>
      </li>
    `;
  }).join('');

  return `
    <div class="traffic-conflict-panel">
      <strong>${conflicts.length} possible conflict${conflicts.length === 1 ? '' : 's'}</strong>
      <ol class="traffic-conflict-list">${items}</ol>
    </div>
  `;
}

function getTrafficMetaHtml(aircraftCount, refreshMs = TRAFFIC_REFRESH_MS) {
  return `
    <div class="traffic-criteria-panel">
      Sep criteria: vertical ${TRAFFIC_CONFLICT_VERTICAL_FT} ft, horizontal ${TRAFFIC_CONFLICT_HORIZONTAL_NM} NM for converging headings
    </div>
    <div class="traffic-meta-panel">
      <span>${aircraftCount} aircraft displayed</span>
      <span>Updates every ${refreshMs / 1000}s</span>
    </div>
  `;
}

function getAircraftLabel(aircraft) {
  const flight = getAircraftName(aircraft);
  const altitude = isAircraftOnGround(aircraft)
    ? 'GND'
    : aircraft.alt_baro
      ? `F${String(Math.round(aircraft.alt_baro / 100)).padStart(3, '0')}`
      : '';
  const speed = aircraft.gs ? `N${Math.floor(aircraft.gs)}` : '';

  return [flight, altitude, speed].filter(Boolean).join(' ');
}

function isTestAircraft(aircraft) {
  return cleanText(aircraft.t) === 'SIM' || getAircraftName(aircraft).startsWith('TEST');
}

function isUavSimulation(aircraft) {
  return aircraft?.simulationKind === 'uav';
}

function getAircraftPopupHtml(aircraft) {
  const flight = getAircraftName(aircraft);
  const type = cleanText(aircraft.t);
  const distance = Number.isFinite(aircraft.dst) ? `${Math.floor(aircraft.dst)} NM` : '';
  const altitude = isAircraftOnGround(aircraft)
    ? 'GND'
    : aircraft.alt_baro
      ? `F${String(Math.round(aircraft.alt_baro / 100)).padStart(3, '0')}`
      : '';
  const speed = aircraft.gs ? `${Math.floor(aircraft.gs)} kt` : '';
  const heading = Number.isFinite(aircraft.track)
    ? `TRK ${String(aircraft.track.toFixed(0)).padStart(3, '0')}`
    : '';
  const conflictLine = getAircraftConflictSummary(aircraft, aircraft._trafficConflicts);
  const performanceLine = [altitude, speed].filter(Boolean).join(' / ');
  const navLine = [heading, distance].filter(Boolean).join(' / ');
  const simulationRoute = cleanText(aircraft.routeSegment);

  return `
    <div class="aircraft-popup">
      <strong class="aircraft-popup-identity">${getAirlineIdentityHtml(aircraft)}<span>${escapeHtml(flight)}</span></strong>
      ${type ? `<span>${type}</span>` : ''}
      ${performanceLine ? `<span>${performanceLine}</span>` : ''}
      ${navLine ? `<span>${navLine}</span>` : ''}
      ${simulationRoute ? `<span>${escapeHtml(simulationRoute)}</span>` : ''}
      ${conflictLine ? `<span class="aircraft-popup-warning">${conflictLine}</span>` : ''}
    </div>
  `;
}

function formatTrafficNumber(value, decimals = 0, suffix = '') {
  if (!hasValue(value)) return '';
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return '';
  return `${numericValue.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  })}${suffix}`;
}

function formatTrafficAltitude(value) {
  if (!hasValue(value)) return '';
  if (typeof value === 'string' && /ground|gnd/i.test(value)) return 'GND';
  return formatTrafficNumber(value, 0, ' ft');
}

function formatTrafficRate(value) {
  if (!hasValue(value)) return '';
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return '';
  const trend = numericValue > 50 ? ' ↑' : numericValue < -50 ? ' ↓' : ' —';
  const sign = numericValue > 0 ? '+' : '';
  return `${sign}${formatTrafficNumber(numericValue, 0, ' ft/min')}${trend}`;
}

function formatTrafficHeading(value) {
  if (!hasValue(value)) return '';
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return '';
  return `${String(Math.round(numericValue)).padStart(3, '0')}°`;
}

function trafficDetailItem(label, value, className = '') {
  if (!hasValue(value)) return '';
  return `<div${className ? ` class="${className}"` : ''}><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`;
}

function trafficDetailSection(title, items, openSections = new Set()) {
  const content = items.filter(Boolean).join('');
  if (!content) return '';
  return `<details class="traffic-detail-section" data-section="${escapeHtml(title)}"${openSections.has(title) ? ' open' : ''}><summary>${escapeHtml(title)}</summary><div class="aircraft-detail-grid">${content}</div></details>`;
}

function aircraftTypeWakeItems(type) {
  const labels = { L: 'L (Light)', M: 'M (Medium)', H: 'H (Heavy)', J: 'J (Super)' };
  if (!Object.hasOwn(labels, type.wtcByType) || !type.sourceLabel ||
      typeof type.source !== 'string' || !type.source.startsWith('https://')) return [];
  return [
    trafficDetailItem('WTC BY TYPE', labels[type.wtcByType]),
    `<div><span>WTC REFERENCE</span><strong><a href="${escapeHtml(type.source)}" target="_blank" rel="noopener noreferrer">${escapeHtml(type.sourceLabel)}</a></strong></div>`
  ];
}

let aircraftTypes = new Map();
let aircraftTypeCatalogLoad;

function loadAircraftTypeCatalog() {
  aircraftTypeCatalogLoad ??= (async () => {
    try {
      const response = await fetch(new URL('./data/aircraft-types.json', document.baseURI));
      if (!response.ok) return;
      const entries = await response.json();
      if (!Array.isArray(entries)) return;
      aircraftTypes = new Map(entries
        .filter(entry => typeof entry?.designator === 'string' &&
          typeof entry.manufacturer === 'string' && entry.manufacturer.trim() &&
          typeof entry.model === 'string' && entry.model.trim())
        .map(entry => [entry.designator.trim().toUpperCase(), entry]));
    } catch {
      return; // The incoming code remains usable without the catalog.
    }
    if (selectedAircraft) updateAircraftDetails(selectedAircraft);
  })();
  return aircraftTypeCatalogLoad;
}

function updateAircraftDetails(aircraft) {
  const sameAircraft = !!selectedAircraft && cleanText(selectedAircraft.hex) === cleanText(aircraft.hex);
  selectedAircraft = aircraft;
  setTrafficInfoHeading(aircraft);

  const aircraftDetailsDiv = document.getElementById('aircraftDetails');
  if (!aircraftDetailsDiv) return;
  const previousSections = sameAircraft
    ? Array.from(aircraftDetailsDiv.querySelectorAll('details[data-section]'))
    : [];
  const openSections = new Set(previousSections.filter(node => node.open).map(node => node.dataset.section));
  for (const section of ['Identification', 'Aircraft profile']) {
    if (!previousSections.some(node => node.dataset.section === section)) openSections.add(section);
  }
  const typeCode = cleanText(aircraft.t);
  const profile = aircraftTypes.get(typeCode.toUpperCase());
  const model = profile ? `${profile.displayName || profile.manufacturer + ' ' + profile.model} (${typeCode.toUpperCase()})` : typeCode || 'Unknown aircraft type';

  const navModes = Array.isArray(aircraft.nav_modes)
    ? aircraft.nav_modes.map(mode => cleanText(mode).toUpperCase()).filter(Boolean).join(' · ')
    : '';
  const emergency = cleanText(aircraft.emergency);
  const emergencyActive = emergency && emergency.toLowerCase() !== 'none';
  const wind = Number.isFinite(aircraft.wd) && Number.isFinite(aircraft.ws)
    ? `${formatTrafficHeading(aircraft.wd)} / ${formatTrafficNumber(aircraft.ws, 0, ' kt')}`
    : '';
  const freshness = Number.isFinite(aircraft.seen_pos)
    ? `${formatTrafficNumber(aircraft.seen_pos, 1, ' s ago')}`
    : '';

  const baroAltitude = isAircraftOnGround(aircraft) ? 'GND' : formatTrafficAltitude(aircraft.alt_baro);
  const groundSpeed = formatTrafficNumber(aircraft.gs, 0, ' kt');
  const track = formatTrafficHeading(aircraft.track);
  const summary = [
    trafficDetailItem('BARO ALT', baroAltitude || '—'),
    trafficDetailItem('GROUND SPEED', groundSpeed || '—'),
    trafficDetailItem('TRACK', track || '—'),
    trafficDetailItem('POSITION AGE', freshness || '—')
  ].join('');

  const identification = trafficDetailSection('Identification', [
    trafficDetailItem('CALLSIGN', cleanText(aircraft.flight) || getAircraftName(aircraft)),
    trafficDetailItem('ICAO TYPE DESIGNATOR', aircraft.t),
    trafficDetailItem('REGISTRATION', cleanText(aircraft.r)),
    trafficDetailItem('ADS-B CATEGORY', cleanText(aircraft.category)),
    trafficDetailItem('WTC', getAircraftWakeCategory(aircraft) ?? 'UNK'),
    trafficDetailItem('SQUAWK', cleanText(aircraft.squawk)),
    trafficDetailItem('ICAO HEX', cleanText(aircraft.hex)),
    trafficDetailItem('SOURCE', cleanText(aircraft.type))
  ], openSections);
  const aircraftProfile = profile ? trafficDetailSection('Aircraft profile', [
    trafficDetailItem('MANUFACTURER', profile.manufacturer),
    trafficDetailItem('MODEL', profile.model),
    ...aircraftTypeWakeItems(profile)
  ], openSections) : '';

  const position = trafficDetailSection('Position and movement', [
    trafficDetailItem('LATITUDE', formatTrafficNumber(aircraft.lat, 5, '°')),
    trafficDetailItem('LONGITUDE', formatTrafficNumber(aircraft.lon, 5, '°')),
    trafficDetailItem('GEOMETRIC ALT', formatTrafficAltitude(aircraft.alt_geom)),
    trafficDetailItem('MESSAGE AGE', formatTrafficNumber(aircraft.seen, 1, ' s ago')),
    trafficDetailItem('IAS', formatTrafficNumber(aircraft.ias, 0, ' kt')),
    trafficDetailItem('TAS', formatTrafficNumber(aircraft.tas, 0, ' kt')),
    trafficDetailItem('MACH', formatTrafficNumber(aircraft.mach, 2)),
    trafficDetailItem('MAG HEADING', formatTrafficHeading(aircraft.mag_heading)),
    trafficDetailItem('TRUE HEADING', formatTrafficHeading(aircraft.true_heading)),
    trafficDetailItem('BARO RATE', formatTrafficRate(aircraft.baro_rate)),
    trafficDetailItem('GEOMETRIC RATE', formatTrafficRate(aircraft.geom_rate)),
    trafficDetailItem('ROLL', formatTrafficNumber(aircraft.roll, 1, '°'))
  ], openSections);
  const navigation = trafficDetailSection('Selected navigation', [
    trafficDetailItem('MCP ALTITUDE', formatTrafficAltitude(aircraft.nav_altitude_mcp)),
    trafficDetailItem('FMS ALTITUDE', formatTrafficAltitude(aircraft.nav_altitude_fms)),
    trafficDetailItem('SELECTED HEADING', formatTrafficHeading(aircraft.nav_heading)),
    trafficDetailItem('QNH', formatTrafficNumber(aircraft.nav_qnh, 1, ' hPa')),
    trafficDetailItem('SIM ROUTE', cleanText(aircraft.routeSegment)),
    trafficDetailItem('MODES', navModes)
  ], openSections);
  const status = trafficDetailSection('Status and atmosphere', [
    trafficDetailItem('EMERGENCY', emergency || 'None', emergencyActive ? 'traffic-detail-alert' : ''),
    trafficDetailItem('WIND', wind),
    trafficDetailItem('OAT', formatTrafficNumber(aircraft.oat, 0, ' °C')),
    trafficDetailItem('TAT', formatTrafficNumber(aircraft.tat, 0, ' °C'))
  ], openSections);
  const quality = trafficDetailSection('Data quality', [
    trafficDetailItem('NIC', formatTrafficNumber(aircraft.nic)),
    trafficDetailItem('RC', formatTrafficNumber(aircraft.rc, 0, ' m')),
    trafficDetailItem('NAC P', formatTrafficNumber(aircraft.nac_p)),
    trafficDetailItem('NAC V', formatTrafficNumber(aircraft.nac_v)),
    trafficDetailItem('SIL', formatTrafficNumber(aircraft.sil)),
    trafficDetailItem('GVA', formatTrafficNumber(aircraft.gva)),
    trafficDetailItem('SDA', formatTrafficNumber(aircraft.sda)),
    trafficDetailItem('ADS-B VERSION', formatTrafficNumber(aircraft.version)),
    trafficDetailItem('RSSI', formatTrafficNumber(aircraft.rssi, 1, ' dBFS')),
    trafficDetailItem('MESSAGES', formatTrafficNumber(aircraft.messages))
  ], openSections);

  aircraftDetailsDiv.innerHTML = `
    <div class="traffic-aircraft-details">
      <header class="traffic-flight-header">
        <h3>${getAirlineIdentityHtml(aircraft, 'traffic-heading-airline-logo')}<span>${escapeHtml(getAircraftName(aircraft))}</span></h3>
        <p>${escapeHtml(model)}</p>
      </header>
      ${emergencyActive ? `<div class="traffic-status traffic-status-error">Emergency: ${escapeHtml(emergency)}</div>` : ''}
      <div class="aircraft-detail-grid traffic-flight-summary">${summary}</div>
      ${identification}${aircraftProfile}${position}${navigation}${status}${quality}
    </div>
  `;
}

function clearSelectedAircraftSelection() {
  if (!selectedAircraft && !expandedAircraftPopup) return;

  selectedAircraft = null;
  setTrafficInfoHeading();
  if (expandedAircraftPopup) {
    const popup = expandedAircraftPopup;
    expandedAircraftPopup = null;
    popup.remove();
  }

  const aircraftDetailsDiv = document.getElementById('aircraftDetails');
  aircraftDetailsDiv?.replaceChildren();
}

function registerTrafficMapDeselection() {
  if (typeof mapboxMap === 'undefined' || !mapboxMap?.on) return;

  mapboxMap.on('click', (event) => {
    if (!selectedAircraft && !expandedAircraftPopup) return;
    const target = event?.originalEvent?.target;
    if (target instanceof Element && target.closest('.aircraft-marker, .aircraft-callsign-label, .aircraft-mapbox-popup')) {
      return;
    }
    clearSelectedAircraftSelection();
  });
}

function addAircraftMarkers(aircraftData, refreshMs = TRAFFIC_REFRESH_MS, trafficStatus = null) {
  const selectedHex = cleanText(selectedAircraft?.hex);
  clearAircraftMarkers();

  const conflicts = detectTrafficConflicts(aircraftData);
  const conflictLookup = createConflictLookup(conflicts);
  updateTrafficConflictLines(conflicts);

  aircraftData
    .filter(aircraft => Number.isFinite(aircraft.lat) && Number.isFinite(aircraft.lon))
    .forEach(aircraft => {
      aircraft._trafficConflicts = conflictLookup.get(aircraft) || [];
      const markerElement = document.createElement('div');
      markerElement.className = 'aircraft-marker';
      const wakeSize = getAircraftWakeSize(aircraft);
      markerElement.classList.add(`aircraft-marker-size-${wakeSize?.toLowerCase() ?? 'neutral'}`);
      markerElement.classList.toggle('aircraft-marker-conflict', aircraft._trafficConflicts.length > 0);
      markerElement.classList.toggle('aircraft-marker-test', isTestAircraft(aircraft));
      markerElement.classList.toggle('aircraft-marker-uav', isUavSimulation(aircraft));
      markerElement.classList.toggle('aircraft-marker-ground', isAircraftOnGround(aircraft));
      markerElement.setAttribute('role', 'button');
      markerElement.setAttribute('tabindex', '0');
      markerElement.setAttribute('aria-label', getAircraftLabel(aircraft));
      markerElement.setAttribute('aria-expanded', 'false');
      markerElement.innerHTML = isUavSimulation(aircraft)
        ? `<svg class="uav-map-icon" viewBox="0 0 32 24" aria-hidden="true"><path d="M16 1.2 14.7 8.5 1 11.5v2.2l13.3-1.5-.4 5.4-3.6 2.1.7 1.4 5-1.5 5 1.5.7-1.4-3.6-2.1-.4-5.4L31 13.7v-2.2L17.3 8.5 16 1.2Z"/><path d="m13.8 17.2-3.6 3.5 1.3.8 4.5-1.9 4.5 1.9 1.3-.8-3.6-3.5Z"/></svg>`
        : `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a2 2 0 0 0-2 2v5L2 14v2l8-2.5V19l-2 1.5V22l4-1 4 1v-1.5L14 19v-5.5l8 2.5v-2l-8-5V4a2 2 0 0 0-2-2Z"/></svg>`;

      const popup = new mapboxgl.Popup({
        className: 'aircraft-mapbox-popup',
        closeButton: false,
        offset: 16
      }).setHTML(getAircraftPopupHtml(aircraft));

      const marker = new mapboxgl.Marker(markerElement, {
        pitchAlignment: 'map',
        rotationAlignment: 'map'
      })
        .setLngLat([aircraft.lon, aircraft.lat])
        .setPopup(popup)
        .setRotation(Number.isFinite(aircraft.track) ? aircraft.track : 0)
        .addTo(mapboxMap);

      const labelElement = document.createElement('span');
      labelElement.className = 'aircraft-callsign-label';
      labelElement.classList.toggle('aircraft-callsign-conflict', aircraft._trafficConflicts.length > 0);
      labelElement.classList.toggle('aircraft-callsign-test', isTestAircraft(aircraft));
      labelElement.classList.toggle('aircraft-callsign-uav', isUavSimulation(aircraft));
      labelElement.classList.toggle('aircraft-callsign-ground', isAircraftOnGround(aircraft));
      labelElement.innerHTML = `${getAirlineIdentityHtml(aircraft)}<span>${escapeHtml(getAircraftName(aircraft))}</span>`;
      labelElement.setAttribute('role', 'button');
      labelElement.setAttribute('tabindex', '0');
      labelElement.setAttribute('aria-expanded', 'false');

      const labelMarker = new mapboxgl.Marker(labelElement, {
        anchor: 'bottom',
        offset: [0, -14],
        pitchAlignment: 'viewport',
        rotationAlignment: 'viewport'
      })
        .setLngLat([aircraft.lon, aircraft.lat])
        .addTo(mapboxMap);

      aircraftLabelMarkers.push(labelMarker);

      let lastMarkerActivation = 0;
      const activateMarker = (event) => {
        const now = Date.now();
        if (now - lastMarkerActivation < 250) return;
        lastMarkerActivation = now;

        event.preventDefault();
        event.stopPropagation();
        updateAircraftDetails(aircraft);
        if (expandedAircraftPopup && expandedAircraftPopup !== popup) {
          expandedAircraftPopup.remove();
        }
        marker.togglePopup();
      };

      popup.on('open', () => {
        expandedAircraftPopup = popup;
        markerElement.classList.add('is-expanded');
        labelElement.classList.add('is-expanded');
        markerElement.setAttribute('aria-expanded', 'true');
        labelElement.setAttribute('aria-expanded', 'true');
      });
      popup.on('close', () => {
        if (expandedAircraftPopup === popup) expandedAircraftPopup = null;
        markerElement.classList.remove('is-expanded');
        labelElement.classList.remove('is-expanded');
        markerElement.setAttribute('aria-expanded', 'false');
        labelElement.setAttribute('aria-expanded', 'false');
      });

      markerElement.addEventListener('pointerdown', activateMarker);
      markerElement.addEventListener('click', activateMarker);
      markerElement.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          activateMarker(event);
        }
      });
      labelElement.addEventListener('pointerdown', activateMarker);
      labelElement.addEventListener('click', activateMarker);
      labelElement.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') activateMarker(event);
      });

      aircraftMarkers.push(marker);
    });

  const aircraftDetailsDiv = document.getElementById('aircraftDetails');
  if (aircraftDetailsDiv) {
    const refreshedSelection = selectedHex
      ? aircraftData.find(aircraft => cleanText(aircraft.hex) === selectedHex)
      : null;
    if (refreshedSelection) {
      updateAircraftDetails(refreshedSelection);
    } else {
      selectedAircraft = null;
      setTrafficInfoHeading();
      aircraftDetailsDiv.innerHTML = `
        ${getConflictListHtml(conflicts, trafficStatus)}
        ${getTrafficMetaHtml(aircraftMarkers.length, refreshMs)}
      `;
    }
  }
}

function createBayraktarSimulation(elapsedSec = 0) {
  const speedKt = 72;
  const distanceFlownNm = speedKt * elapsedSec / 3600;
  const position = pointAlongRoute(UAV_SIM_ROUTE, distanceFlownNm);
  const track = position.track;

  return {
    flight: 'UAV01',
    hex: 'SIMUAV01',
    r: 'TB2-SIM',
    t: 'BAYRAKTAR TB2',
    category: 'A1',
    squawk: '7401',
    type: 'simulation',
    simulationKind: 'uav',
    routeSegment: position.segment,
    lat: position.lat,
    lon: position.lon,
    alt_baro: 18000,
    alt_geom: 18120,
    gs: speedKt,
    tas: 75,
    track,
    mag_heading: track,
    true_heading: track,
    baro_rate: 0,
    geom_rate: 0,
    nav_altitude_mcp: 18000,
    nav_heading: track,
    nav_qnh: 1013.2,
    emergency: 'none',
    seen: 0,
    seen_pos: 0
  };
}

function centerMapOnUavSimulation() {
  if (typeof mapboxMap === 'undefined' || !mapboxMap?.flyTo) return;

  mapboxMap.resize();
  mapboxMap.flyTo({
    center: [UAV_SIM_CENTER.lon, UAV_SIM_CENTER.lat],
    zoom: 9.5,
    bearing: 0,
    pitch: 0,
    duration: 900
  });
}

function loadBayraktarSimulation() {
  trafficSession++;
  setTrafficRefreshNotice();
  if (trackingInterval) {
    clearInterval(trackingInterval);
    trackingInterval = null;
  }
  if (uavSimulationInterval) clearInterval(uavSimulationInterval);

  uavSimulationElapsedSec = 0;
  setTrafficToggleState(false);
  setUavSimulationState(true);
  let selectOnFirstRender = true;

  const renderUav = () => {
    const uav = createBayraktarSimulation(uavSimulationElapsedSec);
    if (selectOnFirstRender) {
      selectedAircraft = uav;
      selectOnFirstRender = false;
    }
    addAircraftMarkers([uav], UAV_SIM_REFRESH_MS, {
      type: 'simulation',
      message: 'SIMULATED UAV — training display only'
    });
    setUavSimulationState(true);
  };

  renderUav();
  centerMapOnUavSimulation();
  uavSimulationInterval = setInterval(() => {
    uavSimulationElapsedSec += UAV_SIM_REFRESH_MS / 1000;
    renderUav();
  }, UAV_SIM_REFRESH_MS);
}

function getTrafficRetryDelay(value, now = Date.now()) {
  const header = value?.trim();
  if (header && /^\d+$/.test(header)) {
    const delay = Number(header) * 1000;
    if (Number.isFinite(delay)) return delay;
  } else if (header) {
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, date - now);
  }
  return 60000;
}

async function fetchTrafficData(latitude, longitude) {
  const query = new URLSearchParams({ lat: latitude, lon: longitude });
  const apiOrigin = window.AEROTRACK_CONFIG?.apiOrigin || '';
  const response = await fetch(`${apiOrigin}/api/traffic?${query}`, { cache: 'no-store' });

  if (response.status === 429) {
    const retryAfter = response.headers.get('Retry-After');
    const data = await response.json().catch(() => null);
    return {
      limited: true,
      exhausted: !retryAfter && data?.error === 'Traffic trial budget exhausted',
      dailyLimit: data?.error === 'Traffic daily budget exhausted',
      retryDelay: getTrafficRetryDelay(retryAfter)
    };
  }
  if (!response.ok) {
    throw new Error(`Traffic service unavailable (HTTP ${response.status}).`);
  }

  return response.json();
}

async function updateAircraft(center) {
  if (trafficUpdatePending) return true;
  if (Date.now() < trafficRetryAt) {
    setTrafficRefreshNotice(trafficRetryNotice);
    return true;
  }
  const session = trafficSession;
  trafficUpdatePending = true;
  const searchCenter = center || getTrafficSearchCenter();

  try {
    const data = await fetchTrafficData(searchCenter.lat, searchCenter.lon);
    if (data.limited) {
      trafficRetryAt = data.exhausted ? Infinity : Date.now() + data.retryDelay;
      trafficRetryNotice = data.exhausted
        ? 'Traffic refresh paused — trial limit reached. Showing last known traffic if available.'
        : data.dailyLimit
          ? 'Traffic refresh paused — daily limit reached. Showing last known traffic if available.'
          : 'Traffic update pending — showing last known traffic if available.';
    }
    if (session !== trafficSession) return false;
    if (data.limited) {
      setTrafficRefreshNotice(trafficRetryNotice);
      return true;
    }
    setTrafficRefreshNotice();
    const aircraftData = Array.isArray(data.ac) ? data.ac : [];
    addAircraftMarkers(aircraftData, TRAFFIC_REFRESH_MS, data.simulated
      ? { type: 'simulation', message: 'SIMULATED TRAFFIC — local test only' }
      : null);
    return true;
  } catch (error) {
    if (session !== trafficSession) return false;
    console.error(error);
    setTrafficRefreshNotice();
    clearAircraftMarkers();
    setTrafficStatus(error.message, 'error');
    return false;
  } finally {
    trafficUpdatePending = false;
  }
}

void loadAircraftTypeCatalog();

document.getElementById('startTrackingFlights').addEventListener('click', function () {
  if (isTrafficLoading) return;

  if (isTrafficVisible()) {
    stopTrafficTracking();
    return;
  }

  isTrafficLoading = true;
  setTrafficToggleState(false, true);

  updateAircraft()
    .then((loaded) => {
      if (!loaded) {
        setTrafficToggleState(false);
        return;
      }

      if (!trackingInterval) {
        trackingInterval = setInterval(updateAircraft, TRAFFIC_REFRESH_MS);
      }
      setTrafficToggleState(true);
    })
    .catch(() => {
      setTrafficToggleState(false);
    })
    .finally(() => {
      isTrafficLoading = false;
    });
});

document.getElementById('simulateUav').addEventListener('click', function () {
  if (uavSimulationInterval || getUavSimulationButton()?.classList.contains('is-active')) {
    stopTrafficTracking('UAV simulation stopped.');
    return;
  }

  loadBayraktarSimulation();
});

setTrafficToggleState(false);
setUavSimulationState(false);
registerTrafficMapDeselection();
