// Show an approximate place name for a map click. Aviation weather is handled
// separately by mapaProject/metar_weather.js using an ICAO station identifier.
(function initializeMapClickAddress() {
  const placeElement = document.getElementById('lugar');
  if (!placeElement || typeof mapboxMap === 'undefined') return;

  let requestSequence = 0;

  mapboxMap.on('click', async function displayClickedPlace(event) {
    const sequence = ++requestSequence;
    const lat = event.lngLat.lat;
    const lon = event.lngLat.lng;
    const accessToken = mapboxgl.accessToken;
    if (!accessToken) return;

    const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(lon)},${encodeURIComponent(lat)}.json?access_token=${encodeURIComponent(accessToken)}&limit=1`;
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Mapbox geocoding returned HTTP ${response.status}`);
      const payload = await response.json();
      if (sequence !== requestSequence) return;
      const placeName = payload.features?.[0]?.place_name;
      placeElement.textContent = placeName ? `Approx. over: ${placeName}` : 'No place name found';
    } catch (error) {
      if (sequence !== requestSequence) return;
      console.warn('Unable to obtain the map place name:', error);
      placeElement.textContent = 'Place name unavailable';
    }
  });
})();
