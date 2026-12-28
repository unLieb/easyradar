// tar1090-shapes.js's getBaseMarker() references these tar1090 UI-setting globals
// that we don't use, but they must exist (the file runs in strict mode).
let halloween = false, atcStyle = false, squareMania = false;

const APP_VERSION = '0.78.1';
// SITE_LAT/SITE_LON come from site-config.js (gitignored, real coordinates live
// only on the deployed host) - see site-config.example.js for the template.

// --- i18n --------------------------------------------------------------------
// English is the reference/complete locale: every key must exist there. Other
// locales (including German) can be partial - a missing key falls back to the
// English value, so an incomplete community translation never shows a blank or
// a raw key to the user. Locale files are static JSON under /locales/, fetched
// once at load (they're tiny, and don't change at runtime) - no build step, so
// contributing a new language is just adding /locales/xx.json + one manifest line.
const REFERENCE_LANG = 'en';
let currentLang = 'de';
let localeStrings = {};
let referenceLocaleStrings = {};
let localeManifest = [{ code: 'de', name: 'Deutsch' }, { code: 'en', name: 'English' }];
let localeCompletenessCache = {};

function t(key, vars) {
  let s = localeStrings[key];
  if (s === undefined) s = referenceLocaleStrings[key];
  if (s === undefined) return key;
  if (vars) {
    for (const k in vars) s = s.split('{' + k + '}').join(vars[k]);
  }
  return s;
}

function uiLocale() {
  return currentLang === 'de' ? 'de-DE' : 'en-GB';
}

function applyTranslations() {
  document.querySelectorAll('[data-i18n]').forEach(el => {
    el.textContent = t(el.getAttribute('data-i18n'));
  });
  document.querySelectorAll('[data-i18n-title]').forEach(el => {
    el.setAttribute('title', t(el.getAttribute('data-i18n-title')));
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
    el.setAttribute('placeholder', t(el.getAttribute('data-i18n-placeholder')));
  });
  document.documentElement.lang = currentLang;
  updateStatusAircraftLabel();
}

async function fetchLocale(code) {
  try {
    const res = await fetch(`/locales/${code}.json`, { cache: 'no-store' });
    if (!res.ok) throw new Error('not found');
    return await res.json();
  } catch (e) {
    return {};
  }
}

function renderLangSwitcher() {
  const el = document.getElementById('lang-switcher');
  if (!el) return;
  el.innerHTML = localeManifest.map(l => {
    const pct = localeCompletenessCache[l.code];
    const pctLabel = (pct != null && pct < 100) ? ` (${pct}%)` : '';
    return `<button id="lang-btn-${l.code}" onclick="setLanguage('${l.code}')" class="${l.code === currentLang ? 'active' : ''}">${l.name}${pctLabel}</button>`;
  }).join('');
}

// Re-renders everything driven by t() rather than reloading - all the data we
// have is still valid, only the labels attached to it change.
function refreshAfterLanguageChange() {
  applyTranslations();
  renderLangSwitcher();
  updateRadiusUI();
  renderLegend();
  renderList(lastWithPos);
  if (selectedHex) showDetail(selectedHex);
  renderAchievementsView();
  updateLevelBadge();
  loadChangelog();
  renderAccount();
}

async function setLanguage(lang) {
  currentLang = lang;
  localStorage.setItem('lang', lang);
  localeStrings = lang === REFERENCE_LANG ? referenceLocaleStrings : await fetchLocale(lang);
  refreshAfterLanguageChange();
}

async function initI18n() {
  try {
    const res = await fetch('/locales/manifest.json', { cache: 'no-store' });
    if (res.ok) localeManifest = await res.json();
  } catch (e) { /* keep the built-in de/en fallback list */ }

  referenceLocaleStrings = await fetchLocale(REFERENCE_LANG);

  const saved = localStorage.getItem('lang');
  currentLang = saved || (((navigator.language || '').toLowerCase().startsWith('de')) ? 'de' : REFERENCE_LANG);

  localeStrings = currentLang === REFERENCE_LANG ? referenceLocaleStrings : await fetchLocale(currentLang);

  const refCount = Object.keys(referenceLocaleStrings).length || 1;
  for (const l of localeManifest) {
    if (l.code === REFERENCE_LANG) { localeCompletenessCache[l.code] = 100; continue; }
    const strings = l.code === currentLang ? localeStrings : await fetchLocale(l.code);
    localeCompletenessCache[l.code] = Math.min(100, Math.round(100 * Object.keys(strings).length / refCount));
  }

  applyTranslations();
  renderLangSwitcher();
}

let initialView = { center: [SITE_LAT, SITE_LON], zoom: 8 };
if (localStorage.getItem('rememberView') === 'true') {
  try {
    const saved = JSON.parse(localStorage.getItem('lastMapView'));
    if (saved) initialView = { center: [saved.lat, saved.lng], zoom: saved.zoom };
  } catch (e) {}
}
const map = L.map('map', { zoomControl: false }).setView(initialView.center, initialView.zoom);
L.control.zoom({ position: 'topright' }).addTo(map);
map.on('moveend zoomend', () => {
  if (!showRememberView) return;
  const c = map.getCenter();
  localStorage.setItem('lastMapView', JSON.stringify({ lat: c.lat, lng: c.lng, zoom: map.getZoom() }));
});

// Vector basemap (MapLibre GL via the leaflet bridge) instead of raster tiles: lets
// us fix CARTO's default style, which hardcodes English names for country/state/big-city
// labels regardless of locale - that's why e.g. "Sachsen-Anhalt" showed as "Saxony-Anhalt"
// while other states with no name_en tag stayed German. We override those layers to
// prefer name_de. Vector tiles also give a real Dark Matter dark style instead of a
// brightness-filter hack on the light tiles.
const MAP_STYLES = {
  light: 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json',
  dark: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'
};
const GERMAN_LABEL_LAYERS = [
  'waterway_label', 'place_country_2', 'place_country_1', 'place_state', 'place_continent',
  'place_city_dot_r7', 'place_city_dot_r4', 'place_city_dot_r2', 'place_city_dot_z7', 'place_capital_dot_z7'
];
const systemDarkQuery = window.matchMedia('(prefers-color-scheme: dark)');
// No saved preference yet -> follow the OS/browser setting, same fallback
// pattern already used for the UI language (currentLang) elsewhere in this file.
let mapTheme = localStorage.getItem('mapTheme') || 'system';
function effectiveDarkMode() {
  return mapTheme === 'dark' || (mapTheme === 'system' && systemDarkQuery.matches);
}

// MapLibre needs WebGL, and its constructor throws synchronously without it
// (e.g. a Chromium-based browser with GPU acceleration disabled or on the
// driver blocklist - seen on Vivaldi/Linux). That exception used to abort the
// whole top-level script right here, so nothing after it ever ran: no
// translations, no aircraft polling, just an empty grey map with "0 aircraft".
// Fall back to plain OpenStreetMap raster tiles so the rest of the app keeps
// working; the German-label override is vector-only and simply doesn't apply
// there (OSM's own tiles are labeled in the local language anyway). Not CARTO's
// raster tiles: verified they now carry an "API KEY REQUIRED" watermark across
// every tile (only CARTO's vector styles are still free to use). OSM has no dark
// variant, so dark mode inverts the tile pane with a CSS filter instead (see
// .raster-dark below) - the same kind of hack the vector Dark Matter style
// replaced in the first place, acceptable for a last-resort fallback.
const RASTER_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
let vectorBasemap = null;
let rasterBasemap = null;
try {
  vectorBasemap = L.maplibreGL({ style: MAP_STYLES[effectiveDarkMode() ? 'dark' : 'light'] }).addTo(map);
} catch (e) {
  console.warn('easyRADAR: WebGL/MapLibre unavailable, falling back to raster tiles:', e);
  if (vectorBasemap) { try { map.removeLayer(vectorBasemap); } catch (_) {} }
  vectorBasemap = null;
  rasterBasemap = L.tileLayer(RASTER_TILE_URL, {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);
  map.getContainer().classList.toggle('raster-dark', effectiveDarkMode());
}

function applyGermanLabels() {
  if (!vectorBasemap) return;
  const mlMap = vectorBasemap.getMaplibreMap();
  GERMAN_LABEL_LAYERS.forEach(id => {
    if (mlMap.getLayer(id)) {
      try { mlMap.setLayoutProperty(id, 'text-field', ['coalesce', ['get', 'name_de'], ['get', 'name']]); } catch (e) {}
    }
  });
}
if (vectorBasemap) vectorBasemap.getMaplibreMap().on('load', applyGermanLabels);

function updateMapThemeButtons() {
  document.getElementById('maptheme-light').classList.toggle('active', mapTheme === 'light');
  document.getElementById('maptheme-dark').classList.toggle('active', mapTheme === 'dark');
  document.getElementById('maptheme-system').classList.toggle('active', mapTheme === 'system');
  // "Dunkel" now covers the whole UI, not just the map tiles - toggled here too
  // since this already runs both at init and on every switch.
  document.getElementById('app').classList.toggle('dark-theme', effectiveDarkMode());
}

function applyMapThemeChange() {
  updateMapThemeButtons();
  if (!vectorBasemap) {
    map.getContainer().classList.toggle('raster-dark', effectiveDarkMode());
    return;
  }
  const mlMap = vectorBasemap.getMaplibreMap();
  mlMap.setStyle(MAP_STYLES[effectiveDarkMode() ? 'dark' : 'light']);
  mlMap.once('styledata', applyGermanLabels);
}

function setMapTheme(theme) {
  mapTheme = theme;
  localStorage.setItem('mapTheme', theme);
  applyMapThemeChange();
}

// Live-follow the OS/browser theme while "System" is selected, e.g. for a
// tablet/monitor left open that auto-switches at sunset - no page reload needed.
systemDarkQuery.addEventListener('change', () => {
  if (mapTheme === 'system') applyMapThemeChange();
});

map.on('click', () => { if (selectedHex) closeDetail(); });

// Updated synchronously (no requestAnimationFrame indirection) so the height
// change lands in the same frame as the scroll event instead of one frame
// behind it - that one-frame lag was the source of a residual visible jump.
const PHOTO_MAX_H = 200, PHOTO_MIN_H = 70;
const photoWrapEl = document.getElementById('d-photo-wrap');
document.getElementById('panel-detail').addEventListener('scroll', (e) => {
  photoWrapEl.style.height = Math.max(PHOTO_MIN_H, PHOTO_MAX_H - e.target.scrollTop) + 'px';
}, { passive: true });

document.getElementById('panel-list').addEventListener('click', (e) => {
  if (e.target.id === 'panel-list') closeSidebarOnMobile();
});

const siteIcon = L.divIcon({
  className: '',
  html: `<svg width="26" height="26" viewBox="0 0 24 24"><line x1="12" y1="23" x2="12" y2="9" stroke="#1a73e8" stroke-width="2.5" stroke-linecap="round"/><path d="M5,9 Q12,1 19,9" fill="none" stroke="#1a73e8" stroke-width="2.5" stroke-linecap="round"/><circle cx="12" cy="9" r="2" fill="#1a73e8"/></svg>`,
  iconSize: [26, 26],
  iconAnchor: [13, 23]
});
L.marker([SITE_LAT, SITE_LON], { icon: siteIcon }).addTo(map);

let radiusRingLayer = null;
let showRadiusRing = localStorage.getItem('showRadiusRing') === 'true';

function updateRadiusRing() {
  if (radiusRingLayer) { map.removeLayer(radiusRingLayer); radiusRingLayer = null; }
  if (!showRadiusRing || !radiusKm || radiusKm <= 0) return;
  radiusRingLayer = L.layerGroup();
  [0.5, 1].forEach(f => {
    L.circle([SITE_LAT, SITE_LON], {
      radius: radiusKm * 1000 * f,
      color: '#1a73e8', weight: 1, dashArray: f === 1 ? null : '4 6',
      fill: false, opacity: 0.4
    }).addTo(radiusRingLayer);
  });
  radiusRingLayer.addTo(map);
}

function updateRadiusRingButtons() {
  document.getElementById('radius-ring-toggle').checked = showRadiusRing;
}

function setRadiusRing(on) {
  showRadiusRing = on;
  localStorage.setItem('showRadiusRing', on);
  updateRadiusRingButtons();
  updateRadiusRing();
}

let rangeOutlineLayer = null;
let showRangeOutline = localStorage.getItem('showRangeOutline') === 'true';
let rangeOutlineData = null;
let rangeOutlineBucketDeg = 5;
let showRangeOutlineFill = localStorage.getItem('showRangeOutlineFill') === 'true';

function destPoint(lat, lon, bearingDeg, distKm) {
  const R = 6371;
  const brg = bearingDeg * Math.PI / 180;
  const lat1 = lat * Math.PI / 180, lon1 = lon * Math.PI / 180;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(distKm / R) + Math.cos(lat1) * Math.sin(distKm / R) * Math.cos(brg));
  const lon2 = lon1 + Math.atan2(Math.sin(brg) * Math.sin(distKm / R) * Math.cos(lat1), Math.cos(distKm / R) - Math.sin(lat1) * Math.sin(lat2));
  return [lat2 * 180 / Math.PI, lon2 * 180 / Math.PI];
}

// --- Radar-Modus: eigene kreisförmige Radarschirm-Ansicht anstelle der Karte
// (unabhängig von der kosmetischen Sweep-Nadel oben, die weiterhin auf der Karte läuft).
let radarScopeActive = localStorage.getItem('radarScopeActive') === 'true';
let radarScopeMaxRangeKm = 150;
// Gates the sweep wedge/needle in drawRadarScopeFrame() - false only for the brief
// entry-animation window (see playRadarScopeIntro()), so rings/compass/station appear
// before the sweep starts moving instead of everything popping in at once.
let radarScopeSweepVisible = true;
// Je Flugzeug wird sowohl die zuletzt bekannte (from*) als auch die neu gemeldete (to*)
// Position gehalten - drawRadarScopeFrame() interpoliert dazwischen, statt bei jedem
// Refresh hart zu springen. updateStart ist der performance.now()-Zeitpunkt des letzten
// Sprungs; Peilung wird über den kürzeren Weg interpoliert (Wraparound bei 360°/0°).
let radarScopeAircraftByHex = new Map();
let radarScopeHoveredHex = null;
let radarScopeSweepDeg = 0;
let radarScopeAnimHandle = null;
// Zweite, nicht-interaktive Leaflet/MapLibre-Karte hinter dem transparenten Canvas -
// echte Landschaft (Wasser/Wälder/Landuse) im Radar-Grünton statt selbstgezeichneter
// Länderumrisse. Lazy erzeugt bei der ersten Aktivierung des Radar-Modus.
let radarScopeMap = null;
const radarScopeCanvas = document.getElementById('radar-scope-canvas');
const radarScopeCtx = radarScopeCanvas.getContext('2d');

