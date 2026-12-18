(function initializeMetarWeather() {
  const form = document.getElementById('metarForm');
  const stationInput = document.getElementById('metarStation');
  const statusElement = document.getElementById('metarStatus');
  const resultElement = document.getElementById('metarResult');
  const useDepButton = document.getElementById('metarUseDep');
  const useDestButton = document.getElementById('metarUseDest');

  if (!form || !stationInput || !statusElement || !resultElement) return;

  const cache = new Map();
  const CACHE_MAX_AGE_MS = 60 * 1000;

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function normalizeStation(value) {
    return String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  }

  function formatNumber(value, decimals = 0) {
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) return '—';
    return numericValue.toLocaleString('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    });
  }

  function formatObservationTime(report) {
    const timestamp = report.reportTime || (Number.isFinite(report.obsTime)
      ? new Date(report.obsTime * 1000).toISOString()
      : '');
    if (!timestamp) return { utc: '—', age: '' };

    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return { utc: escapeHtml(timestamp), age: '' };
    const ageMinutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60000));
    return {
      utc: `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
      age: `${ageMinutes} min old`
    };
  }

  function formatWind(report) {
    const speed = Number(report.wspd);
    const gust = Number(report.wgst);
    const direction = Number.isFinite(Number(report.wdir))
      ? String(Math.round(Number(report.wdir))).padStart(3, '0') + '°'
      : String(report.wdir || 'VRB');
    if (!Number.isFinite(speed)) return '—';
    return `${direction} ${Math.round(speed)} kt${Number.isFinite(gust) ? ` G${Math.round(gust)} kt` : ''}`;
  }

  function formatClouds(report) {
    if (!Array.isArray(report.clouds) || !report.clouds.length) {
      return report.cover ? String(report.cover) : 'No layers reported';
    }
    return report.clouds.map((layer) => {
      const base = Number(layer.base);
      return `${layer.cover || '///'}${Number.isFinite(base) ? ` ${base.toLocaleString('en-US')} ft` : ''}`;
    }).join(' · ');
  }

  function detailCard(label, value) {
    return `<div class="metar-card"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`;
  }

  function renderMetar(report) {
    const observationTime = formatObservationTime(report);
    const category = String(report.fltCat || 'N/A').toUpperCase();
    const categoryClass = ['VFR', 'MVFR', 'IFR', 'LIFR'].includes(category)
      ? ` metar-category-${category.toLowerCase()}`
      : '';
    const altimeterHpa = Number(report.altim);
    const altimeter = Number.isFinite(altimeterHpa)
      ? `${formatNumber(altimeterHpa, 1)} hPa / ${formatNumber(altimeterHpa * 0.029529983, 2)} inHg`
      : '—';
    const visibility = report.visib !== undefined && report.visib !== null
      ? `${report.visib} SM`
      : '—';
    const weather = report.wxString || 'No significant weather reported';

    resultElement.innerHTML = `
      <div class="metar-heading">
        <div>
          <strong>${escapeHtml(report.icaoId || stationInput.value)}</strong>
          <span>${escapeHtml(report.name || '')}</span>
        </div>
        <span class="metar-category${categoryClass}">${escapeHtml(category)}</span>
      </div>
      <div class="metar-observation-time">
        <span>${escapeHtml(observationTime.utc)}</span>
        <span>${escapeHtml(observationTime.age)}</span>
      </div>
      <div class="metar-grid">
        ${detailCard('Wind', formatWind(report))}
        ${detailCard('Visibility', visibility)}
        ${detailCard('Temperature', Number.isFinite(Number(report.temp)) ? `${formatNumber(report.temp)} °C` : '—')}
        ${detailCard('Dew point', Number.isFinite(Number(report.dewp)) ? `${formatNumber(report.dewp)} °C` : '—')}
        ${detailCard('Altimeter', altimeter)}
        ${detailCard('Clouds', formatClouds(report))}
        ${detailCard('Weather', weather)}
      </div>
      <div class="metar-raw-block">
        <span>RAW METAR</span>
        <code>${escapeHtml(report.rawOb || 'No raw report returned')}</code>
      </div>
    `;
  }

  function setStatus(message, type = '') {
    statusElement.textContent = message;
    statusElement.className = `metar-status${type ? ` metar-status-${type}` : ''}`;
  }

  async function loadMetar(station) {
    const normalizedStation = normalizeStation(station);
    stationInput.value = normalizedStation;
    if (!/^[A-Z0-9]{4}$/.test(normalizedStation)) {
      setStatus('Enter a valid four-character ICAO station.', 'error');
      stationInput.focus();
      return;
    }

    const cached = cache.get(normalizedStation);
    if (cached && Date.now() - cached.savedAt < CACHE_MAX_AGE_MS) {
      renderMetar(cached.report);
      setStatus('Latest cached observation (less than one minute old).', 'success');
      return;
    }

    setStatus(`Loading ${normalizedStation} METAR…`, 'loading');
    form.classList.add('is-loading');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);

    try {
      const apiOrigin = window.AEROTRACK_CONFIG?.apiOrigin || '';
      const response = await fetch(`${apiOrigin}/api/weather/metar?ids=${encodeURIComponent(normalizedStation)}&format=json`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`Weather service returned HTTP ${response.status}`);
      const payload = await response.json();
      const report = Array.isArray(payload) ? payload[0] : payload;
      if (!report?.rawOb) throw new Error(`No current METAR was found for ${normalizedStation}`);

      cache.set(normalizedStation, { report, savedAt: Date.now() });
      renderMetar(report);
      setStatus('Observation loaded from Aviation Weather Center.', 'success');
    } catch (error) {
      const message = error.name === 'AbortError'
        ? 'The METAR request timed out. Try again.'
        : `${error.message}. Live METAR requires the AeroTrack Docker server.`;
      setStatus(message, 'error');
      resultElement.innerHTML = '<p class="metar-empty">METAR unavailable.</p>';
    } finally {
      clearTimeout(timeout);
      form.classList.remove('is-loading');
    }
  }

  function useFlightPlanStation(fieldId) {
    const field = document.getElementById(fieldId);
    const station = normalizeStation(field?.value);
    if (!station) {
      setStatus(`Enter the ${fieldId === 'depAd' ? 'departure' : 'destination'} ICAO code in FPL first.`, 'error');
      return;
    }
    loadMetar(station);
  }

  stationInput.addEventListener('input', () => {
    stationInput.value = normalizeStation(stationInput.value);
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    loadMetar(stationInput.value);
  });
  useDepButton?.addEventListener('click', () => useFlightPlanStation('depAd'));
  useDestButton?.addEventListener('click', () => useFlightPlanStation('destAd'));
})();