function bearingBetween(lat1, lon1, lat2, lon2) {
  const phi1 = lat1 * Math.PI / 180, phi2 = lat2 * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const y = Math.sin(dLon) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function radarScopePoint(cx, cy, r, bearingDeg) {
  const rad = bearingDeg * Math.PI / 180;
  return [cx + r * Math.sin(rad), cy - r * Math.cos(rad)];
}

// Projiziert Peilung+Distanz über die echte Kartenprojektion (Mercator via Leaflet), damit
// Ringe/Sweep/Ziele exakt mit der darunterliegenden Landschaft übereinstimmen. Fällt auf die
// flache Näherung zurück, solange die Kartenebene noch nicht geladen ist.
function projectRadarPoint(bearingDeg, distKm) {
  if (radarScopeMap) {
    const [lat, lon] = destPoint(SITE_LAT, SITE_LON, bearingDeg, distKm);
    const p = radarScopeMap.latLngToContainerPoint([lat, lon]);
    return [p.x, p.y];
  }
  const { cx, cy, R } = radarScopeGeometry();
  return radarScopePoint(cx, cy, R * distKm / radarScopeMaxRangeKm, bearingDeg);
}

// Kürzester Drehweg für Peilungs-Interpolation (350° -> 10° geht über 0°, nicht über 180°).
function lerpBearing(from, to, frac) {
  const diff = ((to - from + 540) % 360) - 180;
  return (from + diff * frac + 360) % 360;
}

function angularDelta(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

// Aktuelle, zeitlich interpolierte Positionen für Zeichnen und Hit-Testing - liest nie
// direkt radarScopeAircraftByHex, damit beide Stellen garantiert denselben Stand sehen.
function interpolatedRadarScopeAircraft() {
  const now = performance.now();
  const dur = Math.min(refreshRateMs || 2000, 4000);
  const result = [];
  for (const a of radarScopeAircraftByHex.values()) {
    const frac = Math.max(0, Math.min(1, (now - a.updateStart) / dur));
    result.push({
      hex: a.hex,
      flight: a.flight,
      alt: a.alt,
      shape: a.shape,
      distKm: a.fromDist + (a.toDist - a.fromDist) * frac,
      bearingDeg: lerpBearing(a.fromBearing, a.toBearing, frac),
    });
  }
  return result;
}

function hitTestRadarScope(mx, my) {
  let hitHex = null, hitDist = 16;
  for (const a of interpolatedRadarScopeAircraft()) {
    if (a.distKm > radarScopeMaxRangeKm) continue;
    const [bx, by] = projectRadarPoint(a.bearingDeg, a.distKm);
    const d = Math.hypot(mx - bx, my - by);
    if (d < hitDist) { hitDist = d; hitHex = a.hex; }
  }
  return hitHex;
}

function radarScopeGeometry() {
  const w = radarScopeCanvas.clientWidth, h = radarScopeCanvas.clientHeight;
  const R = Math.min(w, h) / 2 * 0.88;
  // SITE_LAT/SITE_LON ist immer exakt der Kartenmittelpunkt (siehe updateRadarScopeMapView),
  // daher liegt die Station immer bei w/2,h/2 - keine Projektion für den Mittelpunkt nötig.
  return { w, h, cx: w / 2, cy: h / 2, R };
}

// Setzt Zoom passend zu radarScopeMaxRangeKm (über die Meter-pro-Pixel-Formel der
// Web-Mercator-Projektion) und die kreisförmige Ausblendung zum Rand hin.
function updateRadarScopeMapView() {
  if (!radarScopeMap) return;
  const { w, h, R } = radarScopeGeometry();
  if (!w || !h) return;
  radarScopeMap.invalidateSize();
  const metersPerPixel = radarScopeMaxRangeKm * 1000 / R;
  const zoom = Math.log2(156543.03392 * Math.cos(SITE_LAT * Math.PI / 180) / metersPerPixel);
  radarScopeMap.setView([SITE_LAT, SITE_LON], zoom, { animate: false });
  // If the background map was created while the scope was still hidden, its canvas
  // stays at MapLibre's 400x300 default and the scope looks blank - resize it
  // explicitly, one frame later (after the plugin has sized its container).
  const glMap = radarScopeMap.glLayer && radarScopeMap.glLayer.getMaplibreMap();
  if (glMap) requestAnimationFrame(() => glMap.resize());
  // Kein hartes Ausblenden mehr per CSS-Maske - die Karte bleibt überall sichtbar,
  // drawRadarScopeFrame() legt stattdessen einen Nebel-Verlauf über den Rand (siehe dort).
}

function resizeRadarScopeCanvas() {
  const rect = radarScopeCanvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  radarScopeCanvas.width = Math.round(rect.width * dpr);
  radarScopeCanvas.height = Math.round(rect.height * dpr);
  radarScopeCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  updateRadarScopeMapView();
}
window.addEventListener('resize', () => { if (radarScopeActive) resizeRadarScopeCanvas(); });

async function initRadarScopeRange() {
  try {
    const res = await fetch('/stats-api/summary?range=alltime', { cache: 'no-store' });
    const d = await res.json();
    radarScopeMaxRangeKm = radarRangeFromOutline(d.rangeOutline, radarScopeMaxRangeKm);
  } catch (e) { /* Fallback-Reichweite bleibt bestehen */ }
  updateRadarScopeMapView();
}

// Blendet Straßen/Gebäude/POI/Ortsnamen komplett aus und färbt Wasser/Wälder/Landnutzung/
// Grenzen in Radar-Grüntönen ein - per Mustererkennung auf id/source-layer statt einer
// starren Liste, damit es auch überlebt, wenn CartoDB den Style leicht ändert.
function applyRadarMapStyle(mlMap) {
  const style = mlMap.getStyle();
  if (!style) return;
  for (const layer of style.layers) {
    const id = layer.id;
    const sl = layer['source-layer'] || '';
    const hide = layer.type === 'symbol'
      || sl === 'transportation' || sl === 'transportation_name'
      || sl === 'building' || sl === 'poi' || sl === 'housenumber' || sl === 'aeroway'
      || (sl === 'boundary' && id.includes('county'))
      || id.startsWith('tunnel_') || id.startsWith('road_') || id.startsWith('bridge_')
      || id === 'rail' || id === 'rail_dash';
    try {
      if (hide) { mlMap.setLayoutProperty(id, 'visibility', 'none'); continue; }
      // Landflächen ~10% dunkler als zuvor, damit sie bei vielen Zielen nicht zu unruhig
      // wirken; Wasser bleibt unverändert, um genug Kontrast zur Landschaft zu behalten.
      if (id === 'background') mlMap.setPaintProperty(id, 'background-color', '#04120a');
      else if (id === 'landcover') mlMap.setPaintProperty(id, 'fill-color', '#092616');
      else if (id === 'landuse_residential') { mlMap.setPaintProperty(id, 'fill-color', '#0f2f1e'); mlMap.setPaintProperty(id, 'fill-opacity', 0.5); }
      else if (id === 'landuse') mlMap.setPaintProperty(id, 'fill-color', '#0b2a18');
      else if (id === 'park_national_park' || id === 'park_nature_reserve') mlMap.setPaintProperty(id, 'fill-color', '#113e22');
      else if (id === 'water' || id === 'water_shadow') mlMap.setPaintProperty(id, 'fill-color', '#051f16');
      else if (id === 'waterway') { mlMap.setPaintProperty(id, 'line-color', '#3a9c6e'); mlMap.setPaintProperty(id, 'line-opacity', 0.75); }
      else if (sl === 'boundary') { mlMap.setPaintProperty(id, 'line-color', '#5ac89c'); mlMap.setPaintProperty(id, 'line-opacity', 0.15); }
    } catch (e) { /* Layer unterstützt die Eigenschaft nicht - einfach überspringen */ }
  }
}

// Zweite, nicht-interaktive Leaflet/MapLibre-Karte hinter dem transparenten Radar-Canvas:
// dieselben CartoDB-Vektor-Kacheln wie im Kartenmodus, aber zur Laufzeit in den Radar-Stil
// umgefärbt (siehe applyRadarMapStyle). Lazy erzeugt bei der ersten Aktivierung.
async function initRadarScopeMap() {
  if (radarScopeMap) return;
  radarScopeMap = L.map('radar-scope-map', {
    zoomControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false,
    boxZoom: false, keyboard: false, attributionControl: false, touchZoom: false, zoomAnimation: false,
    // zoomSnap:0 erlaubt gebrochene Zoomstufen - Leaflet rundet sonst auf ganze Stufen,
    // wodurch die berechnete Zoomstufe für radarScopeMaxRangeKm nicht exakt getroffen wird.
    // Vektor-Kacheln (MapLibre GL) rendern bei gebrochenem Zoom genauso scharf wie bei ganzem.
    zoomSnap: 0,
  }).setView([SITE_LAT, SITE_LON], 8);
  try {
    const res = await fetch('https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json');
    const style = await res.json();
    const radarLayer = L.maplibreGL({ style }).addTo(radarScopeMap);
    radarScopeMap.glLayer = radarLayer;
    radarLayer.getMaplibreMap().on('load', () => applyRadarMapStyle(radarLayer.getMaplibreMap()));
  } catch (e) { /* Radar funktioniert auch ohne Kartenhintergrund */ }
  updateRadarScopeMapView();
}

function updateRadarScopeAircraft(withPos) {
  const now = performance.now();
  const next = new Map();
  for (const a of withPos) {
    if (a.lat == null || a.lon == null) continue;
    const distKm = haversine(SITE_LAT, SITE_LON, a.lat, a.lon);
    const bearingDeg = bearingBetween(SITE_LAT, SITE_LON, a.lat, a.lon);
    const prev = radarScopeAircraftByHex.get(a.hex);
    next.set(a.hex, {
      hex: a.hex,
      flight: (a.flight || a.hex || '').trim(),
      alt: a.alt_baro,
      shape: classifyAircraft(a),
      fromDist: prev ? prev.toDist : distKm,
      fromBearing: prev ? prev.toBearing : bearingDeg,
      toDist: distKm,
      toBearing: bearingDeg,
      updateStart: now,
    });
  }
  radarScopeAircraftByHex = next;
}

function updateStatusAircraftLabel() {
  const el = document.getElementById('status-aircraft-label');
  if (el) el.textContent = radarScopeActive ? t('status.contacts') : t('status.aircraft');
}

function setRadarScopeMode(active) {
  radarScopeActive = active;
  localStorage.setItem('radarScopeActive', radarScopeActive);
  // .radar-mode drives the instant chrome changes (sidebar/legend/status-bar theme) -
  // those can snap immediately. The actual map<->scope swap is handled separately by
  // playRadarScopeIntro() below so it can be staged instead of an instant cut.
  document.getElementById('app').classList.toggle('radar-mode', radarScopeActive);
  document.getElementById('radar-mode-btn-float').classList.toggle('active', radarScopeActive);
  updateStatusAircraftLabel();
  renderLegend();
  if (radarScopeActive) {
    if (selectedHex) closeDetail();
    updateRadarScopeAircraft(lastWithPos || []);
    initRadarScopeMap().then(resizeRadarScopeCanvas);
    playRadarScopeIntro();
  } else {
    document.getElementById('app').classList.remove('radar-scope-swapped');
    stopRadarScopeLoop();
    setTimeout(() => map.invalidateSize(), 0);
  }
}

// Staged reveal instead of an instant cut, roughly 500ms total: the real map fades out
// first, then the (already radar-styled) landscape fades in, then the rings/compass/
// station fade in with the sweep still motionless, and only then does the sweep start
// moving. Each stage bails out if the user toggled back out of radar mode mid-sequence.
function playRadarScopeIntro() {
  const appEl = document.getElementById('app');
  const mapEl = document.getElementById('map');
  const scopeMapEl = document.getElementById('radar-scope-map');
  const countEl = document.getElementById('radar-contact-count');
  const MAP_FADE_MS = 160, LANDSCAPE_FADE_MS = 180, SCOPE_FADE_MS = 160;

  radarScopeSweepVisible = false;
  mapEl.style.transition = `opacity ${MAP_FADE_MS}ms ease`;
  mapEl.style.opacity = '0';

  setTimeout(() => {
    if (!radarScopeActive) return;
    mapEl.style.transition = '';
    mapEl.style.opacity = '';
    appEl.classList.add('radar-scope-swapped');
    resizeRadarScopeCanvas();
    drawRadarScopeFrame();
    scopeMapEl.style.opacity = '0';
    radarScopeCanvas.style.opacity = '0';
    countEl.style.opacity = '0';
    requestAnimationFrame(() => {
      scopeMapEl.style.transition = `opacity ${LANDSCAPE_FADE_MS}ms ease`;
      scopeMapEl.style.opacity = '1';
    });
  }, MAP_FADE_MS);

  setTimeout(() => {
    if (!radarScopeActive) return;
    radarScopeCanvas.style.transition = `opacity ${SCOPE_FADE_MS}ms ease`;
    radarScopeCanvas.style.opacity = '1';
    countEl.style.transition = `opacity ${SCOPE_FADE_MS}ms ease`;
    countEl.style.opacity = '1';
  }, MAP_FADE_MS + LANDSCAPE_FADE_MS);

  setTimeout(() => {
    if (!radarScopeActive) return;
    scopeMapEl.style.transition = '';
    radarScopeCanvas.style.transition = '';
    countEl.style.transition = '';
    radarScopeSweepVisible = true;
    startRadarScopeLoop();
  }, MAP_FADE_MS + LANDSCAPE_FADE_MS + SCOPE_FADE_MS);
}

function startRadarScopeLoop() {
  const ROTATION_MS = 4000;
  let lastTs = performance.now();
  function frame(ts) {
    if (!radarScopeActive) return;
    const dt = ts - lastTs; lastTs = ts;
    radarScopeSweepDeg = (radarScopeSweepDeg + 360 * dt / ROTATION_MS) % 360;
    drawRadarScopeFrame();
    radarScopeAnimHandle = requestAnimationFrame(frame);
  }
  radarScopeAnimHandle = requestAnimationFrame(frame);
}

function stopRadarScopeLoop() {
  if (radarScopeAnimHandle) cancelAnimationFrame(radarScopeAnimHandle);
  radarScopeAnimHandle = null;
}

// Zielform je Flugzeugkategorie (aus classifyAircraft()) - eigener Umriss statt einheitlicher
// Punkte, damit der Typ auch ohne Anklicken auf einen Blick erkennbar ist.
function drawRadarStarOutline(ctx, cx, cy, r) {
  const spikes = 5, outerR = r * 1.15, innerR = r * 0.5;
  let rot = -Math.PI / 2;
  const step = Math.PI / spikes;
  ctx.moveTo(cx + Math.cos(rot) * outerR, cy + Math.sin(rot) * outerR);
  for (let i = 0; i < spikes; i++) {
    rot += step;
    ctx.lineTo(cx + Math.cos(rot) * innerR, cy + Math.sin(rot) * innerR);
    rot += step;
    ctx.lineTo(cx + Math.cos(rot) * outerR, cy + Math.sin(rot) * outerR);
  }
  ctx.closePath();
}

function drawRadarBlipShape(ctx, shape, x, y, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  switch (shape) {
    case 'business':
      ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath();
      break;
    case 'propeller':
      ctx.rect(x - r * 0.82, y - r * 0.82, r * 1.64, r * 1.64);
      break;
    case 'helikopter':
      ctx.moveTo(x, y - r * 1.1); ctx.lineTo(x + r, y + r * 0.75); ctx.lineTo(x - r, y + r * 0.75); ctx.closePath();
      break;
    case 'militaer':
    case 'einsatz':
      drawRadarStarOutline(ctx, x, y, r);
      break;
    default:
      ctx.arc(x, y, r, 0, Math.PI * 2);
  }
  ctx.fill();
}

// Zeichnet einen Kreis mit Radius distKm über die echte Kartenprojektion (leicht
// vieleckig statt mathematisch perfekt rund, aber exakt deckungsgleich mit der Landschaft
// darunter statt einer flachen Näherung).
function radarRingPath(distKm) {
  const path = new Path2D();
  for (let deg = 0; deg <= 360; deg += 6) {
    const [x, y] = projectRadarPoint(deg, distKm);
    if (deg === 0) path.moveTo(x, y); else path.lineTo(x, y);
  }
  return path;
}

function drawRadarScopeFrame() {
  const { w, h, cx, cy, R } = radarScopeGeometry();
  if (!w || !h) return;
  const ctx = radarScopeCtx;
  const now = Date.now();

  // Kein deckender Hintergrund mehr - die echte, im Radar-Stil eingefärbte Karte
  // (#radar-scope-map) scheint durch das transparente Canvas hindurch.
  ctx.clearRect(0, 0, w, h);

  // Nebel statt hartem Rand-Cutoff: innerhalb des Radarkreises bleibt die Landschaft
  // scharf sichtbar, weiter draußen verblasst sie zunehmend Richtung Weiß statt einfach
  // zu verschwinden - wirkt wie ein Fenster, nicht wie ein Loch in der Karte.
  const fog = ctx.createRadialGradient(cx, cy, R * 0.9, cx, cy, Math.max(w, h));
  fog.addColorStop(0, 'rgba(244,247,245,0)');
  fog.addColorStop(0.35, 'rgba(244,247,245,0.55)');
  fog.addColorStop(1, 'rgba(244,247,245,0.92)');
  ctx.fillStyle = fog;
  ctx.fillRect(0, 0, w, h);

  // Reichweitenringe: drei statt zwei Stufen, damit die Hierarchie klarer wird - der
  // äußerste Ring (definiert die Gesamtreichweite der Anzeige) am kräftigsten, der
  // Halbwege-Ring als zweite Referenz mittelstark, die übrigen nur noch dezente
  // Zwischenlinien. Entsättigtes Grün statt Sweep-/Kontur-Farbton, damit das Auge die
  // Ebenen automatisch trennt. Labels wandern reihum über N/O/S/W statt immer oben zu
  // kleben. Gepunktet statt durchgezogen, damit sie sich in die Landschaft "einbrennen"
  // statt einfach darüberzuliegen.
  ctx.lineWidth = 1;
  ctx.font = 'bold 10px monospace';
  ctx.textBaseline = 'middle';
  const rings = 6;
  const labelDirs = [0, 90, 180, 270];
  for (let i = 1; i <= rings; i++) {
    const ringKm = radarScopeMaxRangeKm * i / rings;
    let opacity, dash;
    if (i === rings) { opacity = 0.62; dash = [2, 3]; }
    else if (i === rings / 2) { opacity = 0.40; dash = [1, 4]; }
    else { opacity = 0.20; dash = [1, 7]; }
    ctx.strokeStyle = `rgba(150,190,175,${opacity})`;
    ctx.setLineDash(dash);
    ctx.stroke(radarRingPath(ringKm));

    const labelDeg = labelDirs[i % 4];
    const label = Math.round(ringKm) + ' km';
    const [lx, ly] = projectRadarPoint(labelDeg, ringKm);
    const tw = ctx.measureText(label).width;
    ctx.setLineDash([]);
    ctx.textAlign = labelDeg === 270 ? 'right' : 'center';
    const boxX = labelDeg === 270 ? lx - tw - 8 : lx - tw / 2 - 4;
    ctx.fillStyle = 'rgba(2,12,7,0.75)';
    ctx.fillRect(boxX, ly - 7, tw + 8, 14);
    ctx.fillStyle = 'rgba(180,220,205,0.9)';
    ctx.fillText(label, labelDeg === 270 ? lx - 4 : lx, ly);
  }
  ctx.setLineDash([]);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  ctx.strokeStyle = 'rgba(150,220,195,0.4)';
  ctx.beginPath();
  ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy);
  ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R);
  ctx.stroke();

  // Kompassrose: Hauptrichtungen kräftig, Zwischenrichtungen sehr dezent.
  ctx.font = 'bold 11px monospace';
  ctx.fillStyle = 'rgba(90,240,160,0.75)';
  ctx.textAlign = 'center';
  ctx.fillText(t('radar.dirN'), cx, cy - R - 8);
  ctx.fillText(t('radar.dirS'), cx, cy + R + 16);
  ctx.textAlign = 'left';
  ctx.fillText(t('radar.dirE'), cx + R + 8, cy + 4);
  ctx.textAlign = 'right';
  ctx.fillText(t('radar.dirW'), cx - R - 8, cy + 4);

  ctx.font = '9px monospace';
  ctx.fillStyle = 'rgba(90,240,160,0.32)';
  ctx.textAlign = 'center';
  for (const [deg, key] of [[45, 'radar.dirNE'], [135, 'radar.dirSE'], [225, 'radar.dirSW'], [315, 'radar.dirNW']]) {
    const [lx, ly] = radarScopePoint(cx, cy, R + 14, deg);
    ctx.fillText(t(key), lx, ly + 3);
  }
  ctx.textAlign = 'left';

  // Sweep-Kegel: ein gefüllter Sektor hinter der Nadel her, wie bei einem klassischen
  // Röhrenradar - unabhängig von der Framerate, da jeden Frame komplett neu gezeichnet
  // statt aus verblassenden Frames zusammengesetzt. 'lighten' sorgt zusätzlich dafür, dass
  // die echte Landschaft darunter im Kegel kurz heller aufscheint statt nur überdeckt zu werden.
  // Echter Nachzieheffekt statt eines gleichmäßig gefüllten "Kuchenstücks": ein
  // Winkel-Gradient (createConicGradient), der am Sweep-Strahl hell ist und nach hinten
  // ausfadet - wie das Nachleuchten eines echten Röhrenradars. Läuft in Browsern ohne
  // Unterstützung (sehr selten) auf die vorherige gleichmäßige Füllung zurück.
  // Während der Einstiegs-Animation (radarScopeSweepVisible=false) noch nicht gezeichnet -
  // Ringe/Kompass/Station sollen zuerst erscheinen, bevor sich die Nadel in Bewegung setzt.
  if (radarScopeSweepVisible) {
  const WEDGE_SPAN_DEG = 60;
  const a0 = (radarScopeSweepDeg - WEDGE_SPAN_DEG - 90) * Math.PI / 180;
  const a1 = (radarScopeSweepDeg - 90) * Math.PI / 180;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.clip();
  ctx.globalCompositeOperation = 'lighten';
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.arc(cx, cy, R, a0, a1, false);
  ctx.closePath();
  let wedgeFill;
  try {
    const span = WEDGE_SPAN_DEG / 360;
    wedgeFill = ctx.createConicGradient(a0, cx, cy);
    wedgeFill.addColorStop(0, 'rgba(160,255,210,0)');
    wedgeFill.addColorStop(span * 0.6, 'rgba(160,255,210,0.05)');
    wedgeFill.addColorStop(span, 'rgba(160,255,210,0.4)');
  } catch (e) {
    wedgeFill = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
    wedgeFill.addColorStop(0, 'rgba(160,255,210,0.22)');
    wedgeFill.addColorStop(1, 'rgba(160,255,210,0.06)');
  }
  ctx.fillStyle = wedgeFill;
  ctx.fill();
  ctx.restore();

  const [sx, sy] = projectRadarPoint(radarScopeSweepDeg, radarScopeMaxRangeKm);
  ctx.strokeStyle = 'rgba(150,255,190,0.55)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(sx, sy);
  ctx.stroke();
  }

  // Stationssymbol im Zentrum: sanft pulsierender Kern plus zwei versetzte, verblassende
  // Impulsringe, die kontinuierlich nach außen laufen - wirkt wie ein aktiver Sender statt
  // eines toten Punkts.
  const PING_PERIOD = 2400;
  for (let k = 0; k < 2; k++) {
    const phase = ((now + k * PING_PERIOD / 2) % PING_PERIOD) / PING_PERIOD;
    const pingAlpha = (1 - phase) * 0.45;
    if (pingAlpha < 0.02) continue;
    ctx.strokeStyle = `rgba(150,255,195,${pingAlpha.toFixed(2)})`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx, cy, phase * 28, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Kleines Mast-Glyph unter dem Puls-Kern, damit die Station wie ein Sender wirkt statt
  // nur ein Punkt zu sein.
  ctx.strokeStyle = 'rgba(150,255,195,0.7)';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 2);
  ctx.lineTo(cx, cy + 10);
  ctx.moveTo(cx - 5, cy + 10);
  ctx.lineTo(cx + 5, cy + 10);
  ctx.moveTo(cx - 3, cy + 4);
  ctx.lineTo(cx, cy - 2);
  ctx.lineTo(cx + 3, cy + 4);
  ctx.stroke();

  const pulseR = 3 + Math.sin(now / 500);
  ctx.fillStyle = 'rgba(150,255,195,0.9)';
  ctx.beginPath();
  ctx.arc(cx, cy, pulseR, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(150,255,195,0.4)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, pulseR + 5, 0, Math.PI * 2);
  ctx.stroke();

  let visibleContacts = 0;
  for (const a of interpolatedRadarScopeAircraft()) {
    if (a.distKm > radarScopeMaxRangeKm) continue;
    visibleContacts++;
    const [bx, by] = projectRadarPoint(a.bearingDeg, a.distKm);
    const selected = a.hex === selectedHex;
    const hovered = a.hex === radarScopeHoveredHex;
    // Kontinuierlicher Helligkeits-/Größenboost nahe der Sweep-Position statt eines
    // binären Ein/Aus - Ziele bleiben dauerhaft sichtbar, leuchten aber beim Überstreichen kurz auf.
    const sweepBoost = Math.max(0, 1 - angularDelta(a.bearingDeg, radarScopeSweepDeg) / 25);
    const blipR = (selected ? 7 : 6) + sweepBoost * 3;

    // Dauerhafter, dezenter Halo statt eines reinen Punkts - wirkt lebendiger, besonders
    // im dunklen Zentrum wo sonst wenig Kontrast zum Hintergrund besteht. altColor() liefert
    // Hex-Werte, daher Transparenz über globalAlpha statt String-Manipulation.
    ctx.save();
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = altColor(a.alt);
    ctx.beginPath();
    ctx.arc(bx, by, blipR * 1.9, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (sweepBoost > 0.15) {
      ctx.save();
      ctx.globalAlpha = sweepBoost * 0.5;
      ctx.beginPath();
      ctx.arc(bx, by, blipR + 4, 0, Math.PI * 2);
      ctx.strokeStyle = '#eaffef';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    drawRadarBlipShape(ctx, a.shape, bx, by, blipR, altColor(a.alt));

    if (a.flight) {
      ctx.fillStyle = 'rgba(230,255,240,0.9)';
      ctx.font = selected ? 'bold 11px monospace' : '10px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(a.flight, bx, by - blipR - 5);
    }

    if (selected || hovered) {
      ctx.strokeStyle = selected ? '#ffffff' : 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(bx, by, blipR + 5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  const contactCountEl = document.getElementById('radar-contact-count');
  if (contactCountEl) contactCountEl.textContent = `● ${visibleContacts} ${t('status.contacts')}`;
}

function updateRadarHoverLinkedRow() {
  document.querySelectorAll('#panel-list .plane-row.radar-hover-linked').forEach(el => el.classList.remove('radar-hover-linked'));
  if (radarScopeHoveredHex) {
    const row = document.querySelector(`#panel-list .plane-row[data-hex="${radarScopeHoveredHex}"]`);
    if (row) row.classList.add('radar-hover-linked');
  }
}

radarScopeCanvas.addEventListener('click', (e) => {
  const rect = radarScopeCanvas.getBoundingClientRect();
  const hitHex = hitTestRadarScope(e.clientX - rect.left, e.clientY - rect.top);
  if (hitHex) selectPlane(hitHex);
  else if (selectedHex) closeDetail();
});

radarScopeCanvas.addEventListener('mousemove', (e) => {
  const rect = radarScopeCanvas.getBoundingClientRect();
  const hitHex = hitTestRadarScope(e.clientX - rect.left, e.clientY - rect.top);
  if (hitHex !== radarScopeHoveredHex) {
    radarScopeHoveredHex = hitHex;
    updateRadarHoverLinkedRow();
  }
});

radarScopeCanvas.addEventListener('mouseleave', () => {
  if (radarScopeHoveredHex !== null) {
    radarScopeHoveredHex = null;
    updateRadarHoverLinkedRow();
  }
});

// Chaikin corner-cutting on the closed loop: replaces each vertex pair with two
// points 1/4 and 3/4 along the segment between them, rounding every corner a bit.
// A few iterations turn the raw per-bucket polygon into a smooth, professional-
// looking contour instead of the jagged "raw data" look.
function chaikinSmoothClosed(points, iterations) {
  let pts = points;
  for (let iter = 0; iter < iterations; iter++) {
    const next = [];
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const p0 = pts[i], p1 = pts[(i + 1) % n];
      next.push([p0[0] * 0.75 + p1[0] * 0.25, p0[1] * 0.75 + p1[1] * 0.25]);
      next.push([p0[0] * 0.25 + p1[0] * 0.75, p0[1] * 0.25 + p1[1] * 0.75]);
    }
    pts = next;
  }
  return pts;
}

function updateRangeOutline() {
  if (rangeOutlineLayer) { map.removeLayer(rangeOutlineLayer); rangeOutlineLayer = null; }
  if (!showRangeOutline || !rangeOutlineData) return;
  const numBuckets = 360 / rangeOutlineBucketDeg;
  const points = [];
  for (let b = 0; b < numBuckets; b++) {
    const dist = rangeOutlineData[b];
    if (dist == null) continue;
    const brg = b * rangeOutlineBucketDeg + rangeOutlineBucketDeg / 2;
    points.push(destPoint(SITE_LAT, SITE_LON, brg, dist));
  }
  if (points.length < 3) return;
  const smoothed = chaikinSmoothClosed(points, 3);
  rangeOutlineLayer = L.polygon(smoothed, {
    color: '#00bfa5', weight: 2.5, opacity: 0.35, smoothFactor: 1,
    fill: showRangeOutlineFill, fillColor: '#00bfa5', fillOpacity: showRangeOutlineFill ? 0.1 : 0
  }).addTo(map);
}

function updateRangeOutlineFillButtons() {
  document.getElementById('range-outline-fill-toggle').checked = showRangeOutlineFill;
}

function setRangeOutlineFill(on) {
  showRangeOutlineFill = on;
  localStorage.setItem('showRangeOutlineFill', on);
  updateRangeOutlineFillButtons();
  updateRangeOutline();
}

function updateRangeOutlineButtons() {
  document.getElementById('range-outline-toggle').checked = showRangeOutline;
  const wrap = document.getElementById('range-outline-dependent-wrap');
  if (wrap) wrap.classList.toggle('sub-hidden', !showRangeOutline);
}

function setRangeOutline(on) {
  showRangeOutline = on;
  localStorage.setItem('showRangeOutline', on);
  updateRangeOutlineButtons();
  updateRangeOutline();
}

const markers = {};
const trails = {};
const trailPoints = {};
const MAX_TRAIL_POINTS = 1800;
let selectedHex = null;
let sidebarCollapsed = window.innerWidth <= 768;
// Nur eine automatisch (durch Flugzeug-Auswahl) geöffnete Seitenleiste soll sich auch
// wieder automatisch schließen - manuelles Öffnen über den Klapp-Knopf gilt als Absicht
// und bleibt unangetastet.
let sidebarAutoCollapse = localStorage.getItem('sidebarAutoCollapse') !== 'false';
let sidebarAutoOpened = false;
let speedUnit = localStorage.getItem('speedUnit') || 'kmh';
let altUnit = localStorage.getItem('altUnit') || 'm';
let rangeUnit = localStorage.getItem('rangeUnit') || 'km';
const ALT_UNIT_IS_METRIC = { m: true, ft: false };
let showTrails = localStorage.getItem('showTrails') !== 'false';
let trailsShowAll = localStorage.getItem('trailsShowAll') === 'true';
let lastWithPos = [];
let radiusKm = parseFloat(localStorage.getItem('radiusKm')) || 0;
let externalEnabled = localStorage.getItem('externalEnabled') === 'true';
let externalAircraft = [];
let markerSize = localStorage.getItem('markerSize') || 'medium';
let showRememberView = localStorage.getItem('rememberView') === 'true';
let animationsEnabled = localStorage.getItem('animationsEnabled') !== 'false';
let photosEnabled = localStorage.getItem('photosEnabled') !== 'false';
let refreshRateMs = parseInt(localStorage.getItem('refreshRateMs')) || 2000;
let refreshTimer = null;

let lastMsgTotal = null, lastMsgTime = null;
let lastRefreshTime = null;
let adsbOnline = true;

function setAdsbOnline(on) {
  adsbOnline = on;
  document.getElementById('status-dot').textContent = on ? '🟢' : '🔴';
  const textEl = document.getElementById('status-text');
  textEl.textContent = on ? t('status.online') : t('status.offline');
  textEl.classList.toggle('online', on);
  textEl.classList.toggle('offline', !on);
}

function flashValue(el) {
  el.classList.remove('value-flash');
  void el.offsetWidth;
  el.classList.add('value-flash');
}

function setStatusValue(id, value) {
  const el = document.getElementById(id);
  if (!el) return;
  const str = String(value);
  if (el.textContent !== str) {
    el.textContent = str;
    flashValue(el);
  }
}

function updateStatusAge() {
  const el = document.getElementById('status-age');
  if (!el || !lastRefreshTime) return;
  const secs = (Date.now() - lastRefreshTime) / 1000;
  el.textContent = secs.toFixed(1).replace('.', ',') + ' s';
}
setInterval(updateStatusAge, 200);

async function resolveSiteLocation() {
  const el = document.getElementById('status-location');
  try {
    const res = await fetch(`/geocode/?format=jsonv2&lat=${SITE_LAT}&lon=${SITE_LON}&zoom=10`);
    const data = await res.json();
    const addr = data.address || {};
    el.textContent = addr.city || addr.town || addr.village || addr.municipality || data.name || '—';
  } catch (e) {
    el.textContent = '—';
  }
}
resolveSiteLocation();
// Deliberately not persisted: every time the stats panel is closed it falls
// back to today (see resetStatsPanelState), so it always opens on the day view.
let statsRange = 'today';
let activeFilter = 'all';
let searchQuery = '';
let showFavoritesOnly = false;

function matchesFilterAndSearch(a) {
  if (activeFilter !== 'all' && classifyAircraft(a) !== activeFilter) return false;
  if (showFavoritesOnly && !isFavorite(a.hex)) return false;
  if (searchQuery) {
    const q = searchQuery.toLowerCase();
    const hay = ((a.flight || '') + (a.r || '') + (a.hex || '')).toLowerCase();
    if (hay.indexOf(q) === -1) return false;
  }
  return true;
}

function setFilter(f) {
  activeFilter = f;
  document.querySelectorAll('.filter-chip[data-filter]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.filter === f);
  });
  refresh();
}

function setSearchQuery(v) {
  searchQuery = v.trim();
  refresh();
}

function getFavorites() {
  try { return JSON.parse(localStorage.getItem('favorites') || '{}'); } catch (e) { return {}; }
}

function isFavorite(hex) {
  return !!getFavorites()[hex];
}

function toggleFavorite(hex) {
  const favs = getFavorites();
  if (favs[hex]) {
    delete favs[hex];
  } else {
    const a = window.currentAircraft && window.currentAircraft[hex];
    favs[hex] = {
      hex,
      flight: a ? (a.flight || '').trim() : '',
      r: a ? (a.r || '') : '',
      t: a ? (a.t || '') : ''
    };
  }
  localStorage.setItem('favorites', JSON.stringify(favs));
  updateFavoriteStarButton(hex);
  renderList(lastWithPos);
}

function updateFavoriteStarButton(hex) {
  const btn = document.getElementById('d-fav-btn');
  if (!btn) return;
  const on = isFavorite(hex);
  btn.classList.toggle('on', on);
  btn.textContent = on ? '★' : '☆';
}

function toggleFavoritesOnly() {
  showFavoritesOnly = !showFavoritesOnly;
  document.getElementById('favorites-chip').classList.toggle('active', showFavoritesOnly);
  refresh();
}

function applySidebarCollapsed(collapsed) {
  document.getElementById('sidebar').classList.toggle('collapsed', collapsed);
  document.getElementById('app').classList.toggle('collapsed', collapsed);
  document.getElementById('collapse-btn').innerHTML = collapsed ? '&#9654;' : '&#9664;';
}

function toggleSidebar() {
  sidebarCollapsed = !sidebarCollapsed;
  sidebarAutoOpened = false; // manuelles Ein-/Ausklappen ist immer Absicht
  applySidebarCollapsed(sidebarCollapsed);
}

// On mobile the sidebar covers the whole screen when open, so instead of a
// fixed-position close button (which kept landing behind the browser's own UI
// near the top edge), tapping the header or empty list space closes it.
function closeSidebarOnMobile() {
  if (window.innerWidth <= 768 && !sidebarCollapsed) toggleSidebar();
}

// Optional login (oauth2-proxy in front, see docs/login.md). Without it
// /oauth2/userinfo is just another path that nginx answers with index.html.
let sessionUser = null;

function renderAccount() {
  if (!sessionUser) return;
  document.getElementById('account-section').hidden = false;
  document.getElementById('account-user').textContent = t('account.signedInAs', { user: sessionUser });
}

async function loadSession() {
  try {
    const res = await fetch('/oauth2/userinfo', { cache: 'no-store' });
    if (!res.ok || !(res.headers.get('content-type') || '').includes('application/json')) return;
    const info = await res.json();
    sessionUser = info.preferredUsername || info.email || info.user || null;
    renderAccount();
  } catch (e) { return; }
  try {
    const res = await fetch('/stats-api/restart-receiver', { cache: 'no-store' });
    if (res.ok) document.getElementById('account-restart').hidden = !(await res.json()).enabled;
  } catch (e) { /* no radar-stats - no restart button */ }
}

// An expired session answers data requests with 401; a reload leads back to the
// login page instead of leaving the map "offline".
function reloadIfSessionExpired(res) {
  if (sessionUser && res.status === 401) location.reload();
}

async function restartReceiver() {
  if (!confirm(t('account.restartConfirm'))) return;
  const button = document.getElementById('restart-receiver-btn');
  button.disabled = true;
  let message = 'account.restartFailed';
  try {
    const res = await fetch('/stats-api/restart-receiver', { method: 'POST', headers: { 'X-Requested-With': 'easyradar' } });
    reloadIfSessionExpired(res);
    if (res.status === 202) message = 'account.restartRequested';
    else if (res.status === 429) message = 'account.restartCooldown';
  } catch (e) { /* message stays "failed" */ }
  document.getElementById('restart-receiver-status').textContent = t(message);
  button.disabled = false;
}

function toggleSettings() {
  document.getElementById('stats-panel').classList.remove('show');
  document.getElementById('stats-btn-float').classList.remove('active');
  resetStatsPanelState();
  document.getElementById('settings-panel').classList.toggle('show');
  document.getElementById('settings-btn-float').classList.toggle('active');
}

function toggleStats() {
  document.getElementById('settings-panel').classList.remove('show');
  document.getElementById('settings-btn-float').classList.remove('active');
  const panel = document.getElementById('stats-panel');
  const opening = !panel.classList.contains('show');
  panel.classList.toggle('show');
  document.getElementById('stats-btn-float').classList.toggle('active');
  if (!opening) resetStatsPanelState();
  // Scroll position is only meant to survive going back out of an achievement
  // category (achListScrollTop), not a close/reopen. Reset on open rather than
  // on close: a display:none panel has no layout box to scroll.
  if (opening) panel.scrollTop = 0;
}

function updateSpeedUnitButtons() {
  for (const u of ['kmh', 'kt', 'mph']) {
    document.getElementById('speedunit-' + u).classList.toggle('active', speedUnit === u);
  }
}
function updateAltUnitButtons() {
  for (const u of ['m', 'ft']) {
    document.getElementById('altunit-' + u).classList.toggle('active', altUnit === u);
  }
}
function updateRangeUnitButtons() {
  for (const u of ['km', 'nm', 'mi']) {
    document.getElementById('rangeunit-' + u).classList.toggle('active', rangeUnit === u);
  }
}

const ALT_BANDS = [
  { color: '#2196f3', maxFt: 5000 },
  { color: '#4caf50', maxFt: 15000 },
  { color: '#ffc107', maxFt: 30000 },
  { color: '#ff5722', maxFt: null }
];

function roundMeters(m) {
  return Math.round(m / 500) * 500;
}

function legendAltLabel(ft) {
  if (altUnit === 'ft') return ft.toLocaleString(uiLocale()) + ' ft';
  return roundMeters(ft * 0.3048).toLocaleString(uiLocale()) + ' m';
}

function renderLegend() {
  const rows = ALT_BANDS.map((b, i) => {
    const prevFt = i === 0 ? 0 : ALT_BANDS[i - 1].maxFt;
    let label;
    if (b.maxFt == null) {
      label = `> ${legendAltLabel(prevFt)}`;
    } else if (i === 0) {
      label = `< ${legendAltLabel(b.maxFt)}`;
    } else {
      label = `${legendAltLabel(prevFt)} – ${legendAltLabel(b.maxFt)}`;
    }
    return `<div class="legend-row"><span class="swatch" style="background:${b.color}"></span>${label}</div>`;
  }).join('');
  const extraRows = [
    `<div class="legend-row"><span class="swatch" style="background:${EINSATZ_COLOR}"></span>${t('legend.einsatz')}</div>`,
    externalEnabled ? `<div class="legend-row"><span class="swatch" style="background:${EXTERNAL_COLOR}"></span>${t('settings.externalSource')}</div>` : ''
  ].join('');
  const externalRow = `<div style="margin-top:4px; border-top:1px solid var(--border); padding-top:4px;">${extraRows}</div>`;
  const shapeRow = (icon, label) => `<div class="legend-row"><span class="swatch-shape">${icon}</span>${label}</div>`;
  const shapeLegend = radarScopeActive ? `
    <div class="legend-title" style="margin-top:8px">${t('radar.legendType')}</div>
    ${shapeRow('<svg width="12" height="12"><circle cx="6" cy="6" r="5" fill="currentColor"/></svg>', t('filter.airliner'))}
    ${shapeRow('<svg width="12" height="12"><polygon points="6,0.5 11.5,6 6,11.5 0.5,6" fill="currentColor"/></svg>', t('filter.business'))}
    ${shapeRow('<svg width="12" height="12"><rect x="1" y="1" width="10" height="10" fill="currentColor"/></svg>', t('filter.propeller'))}
    ${shapeRow('<svg width="12" height="12"><polygon points="6,0.5 11.5,11 0.5,11" fill="currentColor"/></svg>', t('filter.helicopter'))}
    ${shapeRow('<svg width="12" height="12" viewBox="0 0 10 10"><polygon points="5,0 6.2,3.5 10,3.6 7,5.9 8,9.5 5,7.3 2,9.5 3,5.9 0,3.6 3.8,3.5" fill="currentColor"/></svg>', t('filter.military'))}
  ` : '';
  document.getElementById('legend').innerHTML = `<div class="legend-title">${t('legend.altitude')}</div>${rows}${externalRow}${shapeLegend}`;
}

function refreshUnitDependentUI() {
  renderLegend();
  updateRadiusUI();
  renderList(lastWithPos);
  if (selectedHex) showDetail(selectedHex);
}

function setSpeedUnit(u) {
  speedUnit = u;
  localStorage.setItem('speedUnit', u);
  updateSpeedUnitButtons();
  refreshUnitDependentUI();
}
function setAltUnit(u) {
  altUnit = u;
  localStorage.setItem('altUnit', u);
  updateAltUnitButtons();
  refreshUnitDependentUI();
}
function setRangeUnit(u) {
  rangeUnit = u;
  localStorage.setItem('rangeUnit', u);
  updateRangeUnitButtons();
  refreshUnitDependentUI();
}

function updateTrailButtons() {
  document.getElementById('trails-toggle').checked = showTrails;
  const wrap = document.getElementById('trails-all-wrap');
  if (wrap) wrap.classList.toggle('sub-hidden', !showTrails);
}

function setTrailVisibility(hex, visible) {
  const segs = trails[hex];
  if (!segs) return;
  for (const seg of segs) {
    if (visible) { if (!map.hasLayer(seg)) seg.addTo(map); }
    else if (map.hasLayer(seg)) map.removeLayer(seg);
  }
}

function shouldShowTrail(hex) {
  return showTrails && (trailsShowAll || hex === selectedHex);
}

function refreshAllTrailVisibility() {
  for (const hex in trails) setTrailVisibility(hex, shouldShowTrail(hex));
}

function setTrails(on) {
  showTrails = on;
  localStorage.setItem('showTrails', on);
  updateTrailButtons();
  refreshAllTrailVisibility();
}

function updateTrailsShowAllButtons() {
  document.getElementById('trails-all-toggle').checked = trailsShowAll;
}

function setTrailsShowAll(on) {
  trailsShowAll = on;
  localStorage.setItem('trailsShowAll', on);
  updateTrailsShowAllButtons();
  refreshAllTrailVisibility();
}

let airportLayer = null;
let airportsLoaded = false;
let showAirports = localStorage.getItem('showAirports') === 'true';

const AIRPORT_COLOR = '#e65100';
const MIL_AIRPORT_KEYWORDS = ['air base', 'airbase', 'air force', 'afb', 'army airfield', 'army air field', 'naval air', 'military air'];
function isMilitaryAirport(name) {
  const n = (name || '').toLowerCase();
  return MIL_AIRPORT_KEYWORDS.some(k => n.includes(k));
}

function airportIcon(ap) {
  const size = ap.type === 'large' ? 16 : 12;
  const h = Math.round(size * 1.3);
  const color = isMilitaryAirport(ap.name) ? NATO_OLIVE : AIRPORT_COLOR;
  return L.divIcon({
    className: '',
    html: `<svg width="${size}" height="${h}" viewBox="0 0 20 26"><rect x="8" y="12" width="4" height="12" fill="${color}"/><rect x="3" y="4" width="14" height="9" rx="1.5" fill="${color}" stroke="#ffffff" stroke-width="1"/><rect x="5" y="6.5" width="10" height="2.5" fill="#ffffff"/></svg>`,
    iconSize: [size, h],
    iconAnchor: [size / 2, h]
  });
}

// airports.json already carries a wikiTitle/wikiLang pair for ~96% of
// airports (sourced alongside the rest of that file, not derived here) -
// that's the exact title the REST summary API below already fetches
// successfully, so a direct /wiki/<title> link is both simpler and more
// precise than running it through the aircraft-type search pipeline. Only
// the remaining airports without one need an actual search.
//
// The underlying data used to mislabel most German airports as wikiLang=en
// even where a German article exists (e.g. EDDB/EDDV, verified live and
// fixed in airports.json itself via Wikipedia's own langlinks API rather
// than guessed naming conventions - "Berlin Brandenburg Airport" ->
// "Flughafen Berlin Brandenburg" etc.).
//
// Generalized from a German-ICAO-only rule to the app's own UI language
// (currentLang), for every airport: reuse the stored title verbatim only
// when its language already matches currentLang (a stored title is not
// freely portable across wiki domains - German/English titles frequently
// differ entirely, the Berlin example above); otherwise fall back to a
// SEARCH in currentLang's Wikipedia rather than guessing a translated
// title ourselves. Checked live that this fallback still lands on the
// right article as the top hit for major foreign airports with no German
// title stored (Amsterdam Schiphol, Brussels Airport) even without an
// exact redirect, and it's what already made Hohenfels (the one German
// airport with no German article at all) land on German search instead of
// a dead-end English-domain link, without needing a special case for it.
function airportWikiUrl(ap) {
  if (ap.wikiTitle && ap.wikiLang === currentLang) {
    return `https://${currentLang}.wikipedia.org/wiki/${encodeURIComponent(ap.wikiTitle)}`;
  }
  const path = currentLang === 'de' ? 'de.wikipedia.org/wiki/Spezial:Suche' : 'en.wikipedia.org/wiki/Special:Search';
  // Airport ICAO codes alone as the query, not name + code: unlike aircraft
  // type codes (which frequently collide with unrelated topics - see the
  // EC35 case elsewhere in this file), airport ICAO codes are checked live
  // to have a direct Wikipedia redirect in most cases (Katowice/EPKT
  // reported as stuck on the search page with the long English name
  // attached - "EPKT" alone redirects straight to "Flughafen Katowice";
  // checked a broader sample of ~20 foreign airports without a stored
  // German title and most redirect directly this way too). Only fall back
  // to the name when there's no ICAO code at all. This isn't risk-free -
  // found one real collision (EKMB, a small Danish airfield with no
  // redirect of its own: bare "EKMB" top-hits an unrelated "Superintendent"
  // article, purely from "ekmb" appearing in a cited URL there) - but it's
  // rare, and the name-inclusive query didn't reliably help there either
  // (still no redirect, just a vaguer top hit); no way to know in advance
  // which case a given code will be without an actual network round-trip.
  const query = ap.icao || ap.name;
  return `https://${path}?search=${encodeURIComponent(query)}&go=Go&ns0=1`;
}

// wikiUrl wraps the image itself in a link when present, so the photo
// doubles as the obvious "read more" affordance the popup's real estate is
// mostly spent on.
function mediaHtml(info, wikiUrl) {
  if (!info || !info.thumb) return t('detail.noPhoto');
  const img = `<img src="${escapeHtml(info.thumb)}" style="width:100%; border-radius:6px; display:block;">`;
  return wikiUrl ? `<a href="${escapeHtml(wikiUrl)}" target="_blank" rel="noopener">${img}</a>` : img;
}

// The Wikipedia link sits next to the ICAO/IATA line rather than as its own
// row, and stays small/muted - the photo is still the visual focus of the
// popup, this is meant to read as a quiet extra, not a second headline.
function airportPopupHtml(ap, media, wikiUrl) {
  const wikiLink = wikiUrl ? ` · <a href="${escapeHtml(wikiUrl)}" target="_blank" rel="noopener" style="color:#6b7480; text-decoration:underline dotted;">Wikipedia ↗</a>` : '';
  return `<div style="min-width:180px">
    <div style="font-weight:600; font-size:13px; margin-bottom:2px;">${ap.name}</div>
    <div style="font-size:11px; color:#6b7480; margin-bottom:6px;">${ap.icao}${ap.iata ? ' / ' + ap.iata : ''}${wikiLink}</div>
    <div>${media}</div>
  </div>`;
}

const airportInfoCache = {};

async function loadAirportInfo(ap, marker) {
  if (!ap.wikiTitle) return;
  const key = ap.wikiLang + ':' + ap.wikiTitle;
  const wikiUrl = airportWikiUrl(ap);
  if (airportInfoCache[key] !== undefined) {
    marker.setPopupContent(airportPopupHtml(ap, mediaHtml(airportInfoCache[key], wikiUrl), wikiUrl));
    return;
  }
  try {
    const res = await fetch(`https://${ap.wikiLang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(ap.wikiTitle)}`);
    if (!res.ok) throw new Error('not found');
    const data = await res.json();
    const info = { thumb: data.thumbnail ? data.thumbnail.source : null, extract: data.extract || '' };
    airportInfoCache[key] = info;
    marker.setPopupContent(airportPopupHtml(ap, mediaHtml(info, wikiUrl), wikiUrl));
  } catch (e) {
    airportInfoCache[key] = null;
    marker.setPopupContent(airportPopupHtml(ap, mediaHtml(null, wikiUrl), wikiUrl));
  }
}

async function loadAirports() {
  if (airportsLoaded) return;
  // Versioned query param, not a plain '/airports.json' fetch: the file has
  // no explicit cache-control of its own, so browsers that loaded the app
  // before an airports.json content fix (e.g. the German-Wikipedia-language
  // correction) could otherwise keep serving the stale cached copy from
  // disk cache indefinitely, even across a plain reload - verified this
  // exact effect live while testing that fix. Tying the cache key to
  // APP_VERSION guarantees a fresh fetch on every version bump without
  // needing cache:'no-store' (and its cost) on every single load.
  const res = await fetch(`/airports.json?v=${APP_VERSION}`);
  const data = await res.json();
  airportLayer = L.layerGroup();
  for (const ap of data) {
    const marker = L.marker([ap.lat, ap.lon], { icon: airportIcon(ap) });
    marker.bindPopup(airportPopupHtml(ap, ap.wikiTitle ? t('map.loadingInfo') : t('map.noMoreInfo'), airportWikiUrl(ap)));
    marker.on('popupopen', () => loadAirportInfo(ap, marker));
    airportLayer.addLayer(marker);
  }
  airportsLoaded = true;
}

function updateAirportButtons() {
  document.getElementById('airports-toggle').checked = showAirports;
}

async function setAirports(on) {
  showAirports = on;
  localStorage.setItem('showAirports', on);
  updateAirportButtons();
  if (on) {
    await loadAirports();
    airportLayer.addTo(map);
  } else if (airportLayer) {
    map.removeLayer(airportLayer);
  }
}

const RADIUS_SLIDER_MAX = { km: 500, nm: 270, mi: 310 };
const RADIUS_SLIDER_STEP = { km: 10, nm: 5, mi: 5 };

function updateRadiusUI() {
  document.getElementById('radius-hint').textContent = '0 ' + rangeUnit + ' = ' + t('settings.unlimited');
  let displayVal = '';
  if (radiusKm > 0) {
    if (rangeUnit === 'nm') displayVal = Math.round(radiusKm / 1.852);
    else if (rangeUnit === 'mi') displayVal = Math.round(radiusKm / 1.60934);
    else displayVal = Math.round(radiusKm);
  }
  document.getElementById('radius-input').value = displayVal;
  const slider = document.getElementById('radius-slider');
  const max = RADIUS_SLIDER_MAX[rangeUnit];
  slider.max = max;
  slider.step = RADIUS_SLIDER_STEP[rangeUnit];
  slider.value = displayVal || 0;
  document.getElementById('radius-slider-max').textContent = max + ' ' + rangeUnit;
  const wrap = document.getElementById('radius-dependent-wrap');
  if (wrap) wrap.classList.toggle('sub-hidden', !(radiusKm > 0));
}

function setRadius(value) {
  const n = parseFloat(value) || 0;
  let km = 0;
  if (n > 0) {
    if (rangeUnit === 'nm') km = n * 1.852;
    else if (rangeUnit === 'mi') km = n * 1.60934;
    else km = n;
  }
  radiusKm = km;
  localStorage.setItem('radiusKm', radiusKm);
  updateRadiusRing();
  updateRadiusUI();
}

function updateExternalButtons() {
  document.getElementById('external-toggle').checked = externalEnabled;
}

function setExternal(on) {
  externalEnabled = on;
  localStorage.setItem('externalEnabled', on);
  updateExternalButtons();
  renderLegend();
  if (!on) externalAircraft = [];
}

function updateMarkerSizeButtons() {
  for (const s of ['small', 'medium', 'large']) {
    document.getElementById('markersize-' + s).classList.toggle('active', markerSize === s);
  }
}

function setMarkerSize(size) {
  markerSize = size;
  localStorage.setItem('markerSize', size);
  updateMarkerSizeButtons();
  refresh();
}

function updateRememberViewButtons() {
  document.getElementById('remember-view-toggle').checked = showRememberView;
}

function setRememberView(on) {
  showRememberView = on;
  localStorage.setItem('rememberView', on);
  if (!on) localStorage.removeItem('lastMapView');
  updateRememberViewButtons();
}

function updateSidebarAutoCollapseButtons() {
  document.getElementById('sidebar-auto-collapse-toggle').checked = sidebarAutoCollapse;
}

function setSidebarAutoCollapse(on) {
  sidebarAutoCollapse = on;
  localStorage.setItem('sidebarAutoCollapse', on);
  updateSidebarAutoCollapseButtons();
}

function updateAnimationsButtons() {
  document.getElementById('animations-toggle').checked = animationsEnabled;
}

function setAnimations(on) {
  animationsEnabled = on;
  localStorage.setItem('animationsEnabled', on);
  document.body.classList.toggle('no-animations', !on);
  updateAnimationsButtons();
}

function updatePhotosEnabledButtons() {
  document.getElementById('photos-toggle').checked = photosEnabled;
}

function setPhotosEnabled(on) {
  photosEnabled = on;
  localStorage.setItem('photosEnabled', on);
  updatePhotosEnabledButtons();
  if (selectedHex) loadPhoto(selectedHex, window.currentAircraft && window.currentAircraft[selectedHex]);
}

function updateRefreshRateButtons() {
  for (const ms of [1000, 2000, 5000]) {
    document.getElementById('refresh-' + ms).classList.toggle('active', refreshRateMs === ms);
  }
}

function setRefreshRate(ms) {
  refreshRateMs = ms;
  localStorage.setItem('refreshRateMs', ms);
  updateRefreshRateButtons();
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(refresh, refreshRateMs);
}

document.addEventListener('click', (e) => {
  for (const [panelId, btnId] of [['settings-panel', 'settings-btn-float'], ['stats-panel', 'stats-btn-float']]) {
    const panel = document.getElementById(panelId);
    const btn = document.getElementById(btnId);
    if (panel.classList.contains('show') && !panel.contains(e.target) && !btn.contains(e.target)) {
      panel.classList.remove('show');
      btn.classList.remove('active');
      if (panelId === 'stats-panel') resetStatsPanelState();
    }
  }
});

function altColor(altFt) {
  if (altFt == null) return '#9aa4af';
  if (altFt < 5000) return '#2196f3';
  if (altFt < 15000) return '#4caf50';
  if (altFt < 30000) return '#ffc107';
  return '#ff5722';
}

// Aircraft shapes + type/category lookup ported directly from tar1090
// (wiedehopf/tar1090, loaded via tar1090-shapes.js): shapes{}, TypeDesignatorIcons{},
// CategoryIcons{}, getBaseMarker(), svgShapeToSVG(). Each shape cleanly separates the
// fillable silhouette (path) from stroke-only detail lines (accent) - avoids the
// "everything turns into a black blob" issue from guessing which parts to fill.
const EXTERNAL_COLOR = '#9575cd';
const NATO_OLIVE = '#2e7d32';
// Rescue/police ("einsatz") aircraft get their own color on the map too, not
// just the callsign text in the sidebar - otherwise a low-flying rescue heli
// looked like any other blue low-altitude aircraft, no visual distinction at
// all on the map itself. Teal, since every other slot in the palette is
// already taken (blue = primary/routes, green = military/climbing, red =
// descending/high-altitude, gold = favorites, purple = external source).
const EINSATZ_COLOR = '#00897b';

function planeColor(a, isExternal) {
  const cls = classifyAircraft(a);
  if (cls === 'militaer') return NATO_OLIVE;
  if (cls === 'einsatz') return EINSATZ_COLOR;
  return isExternal ? EXTERNAL_COLOR : altColor(a.alt_baro);
}

const MARKER_SIZE_FACTORS = { small: 0.75, medium: 1, large: 1.35 };

// Shared by the map marker (getPlaneIcon) and the photo-placeholder
// silhouette (photoFallbackSvg) - both need "which tar1090 shape best
// represents this aircraft", just at very different render sizes/colors.
function getShapeNameForAircraft(a) {
  const type = (a.t || '').toUpperCase() || null;
  let [shapeName, scale] = getBaseMarker(a.category || null, type, null, null, a.type || null, a.alt_baro, false);
  // MLAT-only tracks (common for small GA aircraft - no ADS-B category is
  // broadcast, and their type designator usually isn't in tar1090's
  // TypeDesignatorIcons table either, e.g. C208/P28R) otherwise fall all the
  // way through to the generic 'unknown' silhouette, which reads as a
  // jet/airliner at this icon size. If PROP_TYPES already tells us this is a
  // propeller aircraft, use the same icon a properly-broadcasting category A1
  // ("light aircraft") aircraft would get instead.
  if (shapeName === 'unknown' && type && PROP_TYPES.some(p => type.startsWith(p))) {
    shapeName = 'cessna';
    scale = 1;
  } else if (shapeName === 'unknown' && type && ICAO_HELICOPTER_NUMBERS[type]) {
    // Same gap, for helicopters: an EC135/EC145/etc. with no category
    // broadcast (the exact MLAT-only case resolveAircraftDesc() below
    // handles for the Wikipedia link, e.g. Christoph 82) otherwise falls
    // through to 'unknown' too, since EC35/EC45/... aren't in tar1090's
    // TypeDesignatorIcons either. Reuses the same known-code list rather
    // than a separate one - it's already exactly "ICAO codes we know are
    // Eurocopter helicopters".
    shapeName = 'helicopter';
    scale = 1;
  }
  return [shapeName, scale];
}

// Every icon already has a fill + outline (svgShapeToSVG takes both) - every
// aircraft gets a thin white outline for contrast against the map, regardless
// of category. Einsatz/military get that outline doubled in width instead of
// introducing a third color, so they read as genuinely two-toned and stand
// out at a glance without adding a hue that still needs to work on both the
// light and dark map themes.
function getPlaneIcon(a, colorOverride) {
  const color = colorOverride;
  const cls = classifyAircraft(a);
  const emphasized = cls === 'einsatz' || cls === 'militaer';
  const [shapeName, scale] = getShapeNameForAircraft(a);
  const shape = shapes[shapeName] || shapes['unknown'];
  const renderScale = scale * 1.1 * (MARKER_SIZE_FACTORS[markerSize] || 1);
  const svg = svgShapeToSVG(shape, color, '#ffffff', emphasized ? 2 : 1, renderScale);
  return { svg, w: shape.w * renderScale, h: shape.h * renderScale };
}

// Fallback illustration for the detail panel's photo slot when planespotters
// has nothing (see loadPhoto) - reuses the same shape lookup as the map
// marker so a rescue helicopter still reads as a helicopter, an airliner
// still reads as an airliner, etc., just rendered larger and in a neutral
// muted tone instead of the map's altitude/role colors (which have no
// meaning here - there's no altitude or einsatz/military status to encode
// in a static photo placeholder).
function photoFallbackSvg(a) {
  const [shapeName] = getShapeNameForAircraft(a);
  const shape = shapes[shapeName] || shapes['unknown'];
  const renderScale = 84 / Math.max(shape.w, shape.h);
  return svgShapeToSVG(shape, 'var(--text-muted)', 'var(--text-muted)', 0.5, renderScale);
}

function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLon/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function fmtAlt(ft) {
  if (ft == null) return t('common.unknown');
  if (altUnit === 'ft') return Math.round(ft).toLocaleString(uiLocale()) + ' ft';
  return Math.round(ft * 0.3048).toLocaleString(uiLocale()) + ' m';
}
function fmtSpeed(kt) {
  if (kt == null) return t('common.unknown');
  switch (speedUnit) {
    case 'kt': return Math.round(kt) + ' kn';
    case 'mph': return Math.round(kt * 1.15078) + ' mph';
    default: return Math.round(kt * 1.852) + ' km/h';
  }
}
function fmtTrack(t_) { return t_ == null ? t('common.unknown') : Math.round(t_) + '°'; }
function fmtDist(km) {
  if (km == null) return t('common.unknown');
  switch (rangeUnit) {
    case 'nm': return (km / 1.852).toFixed(1) + ' nm';
    case 'mi': return (km / 1.60934).toFixed(1) + ' mi';
    default: return km.toFixed(1) + ' km';
  }
}
function getTrack(a) { return a.track != null ? a.track : a.calc_track; }
function fmtVRate(fpm) {
  if (fpm == null) return t('common.unknown');
  if (Math.abs(fpm) < 50) return t('detail.levelFlight');
  const arrow = fpm > 0 ? '↑' : '↓';
  if (ALT_UNIT_IS_METRIC[altUnit]) return `${arrow} ${(Math.abs(fpm) * 0.00508).toFixed(1)} m/s`;
  return `${arrow} ${Math.abs(Math.round(fpm))} ft/min`;
}

function vRateArrow(a) {
  const fpm = a.baro_rate != null ? a.baro_rate : a.geom_rate;
  if (fpm == null) return '';
  if (Math.abs(fpm) < 50) return '<span style="color:#9aa4af">→</span> ';
  return fpm > 0 ? '<span style="color:#2e7d32">↑</span> ' : '<span style="color:#c62828">↓</span> ';
}

// List-row left border: favorites take priority (gold), otherwise mirrors
// the same climb/descend/level classification and colors as vRateArrow()
// above, so the border always agrees with the arrow shown in the metrics.
function rowAccentClass(a) {
  if (isFavorite(a.hex)) return 'accent-favorite';
  const fpm = a.baro_rate != null ? a.baro_rate : a.geom_rate;
  if (fpm == null) return '';
  if (Math.abs(fpm) < 50) return 'accent-level';
  return fpm > 0 ? 'accent-climb' : 'accent-descend';
}

function isaTempC(altFt) {
  if (altFt == null) return null;
  if (altFt <= 36089) return 15 - 1.98 * (altFt / 1000);
  return -56.5;
}

function fmtTemp(a) {
  const measuredC = a.oat != null ? a.oat : (a.tat != null ? a.tat : null);
  const isMeasured = measuredC != null;
  const c = isMeasured ? measuredC : isaTempC(a.alt_baro);
  if (c == null) return t('common.unknown');
  const val = ALT_UNIT_IS_METRIC[altUnit] ? Math.round(c) + ' °C' : Math.round(c * 9 / 5 + 32) + ' °F';
  return val + (isMeasured ? ' (' + t('detail.measured') + ')' : ' (' + t('detail.isaEstimate') + ')');
}

const photoCache = {};
const routeCache = {};

// aircraft is optional (only used for the no-photo fallback silhouette) so
// existing callers that only have a photo/hex still work unchanged.
function renderPhoto(photo, aircraft) {
  const wrap = document.getElementById('d-photo-wrap');
  const credit = document.getElementById('d-photo-credit');
  if (photo) {
    wrap.innerHTML = `<img src="${escapeHtml(photo.thumbnail_large.src)}" alt="${t('detail.aircraftPhoto')}">`;
    credit.style.display = 'block';
    // photo.link comes from the Planespotters API - escaping alone stops attribute
    // breakout but not a javascript: href, so the scheme is checked too.
    const safeLink = /^https:\/\//i.test(photo.link) ? photo.link : '#';
    credit.innerHTML = `${t('detail.photoBy')} ${escapeHtml(photo.photographer)} · <a href="${escapeHtml(safeLink)}" target="_blank" rel="noopener">planespotters.net</a>`;
  } else {
    const svg = aircraft ? photoFallbackSvg(aircraft) : '';
    wrap.innerHTML = `<div id="d-photo-placeholder" class="silhouette">${svg}<span>${t('detail.noPhoto')}</span></div>`;
    credit.style.display = 'none';
  }
}

async function fetchFirstPhoto(url) {
  const res = await fetch(url);
  const data = await res.json();
  return (data.photos && data.photos[0]) || null;
}

// Tries the registration first, since planespotters' registration index
// covers plenty of special-purpose aircraft (police/rescue helicopters
// especially) that its hex index doesn't - verified live for several police
// helicopters that had a registration match but none by hex. Only falls
// back to hex when the registration lookup comes back genuinely empty, not
// on every load, to keep this to one request for the common case.
async function loadPhoto(hex, aircraft) {
  if (!photosEnabled) {
    document.getElementById('d-photo-wrap').innerHTML = `<div id="d-photo-placeholder">${t('detail.photosDisabled')}</div>`;
    document.getElementById('d-photo-credit').style.display = 'none';
    return;
  }
  if (photoCache[hex] !== undefined) { renderPhoto(photoCache[hex], aircraft); return; }
  document.getElementById('d-photo-wrap').innerHTML = '<div id="d-photo-placeholder">Lade Foto…</div>';
  document.getElementById('d-photo-credit').style.display = 'none';
  const reg = aircraft && aircraft.r;
  try {
    let photo = reg ? await fetchFirstPhoto(`https://api.planespotters.net/pub/photos/reg/${encodeURIComponent(reg)}`) : null;
    if (!photo) photo = await fetchFirstPhoto(`https://api.planespotters.net/pub/photos/hex/${hex}`);
    photoCache[hex] = photo;
    if (selectedHex === hex) renderPhoto(photo, aircraft);
  } catch (e) {
    photoCache[hex] = null;
    if (selectedHex === hex) renderPhoto(null, aircraft);
  }
}

// Airline (from the callsign/route lookup) and Betreiber (from the aircraft's
// registration record) are different data sources that just usually coincide for
// normal scheduled flights - only worth showing both when they actually differ
// (wet-lease, charter, leased airframes, ...).
function updateOperatorRowVisibility() {
  const operatorRow = document.getElementById('d-operator-row');
  const operatorText = document.getElementById('d-operator').textContent.trim();
  const airlineText = document.getElementById('d-airline-header').textContent.trim();
  const operatorKnown = operatorText && operatorText !== '—' && operatorText !== t('common.loading');
  const sameAsAirline = airlineText && operatorKnown && operatorText.toLowerCase() === airlineText.toLowerCase();
  operatorRow.style.display = sameAsAirline ? 'none' : 'flex';
}

// The header's airline/type line is a two-ended row (airline left, type
// right) only when an airline is actually known - with no airline, the
// space-between layout would leave a hollow gap on the left, so it collapses
// back to a plain left-aligned line instead.
function updateSublineLayout() {
  const airlineKnown = !!document.getElementById('d-airline-header').textContent.trim();
  document.getElementById('d-subline').classList.toggle('no-airline', !airlineKnown);
}

// adsbdb airport names are the formal long form ("Berlin Brandenburg
// Airport", "... International Airport") - trimmed for the route box, which
// leads with the name and only shows codes as a small secondary line.
function shortenAirportName(name) {
  return (name || '').replace(/\s+(International\s+)?Airport$/i, '').trim();
}

// adsbdb only ever returns English city/municipality names, even when the UI
// is in German - "Warsaw", "Vienna", "Tenerife" etc, not their German
// exonyms. Only translates the leading city-name token (so an airport name
// like "Warsaw Chopin" becomes "Warschau Chopin", not just the bare city),
// and only covers the common cases likely to show up as a route from a
// Berlin-area receiver - anything not in the list just passes through as-is.
const CITY_EXONYM_DE = {
  'Warsaw': 'Warschau', 'Vienna': 'Wien', 'Prague': 'Prag', 'Moscow': 'Moskau',
  'Munich': 'München', 'Cologne': 'Köln', 'Nuremberg': 'Nürnberg',
  'Lisbon': 'Lissabon', 'Athens': 'Athen', 'Rome': 'Rom', 'Milan': 'Mailand',
  'Venice': 'Venedig', 'Naples': 'Neapel', 'Florence': 'Florenz', 'Geneva': 'Genf',
  'Zurich': 'Zürich', 'Brussels': 'Brüssel', 'The Hague': 'Den Haag',
  'Gothenburg': 'Göteborg', 'Bucharest': 'Bukarest', 'Belgrade': 'Belgrad',
  'Kiev': 'Kiew', 'Kyiv': 'Kiew', 'Cairo': 'Kairo', 'Beijing': 'Peking',
  'Mexico City': 'Mexiko-Stadt', 'Tenerife': 'Teneriffa', 'Marrakesh': 'Marrakesch',
  'Algiers': 'Algier', 'Damascus': 'Damaskus', 'Antwerp': 'Antwerpen',
  'Constance': 'Konstanz'
};
function localizedCityName(name) {
  if (!name || currentLang !== 'de') return name || '';
  for (const en in CITY_EXONYM_DE) {
    if (name === en || name.startsWith(en + ' ')) return CITY_EXONYM_DE[en] + name.slice(en.length);
  }
  return name;
}

// Approximates how far along its route the aircraft currently is by
// projecting its live position onto the straight origin->destination line -
// a flat local-plane approximation (accurate enough at receiver range: legs
// are typically 500-2000km, the aircraft is always within a few hundred km
// of the station, so great-circle cross-track math would be overkill).
// Clamped to 0-1: this is an orientation aid, not a reconstruction of the
// actual flown path - SIDs/STARs, holding, and airways all bend away from
// the direct line, especially right after departure or before arrival.
function routeProgressFraction(route, aircraft) {
  const o = route.origin, d = route.destination;
  if (!o || !d || o.latitude == null || d.latitude == null) return null;
  if (!aircraft || aircraft.lat == null) return null;
  const kx = 111.32 * Math.cos(o.latitude * Math.PI / 180);
  const ky = 111.32;
  const dx = (d.longitude - o.longitude) * kx, dy = (d.latitude - o.latitude) * ky;
  const ax = (aircraft.lon - o.longitude) * kx, ay = (aircraft.lat - o.latitude) * ky;
  const lenSq = dx * dx + dy * dy;
  if (!lenSq) return null;
  return Math.max(0, Math.min(1, (ax * dx + ay * dy) / lenSq));
}

// ADSBDB maps a callsign to whatever route it has on file for that callsign -
// airlines reuse the same flight number for different city pairs (schedule
// changes, codeshares, operational reassignment), so the lookup is sometimes
// just wrong for the specific flight currently in the air. Sanity-checked
// against the aircraft's own live position: same flat-plane approximation as
// routeProgressFraction above, but returning the actual distance off that line
// (to the nearest point on the segment, not the infinite line, so a plane not
// yet departed or already past the destination isn't penalized) instead of a
// clamped progress fraction.
const MAX_PLAUSIBLE_CROSSTRACK_KM = 200;

function routeCrossTrackKm(route, aircraft) {
  const o = route.origin, d = route.destination;
  if (!o || !d || o.latitude == null || d.latitude == null) return null;
  if (!aircraft || aircraft.lat == null) return null;
  const kx = 111.32 * Math.cos(o.latitude * Math.PI / 180);
  const ky = 111.32;
  const dx = (d.longitude - o.longitude) * kx, dy = (d.latitude - o.latitude) * ky;
  const ax = (aircraft.lon - o.longitude) * kx, ay = (aircraft.lat - o.latitude) * ky;
  const lenSq = dx * dx + dy * dy;
  if (!lenSq) return null;
  const t = Math.max(0, Math.min(1, (ax * dx + ay * dy) / lenSq));
  const offX = ax - t * dx, offY = ay - t * dy;
  return Math.sqrt(offX * offX + offY * offY);
}

// No position yet -> can't disprove it, so give the route the benefit of the
// doubt rather than hiding it.
function isRoutePlausible(route, aircraft) {
  const km = routeCrossTrackKm(route, aircraft);
  return km == null || km <= MAX_PLAUSIBLE_CROSSTRACK_KM;
}

// Called on every refresh of the selected aircraft (not just when the route
// first loads) so the marker keeps advancing as the aircraft moves - the CSS
// transition on .route-track-fill/.route-track-plane turns each step into a
// smooth glide instead of a jump. Falls back to the midpoint when a fraction
// can't be computed (e.g. position not yet resolved).
function updateRouteProgress(aircraft) {
  const fillEl = document.querySelector('#d-route .route-track-fill');
  const planeEl = document.querySelector('#d-route .route-track-plane');
  if (!fillEl || !planeEl) return;
  const cs = (aircraft && aircraft.flight || '').trim();
  const route = cs && routeCache[cs];
  const frac = route ? routeProgressFraction(route, aircraft) : null;
  const pct = frac == null ? 50 : Math.round(frac * 1000) / 10;
  fillEl.style.width = pct + '%';
  planeEl.style.left = pct + '%';
}

// User-supplied traced airplane silhouette (nose pointing right by design),
// swapped in for the earlier hand-drawn chevron dart. fill="currentColor" on
// the <g> (replacing the traced file's hardcoded fill="#000000") picks up the
// blue set on .route-track-plane; viewBox/transform are untouched from the
// source file, only width/height scale it down to icon size.
const ROUTE_PLANE_ICON = '<svg viewBox="0 0 1536 1024" width="44" height="29"><g transform="translate(0.000000,1024.000000) scale(0.100000,-0.100000)" fill="currentColor" stroke="none"><path d="M6565 8986 c-11 -16 -14 -33 -9 -48 19 -63 388 -955 509 -1233 48 -110 109 -249 135 -310 143 -330 475 -1051 511 -1113 10 -18 19 -35 19 -38 0 -2 -481 -4 -1070 -4 l-1069 0 -20 21 c-17 19 -180 242 -453 621 -132 183 -128 181 -385 186 -322 7 -326 5 -268 -153 20 -55 112 -314 205 -575 92 -261 182 -513 198 -559 l31 -85 -195 -586 c-107 -323 -194 -597 -194 -608 0 -12 11 -29 24 -37 21 -14 56 -16 238 -13 196 3 216 5 253 25 47 26 34 9 314 393 123 168 232 313 243 323 19 16 86 17 1104 17 596 0 1084 -2 1084 -4 0 -2 -21 -50 -46 -107 -51 -114 -90 -205 -469 -1104 -356 -844 -535 -1275 -535 -1291 0 -8 9 -23 20 -34 19 -19 33 -20 349 -20 221 0 339 4 362 12 76 25 64 11 623 768 752 1017 1312 1760 1336 1769 16 7 278 12 725 14 599 3 713 6 790 20 381 70 661 251 682 441 7 61 -28 145 -89 212 -174 189 -503 316 -898 344 -80 5 -386 10 -681 10 l-536 0 -20 23 c-62 67 -930 1272 -1628 2257 -271 383 -310 434 -356 460 l-44 25 -387 3 -387 3 -16 -25z"/></g></svg>';

function renderRoute(route, aircraft) {
  const el = document.getElementById('d-route');
  const titleEl = document.getElementById('d-route-title');
  const airlineHeaderEl = document.getElementById('d-airline-header');
  if (route && !isRoutePlausible(route, aircraft)) route = null;
  if (!route) {
    el.style.display = 'none'; titleEl.style.display = 'none';
    airlineHeaderEl.textContent = '';
    updateSublineLayout();
    updateOperatorRowVisibility();
    return;
  }
  el.style.display = 'flex';
  titleEl.style.display = 'block';
  airlineHeaderEl.textContent = (route.airline && route.airline.name) || '';
  updateSublineLayout();
  updateOperatorRowVisibility();
  const o = route.origin, d = route.destination;
  // City name leads (municipality, falling back to the shortened airport name only if
  // municipality is missing - relying on the airport name alone was unreliable, e.g.
  // "Václav Havel Airport Prague" doesn't end in "Airport" so shortenAirportName() can't
  // trim it, wrapping to three lines). IATA code in parentheses as the familiar,
  // traveler-facing identifier - simpler than the earlier IATA+ICAO pairing.
  const oCity = localizedCityName(o.municipality || shortenAirportName(o.name)) || '?';
  const dCity = localizedCityName(d.municipality || shortenAirportName(d.name)) || '?';
  const oCode = o.iata_code || o.icao_code;
  const dCode = d.iata_code || d.icao_code;
  const oName = oCode ? `${oCity} (${oCode})` : oCity;
  const dName = dCode ? `${dCity} (${dCode})` : dCity;
  // oName/dName are built from ADSBDB API data - escape before it lands in innerHTML.
  el.innerHTML = `<div class="airport"><div class="name">${escapeHtml(oName)}</div></div>
    <div class="route-track"><div class="route-track-fill"></div><div class="route-track-plane">${ROUTE_PLANE_ICON}</div></div>
    <div class="airport"><div class="name">${escapeHtml(dName)}</div></div>`;
  updateRouteProgress(window.currentAircraft && window.currentAircraft[selectedHex]);
}

// Warms routeCache for aircraft that are merely visible in the sidebar list,
// not just the selected one - same cache/API as loadRoute() above, so a plane
// looked up via either path stays cached for both. routeFetchInFlight guards
// against firing a second request for a callsign whose first lookup hasn't
// resolved yet (renderList() re-runs every poll cycle).
const routeFetchInFlight = new Set();
async function warmRouteCache(cs) {
  routeFetchInFlight.add(cs);
  try {
    const res = await fetch(`https://api.adsbdb.com/v0/callsign/${cs}`);
    if (!res.ok) throw new Error('unbekannt');
    const data = await res.json();
    routeCache[cs] = (data.response && data.response.flightroute) || null;
  } catch (e) {
    routeCache[cs] = null;
  } finally {
    routeFetchInFlight.delete(cs);
  }
}

// Read-only: returns '' whenever there's nothing cached yet (unknown, still
// loading, or no route found) so the row simply stays blank instead of
// showing a loading state for every one of potentially dozens of aircraft.
// Bare airport codes aren't meaningful to most people - lead with the city
// name (adsbdb's "municipality") and add the code only as a parenthetical,
// dropping it first if the row is too narrow. CSS ellipsis (see .plane-row
// The route now gets its own full-width row (see .plane-row .route), so city
// names always have room - no length-based fallback needed, CSS ellipsis is
// enough of a safety net for pathological cases. Codes are dropped from the
// inline display entirely (not meaningful at a glance) but stay available in
// the title tooltip for anyone who wants them.
function routeDisplayInfo(cs, aircraft) {
  const route = routeCache[cs];
  if (!route || !isRoutePlausible(route, aircraft)) return null;
  const o = route.origin, d = route.destination;
  const oCity = localizedCityName(o && (o.municipality || o.iata_code || o.icao_code)) || '?';
  const dCity = localizedCityName(d && (d.municipality || d.iata_code || d.icao_code)) || '?';
  const oCode = o && (o.iata_code || o.icao_code);
  const dCode = d && (d.iata_code || d.icao_code);
  const display = `${oCity} → ${dCity}`;
  const full = oCode && dCode ? `${oCity} (${oCode}) → ${dCity} (${dCode})` : display;
  return { display, full };
}

async function loadRoute(hex, flight) {
  const cs = (flight || '').trim();
  const el = document.getElementById('d-route');
  const titleEl = document.getElementById('d-route-title');
  const airlineHeaderEl = document.getElementById('d-airline-header');
  if (!cs) {
    el.style.display = 'none'; titleEl.style.display = 'none';
    airlineHeaderEl.textContent = '';
    updateSublineLayout();
    updateOperatorRowVisibility();
    return;
  }
  if (routeCache[cs] !== undefined) {
    renderRoute(routeCache[cs], window.currentAircraft && window.currentAircraft[hex]);
    return;
  }
  el.style.display = 'none';
  titleEl.style.display = 'none';
  airlineHeaderEl.textContent = '';
  updateSublineLayout();
  try {
    const res = await fetch(`https://api.adsbdb.com/v0/callsign/${cs}`);
    if (!res.ok) throw new Error('unbekannt');
    const data = await res.json();
    const route = (data.response && data.response.flightroute) || null;
    routeCache[cs] = route;
    const current = window.currentAircraft && window.currentAircraft[hex];
    if (selectedHex === hex && current && (current.flight || '').trim() === cs) renderRoute(route, current);
  } catch (e) {
    routeCache[cs] = null;
    if (selectedHex === hex) { el.style.display = 'none'; updateOperatorRowVisibility(); }
  }
}

function refreshMarkerGlow() {
  for (const hex in markers) {
    const el = markers[hex].getElement();
    const iconDiv = el && el.querySelector('.plane-icon');
    if (iconDiv) iconDiv.classList.toggle('selected-glow', hex === selectedHex);
  }
}

function selectPlane(hex) {
  selectedHex = hex;
  document.getElementById('panel-list').classList.add('hidden');
  document.getElementById('panel-detail').classList.add('show');
  if (sidebarCollapsed) {
    sidebarCollapsed = false;
    sidebarAutoOpened = true;
    applySidebarCollapsed(false);
  }
  showDetail(hex);
  refreshMarkerGlow();
  refreshAllTrailVisibility();
  const a = window.currentAircraft && window.currentAircraft[hex];
  if (a && a.lat != null) map.panTo([a.lat, a.lon]);
}

function closeDetail() {
  selectedHex = null;
  document.getElementById('panel-detail').classList.remove('show');
  document.getElementById('panel-list').classList.remove('hidden');
  refreshMarkerGlow();
  refreshAllTrailVisibility();
  if (sidebarAutoOpened && sidebarAutoCollapse && !sidebarCollapsed) {
    sidebarCollapsed = true;
    sidebarAutoOpened = false;
    applySidebarCollapsed(true);
  }
}

let lastDetailHex = null;

function fmtSource(a) {
  if (a.mlat && a.mlat.length > 0) return 'MLAT';
  if (a._external) return t('detail.externalSource');
  const type = a.type || '';
  if (type.indexOf('tisb') !== -1) return 'TIS-B';
  if (type.indexOf('adsb') !== -1) return 'ADS-B';
  if (type === 'mode_s') return 'Mode S';
  return type || '—';
}

const airlineNameCache = {};

async function resolveAirlineName(code) {
  if (airlineNameCache[code] !== undefined) return airlineNameCache[code];
  try {
    const res = await fetch(`https://api.adsbdb.com/v0/airline/${code}`);
    if (!res.ok) throw new Error('not found');
    const data = await res.json();
    const entry = data.response && data.response[0];
    airlineNameCache[code] = entry ? entry.name : null;
  } catch (e) {
    airlineNameCache[code] = null;
  }
  return airlineNameCache[code];
}

async function renderAirlineList(codes) {
  const container = document.getElementById('s-topairlines');
  if (!container) return;
  if (!codes || !codes.length) { container.innerHTML = barListHtml([]); return; }
  const resolved = await Promise.all(codes.map(async ([code, c]) => [(await resolveAirlineName(code)) || code, c]));
  container.innerHTML = barListHtml(resolved);
}

const operatorCache = {};

async function loadOperator(reg, hex) {
  const target = document.getElementById('d-operator');
  if (!reg) { target.textContent = '—'; updateOperatorRowVisibility(); return; }
  if (operatorCache[reg] !== undefined) {
    target.textContent = operatorCache[reg] || '—';
    updateOperatorRowVisibility();
    return;
  }
  target.textContent = t('common.loading');
  try {
    const res = await fetch(`https://api.adsbdb.com/v0/aircraft/${encodeURIComponent(reg)}`);
    if (!res.ok) throw new Error('not found');
    const data = await res.json();
    const ac = data.response && data.response.aircraft;
    const operator = ac ? ac.registered_owner : null;
    operatorCache[reg] = operator;
    if (selectedHex === hex) { target.textContent = operator || '—'; updateOperatorRowVisibility(); }
  } catch (e) {
    operatorCache[reg] = null;
    if (selectedHex === hex) { target.textContent = '—'; updateOperatorRowVisibility(); }
  }
}

function showDetail(hex) {
  const a = window.currentAircraft && window.currentAircraft[hex];
  if (!a) return;
  document.getElementById('d-callsign').textContent = (a.flight || a.hex || '—').trim();
  const resolvedDesc = resolveAircraftDesc(a);
  const typeLabel = resolvedDesc || a.t || t('common.unknownType');
  const dType = document.getElementById('d-type');
  if (resolvedDesc || a.t) {
    dType.innerHTML = `<a href="${wikiTypeUrl(a.t, resolvedDesc)}" target="_blank" rel="noopener">${escapeHtml(typeLabel)} <span class="ext-link-arrow">↗</span></a>`;
  } else {
    dType.textContent = typeLabel;
  }
  document.getElementById('d-icaotype').textContent = a.t || '—';
  document.getElementById('d-reg').textContent = a.r || '—';
  const countryName = countryNameForHex(a.hex);
  const countryRow = document.getElementById('d-country-row');
  if (countryName) {
    document.getElementById('d-country').innerHTML = `${flagForHex(a.hex)} ${countryName}`;
    countryRow.style.display = 'flex';
  } else {
    countryRow.style.display = 'none';
  }
  document.getElementById('d-alt').textContent = fmtAlt(a.alt_baro);
  document.getElementById('d-temp').textContent = fmtTemp(a);
  document.getElementById('d-vrate').textContent = fmtVRate(a.baro_rate != null ? a.baro_rate : a.geom_rate);
  document.getElementById('d-speed').textContent = fmtSpeed(a.gs);
  document.getElementById('d-track').textContent = fmtTrack(getTrack(a));
  document.getElementById('d-squawk').textContent = a.squawk || '—';
  document.getElementById('d-dist').textContent = a.lat ? fmtDist(haversine(SITE_LAT, SITE_LON, a.lat, a.lon)) : '—';
  document.getElementById('d-hex').textContent = (a.hex || '—').toUpperCase();
  document.getElementById('d-version').textContent = a.version != null ? String(a.version) : '—';
  document.getElementById('d-source').textContent = fmtSource(a);
  updateFavoriteStarButton(hex);

  if (hex !== lastDetailHex) {
    lastDetailHex = hex;
    loadPhoto(hex, a);
    loadRoute(hex, a.flight);
    loadOperator(a.r, hex);
    geocodeTimeline = [];
    lastGeocodedPoint = null;
    renderTimeline();
  }
  maybeGeocodeTimeline(a);
  updateRouteProgress(a);
}

let geocodeTimeline = [];
let lastGeocodedPoint = null;
let lastGeocodeCallTime = 0;

function renderTimeline() {
  const el = document.getElementById('d-timeline');
  if (!el) return;
  if (!geocodeTimeline.length) {
    el.innerHTML = `<div style="font-size:12px; color:var(--text-muted); padding:4px 0;">${t('detail.gatheringWaypoints')}</div>`;
    return;
  }
  el.innerHTML = geocodeTimeline.slice().reverse().map(p => {
    const minsAgo = Math.max(0, Math.round((Date.now() - p.time) / 60000));
    const when = minsAgo < 1 ? t('detail.justNow') : (minsAgo === 1 ? t('detail.minuteAgo') : t('detail.minutesAgo', { n: minsAgo }));
    // p.place comes from the Nominatim reverse-geocoding API - untrusted, escape
    // before t() splices it into the string that lands in innerHTML.
    return `<div class="stat-list-row"><span class="name">${when}</span><span class="count">${t('detail.overPlace', { place: escapeHtml(p.place) })}</span></div>`;
  }).join('');
}

async function maybeGeocodeTimeline(a) {
  if (!a || a.lat == null) return;
  const now = Date.now();
  if (lastGeocodedPoint) {
    const d = haversine(lastGeocodedPoint.lat, lastGeocodedPoint.lon, a.lat, a.lon);
    if (d < 8) return;
  }
  if (now - lastGeocodeCallTime < 20000) return;
  lastGeocodeCallTime = now;
  const geocodedHex = a.hex;
  lastGeocodedPoint = { lat: a.lat, lon: a.lon };
  try {
    const res = await fetch(`/geocode/?format=jsonv2&lat=${a.lat}&lon=${a.lon}&zoom=10`);
    const data = await res.json();
    const addr = data.address || {};
    const place = addr.city || addr.town || addr.village || addr.municipality || data.name;
    if (place && selectedHex === geocodedHex) {
      geocodeTimeline.push({ time: now, place });
      if (geocodeTimeline.length > 15) geocodeTimeline.shift();
      renderTimeline();
    }
  } catch (e) { /* geocoding optional, ignore failures */ }
}

function withinRadius(a) {
  if (!radiusKm || a.lat == null) return true;
  return haversine(SITE_LAT, SITE_LON, a.lat, a.lon) <= radiusKm;
}

async function fetchExternal() {
  if (!externalEnabled) { externalAircraft = []; return; }
  const radiusNm = Math.round(radiusKm > 0 ? radiusKm / 1.852 : 250);
  try {
    const res = await fetch(`/external/lat/${SITE_LAT}/lon/${SITE_LON}/dist/${radiusNm}`);
    const data = await res.json();
    externalAircraft = data.ac || [];
  } catch (e) {
    externalAircraft = [];
  }
}

function buildOrUpdateMarker(a, isExternal) {
  const color = planeColor(a, isExternal);
  const { svg, w, h } = getPlaneIcon(a, color);
  const extraClass = (isExternal ? ' external-marker' : '') + (a.hex === selectedHex ? ' selected-glow' : '');
  const icon = L.divIcon({
    className: '',
    html: `<div class="plane-icon${extraClass}" style="transform: rotate(${getTrack(a) || 0}deg)">${svg}</div>`,
    iconSize: [w, h],
    iconAnchor: [w / 2, h / 2]
  });

  const label = (a.flight || '').trim() || a.hex;
  if (markers[a.hex]) {
    markers[a.hex].setLatLng([a.lat, a.lon]);
    markers[a.hex].setIcon(icon);
    markers[a.hex].setTooltipContent(label);
  } else {
    const m = L.marker([a.lat, a.lon], { icon }).addTo(map);
    m.on('click', () => selectPlane(a.hex));
    m.bindTooltip(label, { direction: 'top', offset: [0, -h / 2], className: 'plane-tooltip' });
    markers[a.hex] = m;
  }

  if (!trailPoints[a.hex]) trailPoints[a.hex] = [];
  if (!trails[a.hex]) trails[a.hex] = [];
  const pts = trailPoints[a.hex];
  const segs = trails[a.hex];
  const last = pts[pts.length - 1];

  if (!last || last.lat !== a.lat || last.lon !== a.lon) {
    if (last) {
      const seg = L.polyline([[last.lat, last.lon], [a.lat, a.lon]], { color, weight: 2, opacity: 0.7 });
      if (shouldShowTrail(a.hex)) seg.addTo(map);
      segs.push(seg);
    }
    pts.push({ lat: a.lat, lon: a.lon, alt: a.alt_baro });
  }

  while (pts.length > MAX_TRAIL_POINTS) {
    pts.shift();
    const oldSeg = segs.shift();
    if (oldSeg) map.removeLayer(oldSeg);
  }
}

async function fetchReceiverStats() {
  try {
    const res = await fetch('/data/stats.json', { cache: 'no-store' });
    const d = await res.json();
    document.getElementById('s-gain').textContent = d.gain_db != null ? d.gain_db.toFixed(1) + ' dB' : '—';
    const maxDistKm = d.total && d.total.max_distance != null ? d.total.max_distance / 1000 : null;
    document.getElementById('s-maxrange').textContent = maxDistKm != null ? fmtDist(maxDistKm) : '—';

    const msgTotal = d.total ? d.total.messages : null;
    const now = Date.now();
    if (msgTotal != null && lastMsgTotal != null && lastMsgTime != null) {
      const dt = (now - lastMsgTime) / 1000;
      const rate = Math.max(0, Math.round(dt > 0 ? (msgTotal - lastMsgTotal) / dt : 0));
      document.getElementById('s-msgrate').textContent = rate + ' /s';
      setStatusValue('status-msgrate', rate);
    }
    lastMsgTotal = msgTotal;
    lastMsgTime = now;
  } catch (e) { /* receiver stats optional, ignore failures */ }
}

function updateStatsRangeButtons() {
  document.getElementById('stats-range-today').classList.toggle('active', statsRange === 'today');
  document.getElementById('stats-range-yesterday').classList.toggle('active', statsRange === 'yesterday');
  document.getElementById('stats-range-avgday').classList.toggle('active', statsRange === 'avgday');
  document.getElementById('stats-range-alltime').classList.toggle('active', statsRange === 'alltime');
}

function setStatsRange(range) {
  statsRange = range;
  updateStatsRangeButtons();
  fetchAndRenderDbStats();
}

// Called whenever the stats panel gets closed: back to the day view (and out of
// any open achievement category), so the next open never lands on a stale tab.
function resetStatsPanelState() {
  resetAchievementsNav();
  if (statsRange !== 'today') setStatsRange('today');
}

function barListHtml(entries) {
  if (!entries || !entries.length) return '<div class="stat-list-row"><span class="name">—</span></div>';
  const maxCount = Math.max(...entries.map(([, c]) => c));
  // name is a top callsign or aircraft type straight off the ADS-B broadcast -
  // untrusted, escape before it lands in innerHTML.
  return entries.map(([name, c]) => `<div class="stat-list-row">
    <span class="name" style="min-width:56px">${escapeHtml(name)}</span>
    <span class="bar-track"><span class="bar-fill" style="width:${Math.max(6, Math.round(c / maxCount * 100))}%"></span></span>
    <span class="count">${c}</span>
  </div>`).join('');
}

// Titles are translation lookups now (t('achgroup.'+id) / t('achcat.'+id) /
// t('ach.'+id)), not stored here, so they re-render on a language switch.
const ACHIEVEMENT_CATEGORIES = [
  { id: 'flugzeuge', icon: '✈️', group: 'sammlung' },
  { id: 'flugzeugtypen', icon: '🔢', group: 'sammlung' },
  { id: 'selten', icon: '⭐', group: 'sammlung' },
  { id: 'airlines', icon: '🌍', group: 'sammlung' },
  { id: 'laender', icon: '🌎', group: 'sammlung' },
  { id: 'empfang', icon: '📡', group: 'leistung' },
  { id: 'nachrichten', icon: '📬', group: 'leistung' },
  { id: 'gesamtflugzeuge', icon: '📶', group: 'leistung' },
  { id: 'tagesrekorde', icon: '📈', group: 'leistung' },
  { id: 'flughoehe', icon: '🛫', group: 'leistung' },
  { id: 'niedrigueberflug', icon: '📉', group: 'leistung' },
  { id: 'zeit', icon: '🕒', group: 'besonderes' },
  { id: 'jubilaeen', icon: '🎂', group: 'besonderes' }
];

const ACHIEVEMENTS_CATALOG = [
  { id: 'first_helicopter', cat: 'flugzeuge', icon: '🚁' },
  { id: 'first_military', cat: 'flugzeuge', icon: '🪖' },
  { id: 'first_business', cat: 'flugzeuge', icon: '🛬' },
  { id: 'first_seaplane', cat: 'flugzeuge', icon: '🛩' },
  { id: 'first_rescue_heli', cat: 'flugzeuge', icon: '🚑' },
  { id: 'first_firefighter', cat: 'flugzeuge', icon: '🚒' },

  { id: 'first_lufthansa', cat: 'airlines', icon: '🌍' },
  { id: 'first_ryanair', cat: 'airlines', icon: '🌍' },
  { id: 'first_emirates', cat: 'airlines', icon: '🌍' },
  { id: 'first_singapore', cat: 'airlines', icon: '🌍' },
  { id: 'first_qantas', cat: 'airlines', icon: '🌍' },
  { id: 'airlines_100', cat: 'airlines', icon: '🌍' },
  { id: 'airlines_250', cat: 'airlines', icon: '🌍' },
  { id: 'airlines_500', cat: 'airlines', icon: '🌍' },

  { id: 'range_100km', cat: 'empfang', icon: '📡' },
  { id: 'range_150km', cat: 'empfang', icon: '📡' },
  { id: 'range_200km', cat: 'empfang', icon: '📡' },
  { id: 'range_250km', cat: 'empfang', icon: '📡' },
  { id: 'range_300km', cat: 'empfang', icon: '📡' },
  { id: 'range_400km', cat: 'empfang', icon: '📡' },

  { id: 'daily_100', cat: 'tagesrekorde', icon: '📈' },
  { id: 'daily_500', cat: 'tagesrekorde', icon: '📈' },
  { id: 'daily_1000', cat: 'tagesrekorde', icon: '📈' },
  { id: 'daily_2500', cat: 'tagesrekorde', icon: '📈' },
  { id: 'daily_5000', cat: 'tagesrekorde', icon: '📈' },

  { id: 'msg_100000', cat: 'nachrichten', icon: '📬' },
  { id: 'msg_1000000', cat: 'nachrichten', icon: '📬' },
  { id: 'msg_10000000', cat: 'nachrichten', icon: '📬' },
  { id: 'msg_100000000', cat: 'nachrichten', icon: '📬' },

  { id: 'altitude_fl300', cat: 'flughoehe', icon: '🛫' },
  { id: 'altitude_fl400', cat: 'flughoehe', icon: '🛫' },
  { id: 'altitude_fl450', cat: 'flughoehe', icon: '🛫' },

  { id: 'lowalt_1000m', cat: 'niedrigueberflug', icon: '📉' },
  { id: 'lowalt_500m', cat: 'niedrigueberflug', icon: '📉' },
  { id: 'lowalt_250m', cat: 'niedrigueberflug', icon: '📉' },
  { id: 'lowalt_100m', cat: 'niedrigueberflug', icon: '📉' },

  { id: 'country_de', cat: 'laender', icon: '🇩🇪' },
  { id: 'country_us', cat: 'laender', icon: '🇺🇸' },
  { id: 'country_gb', cat: 'laender', icon: '🇬🇧' },
  { id: 'country_fr', cat: 'laender', icon: '🇫🇷' },
  { id: 'country_it', cat: 'laender', icon: '🇮🇹' },
  { id: 'country_es', cat: 'laender', icon: '🇪🇸' },
  { id: 'country_nl', cat: 'laender', icon: '🇳🇱' },
  { id: 'country_pl', cat: 'laender', icon: '🇵🇱' },
  { id: 'country_ch', cat: 'laender', icon: '🇨🇭' },
  { id: 'country_at', cat: 'laender', icon: '🇦🇹' },
  { id: 'country_ru', cat: 'laender', icon: '🇷🇺' },
  { id: 'country_cn', cat: 'laender', icon: '🇨🇳' },
  { id: 'country_jp', cat: 'laender', icon: '🇯🇵' },
  { id: 'country_ae', cat: 'laender', icon: '🇦🇪' },
  { id: 'country_tr', cat: 'laender', icon: '🇹🇷' },
  { id: 'countries_50', cat: 'laender', icon: '🌎' },

  // first_concorde/rare_sr71 deliberately removed (2026-08): kein flugfaehiges Exemplar
  // existiert mehr irgendwo auf der Welt, waren also fuer jeden neuen Nutzer dauerhaft
  // unerreichbarer toter Ballast. i18n-Titel bleiben fuer eine spaetere, XP-freie
  // "Luftfahrt-Legenden"-Galerie erhalten, siehe stats-service.py fuer denselben Hinweis.
  { id: 'first_a380', cat: 'selten', icon: '⭐' },
  { id: 'rare_a340', cat: 'selten', icon: '⭐' },
  { id: 'first_osprey', cat: 'selten', icon: '⭐' },
  { id: 'first_chinook', cat: 'selten', icon: '⭐' },
  { id: 'rare_antonov', cat: 'selten', icon: '⭐' },
  { id: 'rare_beluga', cat: 'selten', icon: '⭐' },
  { id: 'rare_dreamlifter', cat: 'selten', icon: '⭐' },
  { id: 'rare_vc25', cat: 'selten', icon: '⭐' },
  { id: 'rare_e3sentry', cat: 'selten', icon: '⭐' },
  { id: 'rare_u2', cat: 'selten', icon: '⭐' },
  { id: 'rare_b2spirit', cat: 'selten', icon: '⭐' },
  { id: 'rare_b52', cat: 'selten', icon: '⭐' },
  { id: 'rare_c17', cat: 'selten', icon: '⭐' },
  { id: 'rare_f35', cat: 'selten', icon: '⭐' },
  { id: 'rare_eurofighter', cat: 'selten', icon: '⭐' },
  { id: 'rare_fa18', cat: 'selten', icon: '⭐' },
  { id: 'rare_p8', cat: 'selten', icon: '⭐' },
  { id: 'rare_kc46', cat: 'selten', icon: '⭐' },
  { id: 'rare_kc135', cat: 'selten', icon: '⭐' },
  { id: 'rare_e6mercury', cat: 'selten', icon: '⭐' },
  { id: 'rare_nasa', cat: 'selten', icon: '⭐' },
  // Seltenheiten-Sammlung: Anzahl statt Einzeltyp, siehe ACH_MILESTONE_IDS weiter unten.
  { id: 'rare_collection_1', cat: 'selten', icon: '🏆' },
  { id: 'rare_collection_5', cat: 'selten', icon: '🏆' },
  { id: 'rare_collection_10', cat: 'selten', icon: '🏆' },
  { id: 'rare_collection_20', cat: 'selten', icon: '🏆' },

  { id: 'night_watchman', cat: 'zeit', icon: '🕒' },
  { id: 'early_bird', cat: 'zeit', icon: '🌅' },
  { id: 'night_owl', cat: 'zeit', icon: '🌙' },

  { id: 'anniversary_1', cat: 'jubilaeen', icon: '🎂' },
  { id: 'anniversary_7', cat: 'jubilaeen', icon: '🎂' },
  { id: 'anniversary_30', cat: 'jubilaeen', icon: '🎂' },
  { id: 'anniversary_100', cat: 'jubilaeen', icon: '🎂' },
  { id: 'anniversary_365', cat: 'jubilaeen', icon: '🎂' },

  { id: 'types_10', cat: 'flugzeugtypen', icon: '✈️' },
  { id: 'types_25', cat: 'flugzeugtypen', icon: '✈️' },
  { id: 'types_50', cat: 'flugzeugtypen', icon: '✈️' },
  { id: 'types_100', cat: 'flugzeugtypen', icon: '✈️' },

  { id: 'aircraft_100', cat: 'gesamtflugzeuge', icon: '📶' },
  { id: 'aircraft_500', cat: 'gesamtflugzeuge', icon: '📶' },
  { id: 'aircraft_1000', cat: 'gesamtflugzeuge', icon: '📶' },
  { id: 'aircraft_2500', cat: 'gesamtflugzeuge', icon: '📶' },
  { id: 'aircraft_5000', cat: 'gesamtflugzeuge', icon: '📶' },
  { id: 'aircraft_10000', cat: 'gesamtflugzeuge', icon: '📶' }
];

// XP-freie "Luftfahrt-Legenden"-Galerie: rein informativ, keine Freischalt-Logik,
// beeinflusst Level/XP nicht. Fuer Flugzeuge, die es nirgendwo auf der Welt mehr
// live zu empfangen gibt (siehe Kommentar bei ACHIEVEMENTS_CATALOG oben). Titel
// von first_concorde/rare_sr71 wurden dafuer bewusst in den i18n-Dateien belassen.
const LEGENDS_CATALOG = [
  { id: 'first_concorde', icon: '✈️', years: '1976–2003' },
  { id: 'rare_sr71', icon: '✈️', years: '1966–1998' },
  { id: 'legend_sprucegoose', icon: '✈️', years: '1947' }
];

function achTitle(id) { return t('ach.' + id); }
function achCatTitle(catId) { return t('achcat.' + catId); }
function achGroupTitle(groupId) { return t('achgroup.' + groupId); }
const RECORD_LABEL_KEYS = {
  max_alt: 'stats.maxAltitude', max_dist: 'stats.maxDistance',
  max_speed: 'stats.maxSpeed', min_alt: 'stats.lowestOverflight'
};
function recordLabel(cat) { return t(RECORD_LABEL_KEYS[cat] || cat); }
function fmtRecordValue(cat, v) {
  if (cat === 'max_dist') return fmtDist(v);
  if (cat === 'max_speed') return fmtSpeed(v);
  return fmtAlt(v);
}

// "First load" flags: on a brand-new browser (empty localStorage), everything the
// backend already unlocked shouldn't all toast at once - only genuinely new events
// (after this first sync) should notify.
let knownAchievementIds = new Set(JSON.parse(localStorage.getItem('knownAchievementIds') || 'null') || []);
let achievementsFirstLoad = localStorage.getItem('knownAchievementIds') === null;
let knownRecordBrokenAt = JSON.parse(localStorage.getItem('knownRecordBrokenAt') || 'null') || {};
let recordsFirstLoad = localStorage.getItem('knownRecordBrokenAt') === null;

// Still no full Web Push / server-side infrastructure - notifications only
// fire while this tab/browser is actually running, covering "I have the
// radar open in the background". But routing a *click* on a notification
// back to the app (focus the open tab, or open one if none is left, then
// select the aircraft) needs the Clients API, which only service workers
// get - a plain page-created `new Notification(...)` has no equivalent.
// So sw.js is registered purely for its 'notificationclick' listener, and
// notifications go through swRegistration.showNotification() once that's
// ready; new Notification() remains the fallback for browsers without
// service worker support (or the brief window before registration
// resolves), with a plain onclick doing the same-tab half of the job.
let notificationsEnabled = localStorage.getItem('notificationsEnabled') === 'true';
let notifiedMilitaryHexes = new Set();
let notifiedEinsatzHexes = new Set();
let swRegistration = null;

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then(reg => { swRegistration = reg; }).catch(() => {});
  // Sent by sw.js's notificationclick handler when the tab it focused was
  // already open (rather than freshly opened via openWindow, which instead
  // carries the hex as a ?focusHex= URL param handled at startup below, since
  // there's no live client yet to postMessage to in that case).
  navigator.serviceWorker.addEventListener('message', event => {
    if (event.data && event.data.type === 'FOCUS_AIRCRAFT' && event.data.hex) selectPlane(event.data.hex);
  });
}

function showBrowserNotification(title, body, hex) {
  if (!notificationsEnabled || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const data = hex ? { hex, url: '/' } : undefined;
  if (swRegistration) {
    swRegistration.showNotification(title, { body, data }).catch(() => {});
    return;
  }
  try {
    const n = new Notification(title, { body, data });
    n.onclick = () => { window.focus(); if (hex) selectPlane(hex); n.close(); };
  } catch (e) { /* ignore */ }
}

function updateNotificationButtons() {
  document.getElementById('notif-toggle').checked = notificationsEnabled;
}

function setNotifications(on) {
  if (typeof Notification === 'undefined') { updateNotificationButtons(); return; }
  if (on && Notification.permission !== 'granted') {
    Notification.requestPermission().then(perm => {
      notificationsEnabled = perm === 'granted';
      localStorage.setItem('notificationsEnabled', notificationsEnabled);
      updateNotificationButtons();
    });
    return;
  }
  notificationsEnabled = on;
  localStorage.setItem('notificationsEnabled', on);
  updateNotificationButtons();
}

function checkMilitaryNotification(a) {
  if (notifiedMilitaryHexes.has(a.hex)) return;
  if (classifyAircraft(a) !== 'militaer') return;
  notifiedMilitaryHexes.add(a.hex);
  const label = (a.flight || a.hex || '').trim();
  showBrowserNotification('🪖 ' + t('notif.militaryDetected'), `${label}${a.t ? ' · ' + a.t : ''}`.trim(), a.hex);
}

function checkEinsatzNotification(a) {
  if (notifiedEinsatzHexes.has(a.hex)) return;
  if (classifyAircraft(a) !== 'einsatz') return;
  notifiedEinsatzHexes.add(a.hex);
  const label = (a.flight || a.hex || '').trim();
  showBrowserNotification('🚑 ' + t('notif.einsatzDetected'), `${label}${a.t ? ' · ' + a.t : ''}`.trim(), a.hex);
}

function showAchievementToast(icon, title, sub, xp) {
  const el = document.createElement('div');
  el.className = 'achievement-toast';
  const xpHtml = xp ? `<div class="toast-xp">+${xp} XP</div>` : '';
  el.innerHTML = `<span class="ach-icon">${icon}</span><div><div class="toast-title">${title}</div><div class="toast-sub">${sub}</div>${xpHtml}</div>`;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 400); }, 4500);
}

// Drill-down navigation: root shows only the category list (icon/title/progress),
// tapping one replaces the whole panel content with just that category - so the
// user is never looking at more than one category's items at once, however many
// categories are unlocked. Mirrors the iOS Settings "push into a screen" pattern.
// Mirrors ACHIEVEMENT_XP in stats-service.py exactly - frozen once shipped, see
// the comment there. Needed client-side for rarity labels on tiles and for
// picking "cheapest still-locked item per category" on the level profile page.
const ACHIEVEMENT_XP = {
  first_helicopter: 20, first_military: 40, first_business: 20,
  first_seaplane: 60, first_rescue_heli: 25, first_firefighter: 50,
  first_lufthansa: 15, first_ryanair: 15, first_emirates: 25,
  first_singapore: 30, first_qantas: 40,
  airlines_100: 100, airlines_250: 250, airlines_500: 500,
  range_100km: 20, range_150km: 35, range_200km: 55,
  range_250km: 80, range_300km: 110, range_400km: 150,
  daily_100: 20, daily_500: 40, daily_1000: 80, daily_2500: 150, daily_5000: 300,
  msg_100000: 20, msg_1000000: 60, msg_10000000: 150, msg_100000000: 400,
  altitude_fl300: 20, altitude_fl400: 35, altitude_fl450: 60,
  lowalt_1000m: 20, lowalt_500m: 35, lowalt_250m: 55, lowalt_100m: 90,
  country_de: 15, country_at: 20, country_ch: 20, country_nl: 20,
  country_gb: 25, country_fr: 25, country_it: 25, country_pl: 25,
  country_es: 30, country_tr: 40, country_ru: 50, country_ae: 60,
  country_us: 70, country_cn: 80, country_jp: 90, countries_50: 300,
  night_watchman: 60, early_bird: 50, night_owl: 100,
  anniversary_1: 50, anniversary_7: 100, anniversary_30: 250,
  anniversary_100: 500, anniversary_365: 1000,
  types_10: 30, types_25: 80, types_50: 180, types_100: 400,
  aircraft_100: 20, aircraft_500: 40, aircraft_1000: 80,
  aircraft_2500: 150, aircraft_5000: 300, aircraft_10000: 600,
  first_a380: 200, first_concorde: 800, rare_a340: 150,
  first_osprey: 250, first_chinook: 100, rare_antonov: 200,
  rare_beluga: 300, rare_dreamlifter: 300, rare_vc25: 800,
  rare_e3sentry: 150, rare_u2: 400, rare_sr71: 1200,
  rare_b2spirit: 600, rare_b52: 200, rare_c17: 80, rare_f35: 150,
  rare_eurofighter: 60, rare_fa18: 120, rare_p8: 150, rare_kc46: 150,
  rare_kc135: 100, rare_e6mercury: 300, rare_nasa: 250,
  rare_collection_1: 50, rare_collection_5: 200,
  rare_collection_10: 450, rare_collection_20: 900
};

function rarityForXp(xp) {
  if (xp >= 800) return t('rarity.legendary');
  if (xp >= 300) return t('rarity.epic');
  if (xp >= 100) return t('rarity.rare');
  if (xp >= 30) return t('rarity.uncommon');
  return t('rarity.common');
}

const ACH_CATEGORY_KIND = {
  flugzeuge: 'chips', selten: 'chips', airlines: 'chips', laender: 'chips',
  empfang: 'ladder', flughoehe: 'ladder', niedrigueberflug: 'ladder',
  flugzeugtypen: 'ladder', gesamtflugzeuge: 'ladder',
  tagesrekorde: 'medals', nachrichten: 'msgbar',
  zeit: 'cards', jubilaeen: 'cards'
};
// Aggregate count milestones (not individual collectibles) get pulled out of the
// chip grid and shown as their own small row above it instead.
const ACH_MILESTONE_IDS = new Set([
  'countries_50', 'airlines_100', 'airlines_250', 'airlines_500',
  'rare_collection_1', 'rare_collection_5', 'rare_collection_10', 'rare_collection_20',
]);
const MEDAL_ICONS = ['🥉', '🥈', '🥇', '🏆', '💎'];
const ACH_MSG_THRESHOLDS = { msg_100000: 100000, msg_1000000: 1000000, msg_10000000: 10000000, msg_100000000: 100000000 };

function chipLabel(a) {
  const shortKey = 'achshort.' + a.id;
  const short = t(shortKey);
  if (short !== shortKey) return short;
  return achTitle(a.id).replace(/^(Erste[rs]?|First)\s+/, '').replace(/\s*\([^)]*\)/, '').replace(/\s+(entdeckt|Spotted)$/, '');
}

let achOpenCategory = null;
let selectedAchChipId = null;
let lastAchUnlockedMap = {};
let lastAchCumMessages = 0;
// Re-rendering the achievements view swaps the whole innerHTML, which loses
// #stats-panel's scroll position - remembered here so going back to the
// category list lands where you left it instead of jumping to the top.
let achListScrollTop = 0;

function openAchCategory(catId) {
  achListScrollTop = document.getElementById('stats-panel').scrollTop;
  achOpenCategory = catId;
  selectedAchChipId = null;
  renderAchievementsView();
  document.getElementById('stats-panel').scrollTop = 0;
}
function closeAchCategory() {
  achOpenCategory = null;
  selectedAchChipId = null;
  renderAchievementsView();
  document.getElementById('stats-panel').scrollTop = achListScrollTop;
}
function selectAchChip(catId, id) {
  const panel = document.getElementById('stats-panel');
  const scrollTop = panel.scrollTop;
  selectedAchChipId = (selectedAchChipId === id) ? null : id;
  renderAchievementsView();
  panel.scrollTop = scrollTop;
}

function renderAchCategoryList(unlockedMap) {
  let lastGroup = null;
  const rowsHtml = ACHIEVEMENT_CATEGORIES.map(cat => {
    const items = ACHIEVEMENTS_CATALOG.filter(a => a.cat === cat.id);
    const unlockedCount = items.filter(a => unlockedMap[a.id]).length;
    const pct = items.length ? Math.round((unlockedCount / items.length) * 100) : 0;
    const groupHeaderHtml = cat.group !== lastGroup ? `<div class="ach-group-title">${achGroupTitle(cat.group)}</div>` : '';
    lastGroup = cat.group;
    return `${groupHeaderHtml}<button class="ach-list-row" onclick="event.stopPropagation(); openAchCategory('${cat.id}')">
      <span>${cat.icon} ${achCatTitle(cat.id)}</span>
      <span class="ach-list-progress">${unlockedCount}/${items.length}<span class="ach-list-progress-track"><span class="ach-list-progress-fill" style="width:${pct}%"></span></span><span class="ach-list-arrow">›</span></span>
    </button>`;
  }).join('');
  // Keine Freischalt-Fortschrittsanzeige hier - die Galerie ist rein informativ
  // und gehoert nicht zum XP-System, siehe LEGENDS_CATALOG weiter oben.
  const legendsRowHtml = `<button class="ach-list-row" onclick="event.stopPropagation(); openAchCategory('__legends__')">
      <span>🏛️ ${t('achcat.legenden')}</span>
      <span class="ach-list-progress">${LEGENDS_CATALOG.length} ${t('legend.count')}<span class="ach-list-arrow">›</span></span>
    </button>`;
  return rowsHtml + legendsRowHtml;
}

function renderLegendsGallery() {
  const cardsHtml = LEGENDS_CATALOG.map(l => `<div class="legend-card">
      <span class="legend-icon">${l.icon}</span>
      <div>
        <div class="legend-title">${achTitle(l.id)}</div>
        <div class="legend-years">${l.years}</div>
        <div class="legend-fact">${t('legend.' + l.id)}</div>
      </div>
    </div>`).join('');
  return `<button class="ach-back-btn" onclick="event.stopPropagation(); closeAchCategory()">← ${t('common.back')}</button>
    <div class="ach-detail-title">🏛️ ${t('achcat.legenden')}</div>
    <div class="ach-detail-progress">${t('legend.intro')}</div>
    ${cardsHtml}`;
}

function renderAchChipGrid(catId, items, unlockedMap) {
  const chips = items.map(a => {
    const u = unlockedMap[a.id];
    const cls = 'ach-chip' + (u ? '' : ' locked') + (selectedAchChipId === a.id ? ' selected' : '');
    return `<div class="${cls}" onclick="event.stopPropagation(); selectAchChip('${catId}','${a.id}')">
      <span class="ach-chip-icon">${a.icon}</span>
      <span class="ach-chip-label">${chipLabel(a)}</span>
    </div>`;
  }).join('');
  const sel = items.find(a => a.id === selectedAchChipId);
  let detailHtml = '';
  if (sel) {
    const u = unlockedMap[sel.id];
    const xp = ACHIEVEMENT_XP[sel.id] || 0;
    // callsign/hex come straight off the ADS-B signal - untrusted, escape before
    // they land in innerHTML. hex links out to planespotters' hex search so a
    // spotted rarity can actually be double-checked (registration/photos), not
    // just noted down; both shown together when available since callsign
    // identifies the specific flight while hex is the permanent aircraft ID.
    const idParts = [];
    if (u.callsign) idParts.push(escapeHtml(u.callsign));
    if (u.hex) idParts.push(`<a href="https://www.planespotters.net/search?q=${encodeURIComponent(u.hex)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${escapeHtml(u.hex.toUpperCase())}</a>`);
    const sub = (u
      ? '✔ ' + t('ach.unlockedOn') + ' ' + new Date(u.unlockedAt * 1000).toLocaleDateString(uiLocale()) + (idParts.length ? ' · ' + idParts.join(' · ') : '')
      : '🔒 ' + t('ach.notDiscoveredYet')) + ` · ${rarityForXp(xp)} · ${xp} XP`;
    detailHtml = `<div class="ach-chip-detail"><span class="ach-chip-detail-icon">${sel.icon}</span><div><div class="ach-chip-detail-title">${chipLabel(sel)}</div><div class="ach-chip-detail-sub">${sub}</div></div></div>`;
  }
  return `<div class="ach-chip-grid">${chips}</div>${detailHtml}`;
}

function renderAchLadder(items, unlockedMap) {
  const rows = items.map(a => {
    const u = unlockedMap[a.id];
    return `<div class="ach-ladder-row${u ? '' : ' locked'}"><span>${achTitle(a.id)} <span class="ach-xp-tag">· ${ACHIEVEMENT_XP[a.id] || 0} XP</span></span><span class="ach-ladder-mark">${u ? '✔' : '🔒'}</span></div>`;
  }).join('');
  return `<div class="ach-ladder">${rows}</div>`;
}

function renderAchMedals(items, unlockedMap) {
  return items.map((a, i) => {
    const u = unlockedMap[a.id];
    const icon = MEDAL_ICONS[i] || '🏅';
    return `<div class="ach-medal-row${u ? '' : ' locked'}"><span class="ach-medal-icon">${icon}</span><span class="ach-medal-title">${achTitle(a.id)} <span class="ach-xp-tag">· ${ACHIEVEMENT_XP[a.id] || 0} XP</span></span><span>${u ? '✔' : ''}</span></div>`;
  }).join('');
}

function renderAchMsgBar(items, unlockedMap, cumMessages) {
  let prevThreshold = 0;
  return items.map(a => {
    const threshold = ACH_MSG_THRESHOLDS[a.id];
    const u = unlockedMap[a.id];
    const pct = u ? 100 : Math.max(0, Math.min(100, Math.round(100 * (cumMessages - prevThreshold) / (threshold - prevThreshold))));
    const mark = u ? '✔' : (pct > 0 ? pct + '%' : '🔒');
    prevThreshold = threshold;
    return `<div class="ach-msgbar-row${u ? '' : ' locked'}"><div class="ach-msgbar-label"><span>${achTitle(a.id)} <span class="ach-xp-tag">· ${ACHIEVEMENT_XP[a.id] || 0} XP</span></span><span>${mark}</span></div><div class="ach-msgbar-track"><div class="ach-msgbar-fill" style="width:${pct}%"></div></div></div>`;
  }).join('');
}

function renderAchCards(items, unlockedMap) {
  return items.map(a => {
    const u = unlockedMap[a.id];
    const cls = u ? 'achievement unlocked' : 'achievement locked';
    const xp = ACHIEVEMENT_XP[a.id] || 0;
    const sub = (u ? new Date(u.unlockedAt * 1000).toLocaleDateString(uiLocale()) : t('ach.notUnlockedYet')) + ` · ${rarityForXp(xp)} · ${xp} XP`;
    return `<div class="${cls}"><span class="ach-icon">${a.icon}</span><div><div class="ach-title">${achTitle(a.id)}</div><div class="ach-sub">${sub}</div></div></div>`;
  }).join('');
}

function renderAchCategoryDetail(catId, unlockedMap, cumMessages) {
  if (catId === '__level__') return renderLevelProfile();
  if (catId === '__legends__') return renderLegendsGallery();
  const cat = ACHIEVEMENT_CATEGORIES.find(c => c.id === catId);
  const allItems = ACHIEVEMENTS_CATALOG.filter(a => a.cat === catId);
  const items = allItems.filter(a => !ACH_MILESTONE_IDS.has(a.id));
  const milestones = allItems.filter(a => ACH_MILESTONE_IDS.has(a.id));
  const unlockedCount = allItems.filter(a => unlockedMap[a.id]).length;
  const kind = ACH_CATEGORY_KIND[catId];

  const milestonesHtml = milestones.map(a => {
    const u = unlockedMap[a.id];
    const xp = ACHIEVEMENT_XP[a.id] || 0;
    const sub = (u ? '✔ ' + new Date(u.unlockedAt * 1000).toLocaleDateString(uiLocale()) : '🔒 ' + t('ach.notReachedYet')) + ` · ${rarityForXp(xp)} · ${xp} XP`;
    return `<div class="ach-milestone-row achievement"><span class="ach-icon">${a.icon}</span><div><div class="ach-title">${achTitle(a.id)}</div><div class="ach-sub">${sub}</div></div></div>`;
  }).join('');

  let bodyHtml;
  if (kind === 'chips') bodyHtml = renderAchChipGrid(catId, items, unlockedMap);
  else if (kind === 'ladder') bodyHtml = renderAchLadder(items, unlockedMap);
  else if (kind === 'medals') bodyHtml = renderAchMedals(items, unlockedMap);
  else if (kind === 'msgbar') bodyHtml = renderAchMsgBar(items, unlockedMap, cumMessages);
  else bodyHtml = renderAchCards(items, unlockedMap);

  return `<button class="ach-back-btn" onclick="event.stopPropagation(); closeAchCategory()">← ${t('common.back')}</button>
    <div class="ach-detail-title">${cat.icon} ${achCatTitle(cat.id)}</div>
    <div class="ach-detail-progress">${unlockedCount}/${allItems.length} ${t('ach.unlocked')}</div>
    ${milestonesHtml}
    ${bodyHtml}`;
}

// Hides the unrelated overview stats (Empfaenger/Rekorde/Top-Listen/Richtung)
// while a Meilenstein-Kategorie or das Radar-Level-Profil offen ist, damit dort
// wirklich nur das steht, worauf man gerade geklickt hat - nicht Statistiken
// obendrueber, die damit gar nichts zu tun haben.
function renderAchievementsView() {
  const container = document.getElementById('s-achievements');
  const overview = document.getElementById('stats-overview');
  const footerNote = document.getElementById('stats-footer-note');
  if (achOpenCategory) {
    container.innerHTML = renderAchCategoryDetail(achOpenCategory, lastAchUnlockedMap, lastAchCumMessages);
    overview.style.display = 'none';
    footerNote.style.display = 'none';
  } else {
    container.innerHTML = renderAchCategoryList(lastAchUnlockedMap);
    overview.style.display = '';
    footerNote.style.display = '';
  }
}

// Closing the stats panel (outside click, toggling it off, switching to
// settings) should reset back to the overview - otherwise reopening it later
// silently drops you back into whatever category/level view you left open.
function resetAchievementsNav() {
  if (achOpenCategory !== null) {
    achOpenCategory = null;
    selectedAchChipId = null;
    renderAchievementsView();
  }
}

let lastLevelInfo = null;

function updateLevelBadge() {
  const el = document.getElementById('level-number');
  if (el && lastLevelInfo) el.textContent = lastLevelInfo.level;
}

function openLevelProfile() {
  const panel = document.getElementById('stats-panel');
  if (!panel.classList.contains('show')) toggleStats();
  achOpenCategory = '__level__';
  selectedAchChipId = null;
  renderAchievementsView();
  document.getElementById('s-achievements').scrollIntoView({ block: 'start' });
}

// Per category: the next not-yet-unlocked item. Tiered categories (ladder/medals/
// msgbar) use catalog order since that's already ascending by threshold; open-ended
// collections (chips/cards, e.g. Laender) have no inherent order, so the cheapest
// locked item stands in as "easiest next win".
function nextSuggestionForCategory(catId, unlockedMap) {
  const items = ACHIEVEMENTS_CATALOG.filter(a => a.cat === catId && !unlockedMap[a.id]);
  if (!items.length) return null;
  const kind = ACH_CATEGORY_KIND[catId];
  if (kind === 'ladder' || kind === 'medals' || kind === 'msgbar') return items[0];
  return items.slice().sort((a, b) => (ACHIEVEMENT_XP[a.id] || 0) - (ACHIEVEMENT_XP[b.id] || 0))[0];
}

function buildXpSuggestions(unlockedMap, limit) {
  const suggestions = ACHIEVEMENT_CATEGORIES
    .map(cat => nextSuggestionForCategory(cat.id, unlockedMap))
    .filter(Boolean);
  suggestions.sort((a, b) => (ACHIEVEMENT_XP[a.id] || 0) - (ACHIEVEMENT_XP[b.id] || 0));
  return suggestions.slice(0, limit || 6);
}

// How close a still-locked achievement is to unlocking, where that's measurable
// from data we already track (a running record or a running count) - not
// meaningful for "first of type" spots (Concorde, Erste Qantas, ...), those stay
// a plain "noch nicht gesichtet".
function achievementProgress(a) {
  const id = a.id;
  const num = parseInt((id.match(/\d+/) || [])[0], 10);
  if (id.startsWith('range_') && !isNaN(num)) {
    const current = lastAchRecords.max_dist ? Math.round(lastAchRecords.max_dist.value) : 0;
    return { current, target: num, unit: 'km' };
  }
  if (id.startsWith('altitude_fl') && !isNaN(num)) {
    const current = lastAchRecords.max_alt ? Math.round(lastAchRecords.max_alt.value) : 0;
    return { current, target: num * 100, unit: 'ft' };
  }
  if (id.startsWith('types_') && !isNaN(num)) {
    return { current: lastProgressCounts.typeCount, target: num, unit: t('ach.unitTypes') };
  }
  if (id.startsWith('aircraft_') && !isNaN(num)) {
    return { current: lastProgressCounts.aircraftCount, target: num, unit: t('ach.unitAircraft') };
  }
  if (id.startsWith('msg_') && !isNaN(num)) {
    return { current: lastAchCumMessages, target: num, unit: t('ach.unitMessages') };
  }
  if (id.startsWith('airlines_') && !isNaN(num)) {
    return { current: lastProgressCounts.airlineCount, target: num, unit: t('ach.unitAirlines') };
  }
  if (id === 'countries_50') {
    return { current: lastProgressCounts.countryCount, target: 50, unit: t('ach.unitCountries') };
  }
  return null;
}

function xpSuggestionSubline(a) {
  const p = achievementProgress(a);
  if (!p) return t('ach.notSpottedYet');
  return `${p.current.toLocaleString(uiLocale())} / ${p.target.toLocaleString(uiLocale())} ${p.unit}`;
}

function renderLevelProfile() {
  const li = lastLevelInfo || { level: 0, maxLevel: 50, totalXp: 0, currentLevelXp: 0, nextLevelXp: 5, xpToNext: 5, bonusXp: 0 };
  const totalCount = ACHIEVEMENTS_CATALOG.length;
  const unlockedCount = Object.keys(lastAchUnlockedMap).length;
  const pct = totalCount ? Math.round(100 * unlockedCount / totalCount) : 0;
  const maxed = li.nextLevelXp == null;
  const barPct = maxed ? 100 : Math.round(100 * (li.totalXp - li.currentLevelXp) / (li.nextLevelXp - li.currentLevelXp));
  const barMaxXp = maxed ? li.totalXp : li.nextLevelXp;
  const closeToNext = !maxed && barPct >= 70;

  const suggestions = buildXpSuggestions(lastAchUnlockedMap, 6);
  const suggestionsHtml = suggestions.length
    ? suggestions.map(a => `<div class="xp-suggestion-row"><span>☐ ${a.icon} ${achTitle(a.id)}<span class="xp-suggestion-sub">${xpSuggestionSubline(a)}</span></span><span class="xp-suggestion-value">+${ACHIEVEMENT_XP[a.id] || 0} XP</span></div>`).join('')
    : `<div class="xp-suggestion-row" style="opacity:.6">${t('ach.allUnlocked')}</div>`;

  return `<button class="ach-back-btn" onclick="closeAchCategory()">← ${t('common.back')}</button>
    <div class="level-profile">
      <div class="level-profile-title">🛰️ ${t('level.badgeLabel')} ${li.level}</div>
      <div class="level-profile-sub">${t('level.operator')}</div>
      <div class="level-profile-bar-track"><div class="level-profile-bar-fill" style="width:${barPct}%"></div></div>
      <div class="level-profile-xp">${li.totalXp.toLocaleString(uiLocale())} / ${barMaxXp.toLocaleString(uiLocale())} ${t('level.experience')}</div>
      <div class="level-profile-achcount">${unlockedCount} / ${totalCount} ${t('level.achievements')} <span class="level-profile-pct">· ${pct}%</span></div>
      ${maxed
        ? `<div class="level-profile-maxed">${t('level.maxLevelReached')}${li.bonusXp > 0 ? ` · +${li.bonusXp.toLocaleString(uiLocale())} ${t('level.bonusExperience')}` : ''}</div>`
        : closeToNext
          ? `<div class="level-profile-next-title">🎯 ${t('level.closeToLevel')} ${li.level + 1}</div>
             <div class="level-profile-next">${t('level.stillNeed')} ${li.xpToNext.toLocaleString(uiLocale())} ${t('level.experience')}</div>`
          : `<div class="level-profile-next-title">${t('level.nextLevel')}</div>
             <div class="level-profile-next">${t('level.levelWord')} ${li.level + 1} · ${t('level.stillNeedLower')} ${li.xpToNext.toLocaleString(uiLocale())} ${t('level.experience')}</div>`}
      <div class="level-profile-sources-title">${t('level.xpSources')}</div>
      ${suggestionsHtml}
    </div>`;
}

let lastAchRecords = {};
let lastProgressCounts = { countryCount: 0, airlineCount: 0, typeCount: 0, aircraftCount: 0 };

function renderAchievements(unlockedList, cumMessages, levelInfo, records, progressCounts) {
  const unlockedMap = {};
  unlockedList.forEach(u => { unlockedMap[u.id] = u; });
  lastAchUnlockedMap = unlockedMap;
  lastAchCumMessages = cumMessages || 0;
  lastLevelInfo = levelInfo || null;
  lastAchRecords = records || {};
  lastProgressCounts = progressCounts || lastProgressCounts;
  updateLevelBadge();
  renderAchievementsView();
}

// Station name (e.g. the MLAT/aggregator callsign) comes from the operator's own
// docker-compose STATION_NAME env var, not from anything hardcoded in the app -
// on someone else's deployment this shows their own name instead. Fetched once,
// since it never changes at runtime.
async function loadStationName() {
  try {
    const res = await fetch('/stats-api/station', { cache: 'no-store' });
    const d = await res.json();
    if (d.name) {
      document.getElementById('status-station').textContent = d.name;
      document.getElementById('status-station-wrap').style.display = '';
    }
  } catch (e) { /* optional, ignore failures */ }
}

// Reads CHANGELOG.md directly (the same file served at /CHANGELOG.md, so this
// works whether or not the checkout is ever pushed to a git remote) and renders
// it in-app instead of just linking out to the raw file. Fetched once at load;
// hand-rolled parser since the format is entirely our own (# title, intro
// paragraph, ## version headers, - bullet items), not general markdown.
let changelogHtml = null;

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Builds a link to Wikipedia's "jump to article if there's a close match, else
// show search results" endpoint for an aircraft. Prefers the free-text
// description (a.desc, e.g. "AIRBUS HELICOPTERS EC135") as the search term
// when there is one - it disambiguates far better than the bare ICAO type
// code alone. Verified live: the 4-char code by itself can collide with
// completely unrelated topics for some types - "EC35" (the EC135's actual
// ICAO designator) matches a Chinese EV van and asteroid list pages on
// dewiki before it ever gets near a helicopter, whereas "AIRBUS HELICOPTERS
// EC135" lands squarely on the right article. The type database often packs
// several variants into one desc, joined by slashes - EC35 itself is really
// "AIRBUS HELICOPTERS EC-135/635" - so everything from the first "/" onward
// is cut before anything else runs, leaving just the one variant instead of
// diluting the query with its siblings. Raw strings like "AIRBUS A-321neo"
// still fail to match as-is (Wikipedia titles it without the hyphen), so the
// hyphen between a short letter prefix and digits gets stripped
// ("A-321neo" -> "A321neo") - manufacturer casing turned out not to matter.
// Parenthetical qualifiers like "(long wing)" are dropped too, since they
// don't appear in Wikipedia's titles and only dilute the match.
// Falls back to the ICAO code only when there's no description at all, with
// "aircraft"/"Flugzeug" appended to steer the search toward aviation -
// without that, an ambiguous short code like the EC35 case above would
// return unrelated results instead of the aircraft. (Deliberately not
// appended when a.desc IS available and used above: verified live that it
// actually breaks the exact-redirect match for codes that already resolve
// perfectly on their own, e.g. "B738 Flugzeug" no longer jumps straight to
// the Boeing 737 article the way bare "B738" does - but since this is now
// only a fallback for the rare case of a missing description, that no
// longer applies to those already-working codes.)
// &ns0=1 restricts results to the main article namespace so Talk/User/
// Category pages can't drown out the actual aircraft article - harmless for
// the exact-redirect case too, since go=Go's exact-title match ignores it.
// MANUFACTURER_REBRANDS swaps a current manufacturer name in the type
// database for an older one Wikipedia's redirects were actually written
// against - verified live for "AIRBUS HELICOPTERS" -> "Eurocopter" (the
// pre-2014 name): "Eurocopter EC135" redirects straight to the article with
// no search stop at all, where "AIRBUS HELICOPTERS EC135" never did. Checked
// this against all 9 EC-xx/H160/Tiger designators sharing that prefix in the
// type database - it either resolves the same exact redirect (EC120, EC135)
// or is at worst equally good as a plain search term for the rest, and for
// one (H160, which never actually carried the Eurocopter name - it launched
// after the 2014 rebrand) it even turned a previously empty ns0 search into
// a correct top hit, so nothing regresses. Only ever add an entry here after
// checking it the same way - the wrong old name for a type would actively
// hurt the search instead of helping it.
const MANUFACTURER_REBRANDS = [
  [/\bAIRBUS HELICOPTERS\b/gi, 'Eurocopter'],
];

// Small/kit manufacturers whose Wikipedia titles put a hyphen between the
// model's letter prefix and its number ("Aeroprakt A-22") where the type
// database has none ("AEROPRAKT A22"). Deliberately a per-manufacturer
// allowlist, NOT a blanket "letter+number gets a hyphen" rule - checked that
// broadly first and it's actively harmful for the established programs
// already working well without one: "Airbus A-320" (hyphenated) resolves to
// the more general "Airbus-A320-Familie" instead of the specific "Airbus
// A320" article the unhyphenated form already hits exactly, and "Cessna
// C-172" doesn't redirect any better than "Cessna C172" (neither does).
// Verified live for AEROPRAKT specifically: "Aeroprakt A22" stays stuck on
// the search page, "Aeroprakt A-22" redirects straight to the article. Only
// ever add a manufacturer here after checking it the same way.
const HYPHENATE_MODEL_FOR = ['AEROPRAKT'];
// Turns a fully-uppercase word (manufacturer/model names straight from the
// type database, e.g. "BOEING") into title case ("Boeing"). Only touches a
// letters-only run that's *whitespace*-delimited on both sides (start/end of
// string count too) - not \b, which a hyphen also counts as: "EC-135" would
// otherwise see "EC" as its own \b-delimited word (a hyphen isn't a \w
// character) and title-case just that half, leaving "Ec-135" behind, broken
// by the hyphen-digit step below into "Ec135". Model codes like "A320" or
// "MD-11" are never touched either way (digit right after the letters, no
// whitespace to delimit a match) - mangling their case risks the exact
// redirect match below. Requires 3+ letters, not 2+: resolveAircraftDesc()
// below produces strings like "Eurocopter EC 145", where a 2+ minimum would
// catch the standalone "EC" (space-delimited on both sides there, unlike
// "EC135") and mangle it into "Ec" - harmless for the actual redirect
// (verified case-insensitive either way) but wrong in the UI, which shows
// this exact string. Checked the type database for other short
// manufacturer-prefix-plus-space-plus-number patterns this might affect -
// none found, so 3+ costs nothing while fixing the EC case. Verified this
// doesn't actually change any go=Go outcome by itself even for the words it
// does touch (Wikipedia's redirect matching is already case-insensitive -
// "BOEING 737 MAX" and "Boeing 737 MAX" land on the exact same article), but
// it's likewise never worse, so there's no reason not to - and full-text
// search (the fallback when there's no exact redirect) can still be
// case-sensitive in ways go=Go isn't.
function toTitleCase(s) {
  return s.replace(/(^|\s)([A-ZÀ-ÖØ-Þ]{3,})(?=\s|$)/g, (m, pre, w) => pre + w.charAt(0) + w.slice(1).toLowerCase());
}

// Fallback for aircraft with an ICAO type designator (a.t) but no free-text
// description at all (seen live: Christoph 82, an EC145 rescue helicopter,
// briefly had "t":"EC45" with no "desc" yet - a.desc isn't guaranteed to
// arrive in the same poll as a.t). "Eurocopter EC " + the model number
// verified live to redirect straight to the article, same as the full
// manufacturer name does elsewhere in this file.
// Deliberately NOT a generic "EC + prepend a 1" rule: that pattern (EC20 ->
// 120, EC30 -> 130, EC35 -> 135, EC45 -> 145) only holds because those four
// dropped a leading "1" to fit the 4-character ICAO code. EC25 breaks it -
// verified live that "Eurocopter EC 125" has no article, because the real
// aircraft behind that code is the EC225 (civil) or EC725 (military), not
// EC125 - dropped a leading "2" or "7", not "1". Since the code alone can't
// tell those two apart, EC25 is left out here rather than guessing one.
const ICAO_HELICOPTER_NUMBERS = { EC20: '120', EC30: '130', EC35: '135', EC45: '145' };
function resolveAircraftDesc(a) {
  if (a.desc) return a.desc;
  const t = (a.t || '').toUpperCase();
  return ICAO_HELICOPTER_NUMBERS[t] ? `Eurocopter EC ${ICAO_HELICOPTER_NUMBERS[t]}` : null;
}
// 737 MAX sub-variants need two entirely different tricks per language,
// because dewiki and enwiki structure this family differently - not just a
// different search string. enwiki gives MAX 7/8/9/10 each their own real
// article ("Boeing_737_MAX_8"), so keeping the number and letting go=Go do
// its normal exact-title match already lands perfectly - the generic
// MAX-number-stripping below would only throw that away. dewiki instead
// covers the whole family in one "Boeing 737" article, with named sections
// per variant (id="Boeing_737_Max_8") - go=Go has no way to jump to a
// section, only a whole page, so the fix there is to bypass search
// entirely and link straight to "Boeing_737#Boeing_737_Max_8". Both
// verified live. Scoped to the 4 numbers actually in the type database
// (B37M/B38M/B39M/B3XM) rather than matching any digit - an unrecognized
// future variant falls through to the generic MAX-stripping further down
// instead of guessing a section/article that might not exist.
const B737_MAX_NUMBERS = ['7', '8', '9', '10'];
function wikiTypeUrl(icaoType, desc) {
  const path = currentLang === 'de' ? 'de.wikipedia.org/wiki/Spezial:Suche' : 'en.wikipedia.org/wiki/Special:Search';
  let cleaned = (desc || '').replace(/\/.*$/, '');
  for (const [from, to] of MANUFACTURER_REBRANDS) cleaned = cleaned.replace(from, to);
  cleaned = toTitleCase(cleaned);
  // Early return, same reason the MAX case below has one: the general
  // hyphen-digit REMOVAL step further down (A-321neo -> A321neo, verified
  // correct for the established programs) would otherwise immediately undo
  // the hyphen just inserted here.
  for (const mfr of HYPHENATE_MODEL_FOR) {
    const mfrTitleCase = mfr.charAt(0) + mfr.slice(1).toLowerCase();
    const re = new RegExp(`\\b${mfr}\\s+([A-Za-z]{1,3})(\\d{1,3})\\b`, 'i');
    if (re.test(cleaned)) {
      const hyphenated = cleaned.replace(re, `${mfrTitleCase} $1-$2`).replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
      return `https://${path}?search=${encodeURIComponent(hyphenated)}&go=Go&ns0=1`;
    }
  }
  const maxMatch = cleaned.match(/\bBoeing 737 MAX (\d+)\b/i);
  if (maxMatch && B737_MAX_NUMBERS.includes(maxMatch[1])) {
    const n = maxMatch[1];
    return currentLang === 'de'
      ? `https://de.wikipedia.org/wiki/Boeing_737#Boeing_737_Max_${n}`
      : `https://en.wikipedia.org/wiki/Boeing_737_MAX_${n}`;
  }
  cleaned = cleaned
    .replace(/\([^)]*\)/g, '')
    .replace(/\b([A-Za-z]{1,3})-(\d)/g, '$1$2')
    // Trailing sub-variant number after a named suffix like "MAX", for any
    // MAX variant NOT covered by the exact section/article link above -
    // verified live this is safe ONLY for that specific case: an unrecognized
    // "Boeing 737 MAX <n>" has no article/section of its own and stays stuck
    // on the search page, but "Boeing 737 MAX" (no number) redirects
    // straight to the general family article. Deliberately not a general
    // "strip any trailing number" rule - checked that broadly against every
    // other trailing-number pattern in the type database (A350-900/
    // A350-1000, A320neo, ...) and those already resolve to their own more
    // specific exact redirect, so stripping their number would only make
    // the match worse, not better.
    .replace(/\bMAX\s+\d+\s*$/i, 'MAX')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned) {
    return `https://${path}?search=${encodeURIComponent(cleaned)}&go=Go&ns0=1`;
  }
  const suffix = currentLang === 'de' ? 'Flugzeug' : 'aircraft';
  const query = icaoType ? `${icaoType} ${suffix}` : '';
  return `https://${path}?search=${encodeURIComponent(query)}&go=Go&ns0=1`;
}

function parseChangelogMd(text) {
  let html = '';
  let inList = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('# ')) continue;
    if (line.startsWith('## ')) {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<div class="changelog-version">${escapeHtml(line.slice(3))}</div>`;
    } else if (line.startsWith('- ')) {
      if (!inList) { html += '<ul class="changelog-list">'; inList = true; }
      html += `<li>${escapeHtml(line.slice(2))}</li>`;
    } else {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<div class="changelog-intro">${escapeHtml(line)}</div>`;
    }
  }
  if (inList) html += '</ul>';
  return html;
}

function renderChangelogPanel() {
  document.getElementById('panel-changelog').innerHTML = `<button class="ach-back-btn" onclick="closeChangelogView()">← ${t('common.back')}</button>
    <div class="changelog-view">
      <div class="changelog-title">${t('changelog.title')}</div>
      ${changelogHtml || `<div class="changelog-intro">${t('common.loading')}</div>`}
    </div>`;
}

// English changelog entries only exist from the point i18n shipped onward (older
// entries stay German-only, as decided) - fall back to the German file if an
// English one doesn't exist yet for some reason.
async function loadChangelog() {
  const file = currentLang === 'en' ? '/CHANGELOG.en.md' : '/CHANGELOG.md';
  try {
    let res = await fetch(file, { cache: 'no-store' });
    if (!res.ok && file !== '/CHANGELOG.md') res = await fetch('/CHANGELOG.md', { cache: 'no-store' });
    const text = await res.text();
    changelogHtml = parseChangelogMd(text);
    if (document.getElementById('panel-changelog').classList.contains('show')) renderChangelogPanel();
  } catch (e) {
    changelogHtml = `<div class="changelog-intro">${t('changelog.loadError')}</div>`;
  }
}

// Reuses the same list<->detail swap already used for plane selection - the
// changelog is app-wide info, not a station statistic, so it doesn't belong
// nested inside the stats panel underneath unrelated sections.
function openChangelogView() {
  if (selectedHex) closeDetail();
  document.getElementById('panel-list').classList.add('hidden');
  document.getElementById('sidebar').classList.add('changelog-open');
  renderChangelogPanel();
  document.getElementById('panel-changelog').classList.add('show');
  if (sidebarCollapsed) toggleSidebar();
  const dot = document.getElementById('update-dot');
  if (dot && !dot.hidden) {
    localStorage.setItem('dismissedUpdateVersion', dot.dataset.remoteVersion || '');
    dot.hidden = true;
  }
}

// Simple numeric semver-ish comparison, good enough for our X.Y.Z scheme.
function isNewerVersion(remote, local) {
  const r = remote.split('.').map(Number);
  const l = local.split('.').map(Number);
  for (let i = 0; i < Math.max(r.length, l.length); i++) {
    const rv = r[i] || 0, lv = l[i] || 0;
    if (rv !== lv) return rv > lv;
  }
  return false;
}

// Client-side only, no backend involved: reads the changelog straight off GitHub's
// main branch. Deliberately just a pointer to "go read the changelog" - no
// auto-update, no version caching. Fails silently (offline, rate-limited, GitHub
// unreachable) since this is a nice-to-have, not core functionality.
async function checkForUpdate() {
  try {
    const res = await fetch('https://raw.githubusercontent.com/unLieb/easyradar/main/html/CHANGELOG.md', { cache: 'no-store' });
    if (!res.ok) return;
    const text = await res.text();
    const match = text.match(/^##\s+([\d.]+)/m);
    if (!match) return;
    const remoteVersion = match[1];
    if (!isNewerVersion(remoteVersion, APP_VERSION)) return;
    if (localStorage.getItem('dismissedUpdateVersion') === remoteVersion) return;
    const dot = document.getElementById('update-dot');
    dot.dataset.remoteVersion = remoteVersion;
    dot.title = t('changelog.updateAvailable').replace('{version}', remoteVersion);
    dot.hidden = false;
  } catch (e) { /* offline or blocked - not critical, just skip */ }
}

function closeChangelogView() {
  document.getElementById('panel-changelog').classList.remove('show');
  document.getElementById('sidebar').classList.remove('changelog-open');
  document.getElementById('panel-list').classList.remove('hidden');
}

let achievementsFetchInFlight = false;

async function fetchAndRenderAchievements() {
  if (achievementsFetchInFlight) return;
  achievementsFetchInFlight = true;
  try {
    const res = await fetch('/stats-api/achievements', { cache: 'no-store' });
    const d = await res.json();
    const unlocked = d.unlocked || [];
    const records = d.records || {};

    for (const u of unlocked) {
      if (!knownAchievementIds.has(u.id)) {
        knownAchievementIds.add(u.id);
        if (!achievementsFirstLoad) {
          const meta = ACHIEVEMENTS_CATALOG.find(a => a.id === u.id);
          if (meta) {
            showAchievementToast(meta.icon, t('ach.toastUnlocked'), achTitle(u.id), ACHIEVEMENT_XP[u.id] || 0);
            showBrowserNotification('🎯 ' + t('ach.toastUnlocked'), achTitle(u.id));
          }
        }
      }
    }
    achievementsFirstLoad = false;
    localStorage.setItem('knownAchievementIds', JSON.stringify([...knownAchievementIds]));

    for (const cat in records) {
      const rec = records[cat];
      if (rec.brokenAt && knownRecordBrokenAt[cat] !== rec.brokenAt) {
        if (!recordsFirstLoad) {
          showAchievementToast('🏆', t('ach.newRecord'), `${recordLabel(cat)}: ${fmtRecordValue(cat, rec.value)}`);
        }
        knownRecordBrokenAt[cat] = rec.brokenAt;
      }
    }
    recordsFirstLoad = false;
    localStorage.setItem('knownRecordBrokenAt', JSON.stringify(knownRecordBrokenAt));

    renderAchievements(unlocked, d.messagesAccumulated || 0, d.levelInfo, records, {
      countryCount: d.countryCount || 0, airlineCount: d.airlineCount || 0,
      typeCount: d.typeCount || 0, aircraftCount: d.aircraftCount || 0
    });
  } catch (e) { /* achievements optional, ignore failures */ }
  finally { achievementsFetchInFlight = false; }
}

// Counts count as "about average" within the larger of these two bands - a flat
// minimum so 20 vs 21 never reads as a change on the small military/Einsatz
// numbers, and a percentage so it also holds for the total aircraft count.
const TREND_TOLERANCE_REL = 0.15;
const TREND_TOLERANCE_MIN = 2;

// Sets a count and, for the Today range (the backend only sends `trend` then),
// the ▲/▼/＝ marker comparing it with the average day by the same time of day.
// No marker when the backend has too little history for that metric.
function setCountWithTrend(id, count, trend, metric) {
  const el = document.getElementById(id);
  el.textContent = count != null ? count : '—';
  if (!trend) return;
  const mark = document.createElement('span');
  mark.className = 'trend-mark';
  const base = trend[metric];
  if (count != null && base) {
    const diff = count - base.avg;
    const tolerance = Math.max(TREND_TOLERANCE_MIN, base.avg * TREND_TOLERANCE_REL);
    const kind = diff > tolerance ? 'up' : diff < -tolerance ? 'down' : 'same';
    mark.classList.add(kind);
    mark.textContent = kind === 'up' ? '▲' : kind === 'down' ? '▼' : '=';
    const tip = t('stats.trend.' + kind, {
      window: trend.window, time: trend.asOf, days: base.days,
      avg: base.avg.toLocaleString(uiLocale(), { maximumFractionDigits: 1 })
    });
    mark.title = tip;
    mark.setAttribute('aria-label', tip);
  }
  el.appendChild(mark);
}

async function fetchAndRenderDbStats() {
  try {
    const range = statsRange;
    const res = await fetch(`/stats-api/summary?range=${range}`, { cache: 'no-store' });
    const d = await res.json();
    // The range can be switched while this request is in flight (and the periodic
    // refresh keeps firing them); a slow answer for the old range must not
    // overwrite the newer one, which briefly showed e.g. "All time" numbers
    // under the "Today" tab.
    if (range !== statsRange) return;

    setCountWithTrend('s-uniquecount', d.uniqueCount, d.trend, 'uniqueCount');
    setCountWithTrend('s-militarycount', d.militaryCount, d.trend, 'militaryCount');
    setCountWithTrend('s-einsatzcount', d.einsatzCount, d.trend, 'einsatzCount');
    document.getElementById('s-msgstoday-row').style.display = d.messagesToday != null ? 'flex' : 'none';
    document.getElementById('s-msgstoday').textContent = d.messagesToday != null ? d.messagesToday.toLocaleString(uiLocale()) : '—';
    document.getElementById('s-avgdist').textContent = d.avgDist != null ? fmtDist(d.avgDist) : '—';
    document.getElementById('s-avgalt').textContent = d.avgAlt != null ? fmtAlt(d.avgAlt) : '—';
    // "Ø/Tag" records are an average of daily maxima, not tied to one specific
    // flight, so there's no callsign to show in parentheses for that range.
    const withCs = (val, cs, fmt) => val == null ? '—' : (cs ? `${fmt(val)} (${cs})` : fmt(val));
    document.getElementById('s-maxalt').textContent = d.maxAlt ? withCs(d.maxAlt.value, d.maxAlt.callsign, fmtAlt) : '—';
    document.getElementById('s-minalt').textContent = d.minAlt ? withCs(d.minAlt.value, d.minAlt.callsign, fmtAlt) : '—';
    document.getElementById('s-maxspeed').textContent = d.maxSpeed ? withCs(d.maxSpeed.value, d.maxSpeed.callsign, fmtSpeed) : '—';
    document.getElementById('s-maxdist').textContent = d.maxDist ? withCs(d.maxDist.value, d.maxDist.callsign, fmtDist) : '—';

    document.getElementById('s-toptypes').innerHTML = barListHtml(d.topTypes);
    document.getElementById('s-topcallsigns').innerHTML = barListHtml(d.topCallsigns);
    if (d.topAirlineCodes) renderAirlineList(d.topAirlineCodes);

    // A callsign (flight number) maps 1:1 to an aircraft on any given day, so
    // in a single-day range every count here is just 1 - the "most frequent
    // callsigns" list is only meaningful over "all time", where it counts the
    // days a callsign was seen and recurring ones (rescue/police flights that
    // keep the same callsign daily, unlike airline flight numbers) rise to
    // the top. Top types / top airlines don't have this problem (many
    // aircraft share a type or an airline prefix within one day), so those
    // stay visible in every range.
    document.getElementById('s-topcallsigns-section').style.display = statsRange === 'alltime' ? '' : 'none';

    const avgdayNote = document.getElementById('s-avgday-note');
    if (statsRange === 'avgday') {
      if (!d.dayCount) {
        avgdayNote.textContent = t('stats.notEnoughData');
      } else {
        const since = new Date(d.sinceDate + 'T00:00:00').toLocaleDateString(uiLocale());
        avgdayNote.textContent = t('stats.sinceDate', { date: since });
      }
      avgdayNote.style.display = 'block';
    } else {
      avgdayNote.style.display = 'none';
    }

    if (d.directions) renderDirectionChart(d.directions);

    if (d.rangeOutline) {
      rangeOutlineData = d.rangeOutline;
      rangeOutlineBucketDeg = d.rangeBucketDeg || 5;
      updateRangeOutline();
    }
  } catch (e) { /* db stats optional, ignore failures */ }

  fetchAndRenderAchievements();
}

function renderDirectionChart(directions) {
  const container = document.getElementById('s-directions');
  const dirs = ['N', 'E', 'S', 'W'];
  const vals = dirs.map(d => directions[d]).filter(v => v != null);
  const maxVal = vals.length ? Math.max(...vals) : 0;

  if (maxVal <= 0) {
    container.innerHTML = `<div style="font-size:12px; color:var(--text-muted); text-align:center; padding:8px 0;">${t('stats.noDirectionData')}</div>`;
    return;
  }

  const cx = 135, cy = 122, hubR = 24, maxBarLen = 54, gap = 12;
  const colors = { N: '#1a73e8', E: '#4caf50', S: '#ff9800', W: '#9575cd' };

  let bars = '', labels = '';
  dirs.forEach(d => {
    const val = directions[d];
    if (val == null) return;
    const barLen = Math.max(18, (val / maxVal) * maxBarLen);
    let x1, y1, x2, y2, letterX, letterY, valueX, valueY;
    if (d === 'N') {
      x1 = cx; y1 = cy - hubR; x2 = cx; y2 = cy - hubR - barLen;
      letterX = valueX = cx; letterY = y2 - gap - 12; valueY = letterY + 17;
    } else if (d === 'S') {
      x1 = cx; y1 = cy + hubR; x2 = cx; y2 = cy + hubR + barLen;
      letterX = valueX = cx; letterY = y2 + gap + 12; valueY = letterY + 17;
    } else if (d === 'E') {
      x1 = cx + hubR; y1 = cy; x2 = cx + hubR + barLen; y2 = cy;
      letterX = valueX = x2 + gap + 16; letterY = cy - 6; valueY = cy + 13;
    } else {
      x1 = cx - hubR; y1 = cy; x2 = cx - hubR - barLen; y2 = cy;
      letterX = valueX = x2 - gap - 16; letterY = cy - 6; valueY = cy + 13;
    }
    bars += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${colors[d]}" stroke-width="7" stroke-linecap="round"/>`;
    labels += `<text x="${letterX}" y="${letterY}" text-anchor="middle" font-size="15" font-weight="700" fill="var(--text)">${d}</text>`;
    labels += `<text x="${valueX}" y="${valueY}" text-anchor="middle" font-size="13" fill="var(--text-muted)">${fmtDist(val)}</text>`;
  });

  const svg = `<svg width="100%" viewBox="0 0 270 254">
    ${bars}
    <circle cx="${cx}" cy="${cy}" r="${hubR}" fill="var(--card)" stroke="var(--border)" stroke-width="1.5"/>
    <text x="${cx}" y="${cy + 7}" text-anchor="middle" font-size="19">📡</text>
    ${labels}
  </svg>`;

  container.innerHTML = `<div style="display:flex; justify-content:center; padding:4px 0; margin:0 -14px;">${svg}</div>`;
}

// Guards against overlapping calls: setInterval doesn't wait for a slow previous
// tick to finish, and if refresh() (or fetchAndRenderAchievements below) is still
// mid-flight when the next tick fires, two concurrent runs can both pass a
// "already notified?" check before either has recorded it, firing duplicate
// notifications for the same event.
let refreshInFlight = false;

async function refresh() {
  if (refreshInFlight) return;
  refreshInFlight = true;
  try {
  let data;
  try {
    const res = await fetch('/data/aircraft.json', { cache: 'no-store' });
    reloadIfSessionExpired(res);
    data = await res.json();
    setAdsbOnline(true);
    lastRefreshTime = Date.now();
  } catch (e) {
    setAdsbOnline(false);
    return;
  }

  if (externalEnabled) await fetchExternal();
  fetchReceiverStats();

  const seen = new Set();
  const withPos = [];
  const localHexes = new Set();
  window.currentAircraft = {};

  for (const a of data.aircraft) {
    localHexes.add(a.hex);
    if (a.lat == null || a.lon == null) continue;
    window.currentAircraft[a.hex] = a;
    checkMilitaryNotification(a);
    checkEinsatzNotification(a);
    a._external = false;
    if (matchesFilterAndSearch(a) || a.hex === selectedHex) {
      seen.add(a.hex);
      withPos.push(a);
      buildOrUpdateMarker(a, false);
    }
  }

  if (externalEnabled) {
    for (const a of externalAircraft) {
      if (localHexes.has(a.hex) || a.lat == null || !withinRadius(a)) continue;
      window.currentAircraft[a.hex] = a;
      checkMilitaryNotification(a);
      checkEinsatzNotification(a);
      a._external = true;
      if (matchesFilterAndSearch(a) || a.hex === selectedHex) {
        seen.add(a.hex);
        withPos.push(a);
        buildOrUpdateMarker(a, true);
      }
    }
  }

  const localVisible = withPos.filter(a => !a._external);
  const mlatCount = localVisible.filter(a => a.mlat && a.mlat.length > 0).length;
  document.getElementById('s-mlat').textContent = localVisible.length
    ? `${mlatCount} / ${localVisible.length} (${Math.round(100 * mlatCount / localVisible.length)}%)`
    : '—';
  fetchAndRenderDbStats();

  for (const hex in markers) {
    if (!seen.has(hex)) {
      map.removeLayer(markers[hex]);
      delete markers[hex];
      if (trails[hex]) { trails[hex].forEach(seg => map.removeLayer(seg)); delete trails[hex]; delete trailPoints[hex]; }
    }
  }

  withPos.sort((a, b) => haversine(SITE_LAT, SITE_LON, a.lat, a.lon) - haversine(SITE_LAT, SITE_LON, b.lat, b.lon));
  lastWithPos = withPos;
  if (radarScopeActive) updateRadarScopeAircraft(withPos);
  renderList(withPos);

  if (selectedHex && seen.has(selectedHex)) { showDetail(selectedHex); }
  else if (selectedHex) closeDetail();
  } finally {
    refreshInFlight = false;
  }
}

function renderList(withPos) {
  setStatusValue('status-count', withPos.length);
  const list = document.getElementById('panel-list');
  list.innerHTML = '';
  // Caps how many new (uncached) callsigns can start a route lookup per render
  // pass, so a burst of dozens of aircraft at once doesn't fire dozens of
  // parallel requests at api.adsbdb.com - the rest simply get picked up on the
  // next poll cycle a few seconds later, once earlier lookups have resolved.
  let newRouteFetches = 0;
  for (const a of withPos) {
    const row = document.createElement('div');
    row.className = 'plane-row';
    row.dataset.hex = a.hex;
    const flag = flagForHex(a.hex);
    const cls = classifyAircraft(a);
    const callsignClass = cls === 'militaer' ? ' callsign-mil' : (cls === 'einsatz' ? ' callsign-einsatz' : '');
    const cs = (a.flight || '').trim();
    if (cs && routeCache[cs] === undefined && !routeFetchInFlight.has(cs) && newRouteFetches < 5) {
      warmRouteCache(cs);
      newRouteFetches++;
    }
    const routeInfo = cs ? routeDisplayInfo(cs, a) : null;
    const accentClass = rowAccentClass(a);
    if (accentClass) row.classList.add(accentClass);
    const resolvedDesc = resolveAircraftDesc(a);
    // Callsign/type come straight off the ADS-B broadcast itself (spoofable by
    // anyone with a transmitter in range) and route text from the ADSBDB API -
    // both untrusted, so they're escaped before landing in innerHTML.
    row.innerHTML = `
      <div class="info">
        <div class="callsign${callsignClass}">${flag}${isFavorite(a.hex) ? '<span class="star on">★</span>' : ''}${escapeHtml((a.flight || a.hex || '—').trim())}${isRareAircraft(a) ? `<span class="rare-badge" title="${t('list.rareAircraft')}">⭐</span>` : ''}${a._external ? `<span class="external-tag">${t('list.externalTag')}</span>` : ''}</div>
        <div class="type">${(resolvedDesc || a.t) ? `<a href="${wikiTypeUrl(a.t, resolvedDesc)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${escapeHtml(a.t || t('common.unknownType'))}</a>` : escapeHtml(t('common.unknownType'))}</div>
      </div>
      <div class="route"${routeInfo ? ` title="${escapeHtml(routeInfo.full)}"` : ''}>${routeInfo ? escapeHtml(routeInfo.display) : ''}</div>
      <div class="metrics">
        <div class="alt">${vRateArrow(a)}${fmtAlt(a.alt_baro)}</div>
        <div>${fmtDist(haversine(SITE_LAT, SITE_LON, a.lat, a.lon))}</div>
      </div>`;
    row.onclick = () => selectPlane(a.hex);
    if (radarScopeActive) {
      row.onmouseenter = () => { radarScopeHoveredHex = a.hex; };
      row.onmouseleave = () => { if (radarScopeHoveredHex === a.hex) radarScopeHoveredHex = null; };
    }
    list.appendChild(row);
  }
}

// Everything below reads translated strings (achievement titles, legend, list
// rows, ...) during its very first render, so it has to wait for locale data to
// actually be loaded - otherwise the first paint would briefly show raw
// translation keys instead of text.
initI18n().then(() => {
  if (sidebarCollapsed) {
    document.getElementById('sidebar').classList.add('collapsed');
    document.getElementById('app').classList.add('collapsed');
    document.getElementById('collapse-btn').innerHTML = '&#9654;';
  }
  updateMapThemeButtons();
  updateNotificationButtons();
  updateSpeedUnitButtons();
  updateAltUnitButtons();
  updateRangeUnitButtons();
  updateTrailButtons();
  updateTrailsShowAllButtons();
  updateExternalButtons();
  updateRadiusUI();
  updateRadiusRingButtons();
  updateRadiusRing();
  if (radarScopeActive) {
    // radar-scope-swapped is what actually shows the scope instead of the map -
    // without the intro animation it has to be set here.
    document.getElementById('app').classList.add('radar-mode', 'radar-scope-swapped');
    document.getElementById('radar-mode-btn-float').classList.add('active');
    radarScopeSweepVisible = true;
    resizeRadarScopeCanvas();
    initRadarScopeMap().then(resizeRadarScopeCanvas);
    startRadarScopeLoop();
  }
  initRadarScopeRange();
  updateRangeOutlineButtons();
  updateRangeOutlineFillButtons();
  updateAirportButtons();
  if (showAirports) setAirports(true);
  updateStatsRangeButtons();
  updateMarkerSizeButtons();
  updateRememberViewButtons();
  updateSidebarAutoCollapseButtons();
  updateAnimationsButtons();
  document.body.classList.toggle('no-animations', !animationsEnabled);
  updatePhotosEnabledButtons();
  updateRefreshRateButtons();
  document.getElementById('app-version').textContent = 'v' + APP_VERSION;
  renderLegend();
  loadStationName();
  loadChangelog();
  checkForUpdate();
  loadSession();
  // sw.js's notificationclick handler opens a fresh tab (no easyRADAR tab was
  // left open) via clients.openWindow(`/?focusHex=...`) rather than
  // postMessage, since there's no existing page to message yet - pick that up
  // here once the first refresh() has populated window.currentAircraft, then
  // strip it from the URL so a later reload/share of the link doesn't
  // re-trigger it.
  refresh().then(() => {
    const params = new URLSearchParams(location.search);
    const focusHex = params.get('focusHex');
    if (focusHex) {
      selectPlane(focusHex.toLowerCase());
      params.delete('focusHex');
      const qs = params.toString();
      history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
    }
  });
  refreshTimer = setInterval(refresh, refreshRateMs);
});
