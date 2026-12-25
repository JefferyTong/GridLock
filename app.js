import { CATEGORIES, normalizeRecords, analyzeRecords, formatNumber } from './analysis.js';

const API = 'https://data.cityofchicago.org/resource/v6vf-nfxy.json';
const CARTO_BASEMAP_KEY = 'cb1_5v41_1_00d28f2ed6da5ef64dd010ae';
const CITY_CENTER = [41.8781, -87.6298];
const $ = id => document.getElementById(id);
const state = {
  records: [], clusters: [], map: null, markerLayer: null, selectedId: null,
  loaded: false, loadedCategories: new Set(), rejected: {}, capped: [],
  lastLoadAt: null, summary: null, loadWarning: '', querySnapshot: null
};

const today = new Date();
$('endDate').value = localDate(today);
initMap();
bindUI();
updateSelectedCount();

function localDate(date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function dateFromDaysAgo(days) {
  const [year, month, day] = localDate(new Date()).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day - days)).toISOString().slice(0, 10);
}

function selectedCategories() {
  return [...document.querySelectorAll('.category-option input:checked')].map(input => input.value);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

// The City stores addresses in capitals: "1200 W 63RD ST" becomes "1200 W 63rd St".
function friendlyAddress(address) {
  return String(address).toLowerCase()
    .replace(/(^|[\s\-/(])([a-z])/g, (_, before, letter) => before + letter.toUpperCase());
}

function plural(count, word) {
  return `${formatNumber(count)} ${word}${count === 1 ? '' : 's'}`;
}

function listText(items) {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

function dateText(timestamp) {
  if (!Number.isFinite(timestamp)) return 'unknown date';
  return new Date(timestamp).toLocaleDateString(undefined, { timeZone: 'America/Chicago', year: 'numeric', month: 'short', day: 'numeric' });
}

function setStatus(message, mode = '') {
  const el = $('statusMessage');
  el.className = `status-message ${mode}`;
  el.textContent = message;
}

function setError(message) {
  $('errorBanner').hidden = !message;
  $('errorBanner').textContent = message || '';
}

function setWarning(message) {
  $('warningBanner').hidden = !message;
  $('warningBanner').textContent = message || '';
}

function updateSelectedCount() {
  $('selectedCount').textContent = `${selectedCategories().length} selected`;
}

function initMap() {
  if (!window.L) {
    setError('The map didn’t load. Check your connection, then refresh the page.');
    return;
  }

  state.map = L.map('map', { zoomControl: true, scrollWheelZoom: true, preferCanvas: true }).setView(CITY_CENTER, 11);

  addBasemap();

  state.markerLayer = L.layerGroup().addTo(state.map);
}

// CARTO's colorful Voyager style. If none of its tiles arrive, switch to
// OpenStreetMap so visitors still get a map.
function addBasemap() {
  const osmCredit = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
  let loaded = 0;
  let failed = 0;

  const carto = L.tileLayer(`https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(CARTO_BASEMAP_KEY)}`, {
    attribution: `${osmCredit} &copy; <a href="https://carto.com/attributions">CARTO</a>`,
    subdomains: 'abcd',
    maxZoom: 20
  });

  carto.on('tileload', () => { loaded++; });
  carto.on('tileerror', () => {
    failed++;
    if (loaded || failed < 3 || !state.map.hasLayer(carto)) return;
    state.map.removeLayer(carto);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: osmCredit,
      maxNativeZoom: 19,
      maxZoom: 20
    }).addTo(state.map);
  });

  carto.addTo(state.map);
}

function bindUI() {
  document.querySelectorAll('.category-option input').forEach(input => input.addEventListener('change', () => {
    updateSelectedCount();
    if (state.loaded) renderDashboard();
  }));

  ['startDate', 'endDate', 'recordLimit', 'excludeDuplicates'].forEach(id => $(id).addEventListener('change', () => {
    if (state.loaded) renderDashboard();
  }));

  $('radius').addEventListener('input', () => $('radiusValue').textContent = `${$('radius').value} m`);
  $('episodeGap').addEventListener('input', () => $('gapValue').textContent = `${$('episodeGap').value} days`);
  $('radius').addEventListener('change', reanalyzeCurrentRecords);
  $('episodeGap').addEventListener('change', reanalyzeCurrentRecords);
  $('recurringOnly').addEventListener('change', renderDashboard);

  $('excludeDuplicates').addEventListener('change', () => {
    if (state.loaded) setStatus('Choose “Show the reports” to apply the duplicates setting.');
  });

  $('mapMetric').addEventListener('change', renderDashboard);
  $('rankMode').addEventListener('change', renderDashboard);

  document.querySelectorAll('[data-range]').forEach(button => button.addEventListener('click', () => {
    document.querySelectorAll('[data-range]').forEach(item => item.classList.remove('active'));
    button.classList.add('active');

    const range = button.dataset.range;
    $('startDate').value = range === 'all' ? '2021-01-01' : dateFromDaysAgo(Number(range));
    $('endDate').value = localDate(new Date());

    if (state.loaded) renderDashboard();
  }));

  $('loadData').addEventListener('click', loadData);
  $('resetFilters').addEventListener('click', resetFilters);
  $('fitMap').addEventListener('click', fitMapToResults);
}

function resetFilters() {
  document.querySelectorAll('.category-option input').forEach(input => input.checked = true);

  $('startDate').value = '2021-01-01';
  $('endDate').value = localDate(new Date());
  $('radius').value = '40';
  $('radiusValue').textContent = '40 m';
  $('episodeGap').value = '60';
  $('gapValue').textContent = '60 days';
  $('excludeDuplicates').checked = true;
  $('recurringOnly').checked = false;
  $('recordLimit').value = '10000';
  $('mapMetric').value = 'persistence';
  $('rankMode').value = 'persistence';

  document.querySelectorAll('[data-range]').forEach(button => button.classList.toggle('active', button.dataset.range === 'all'));

  updateSelectedCount();

  if (state.loaded) {
    renderDashboard();
    setStatus('Everything is back to the starting settings. Choose “Show the reports” to refresh the map.');
  }
}

async function loadData() {
  const categories = selectedCategories();
  const start = $('startDate').value;
  const end = $('endDate').value;
  const maxRows = Number($('recordLimit').value);

  if (!categories.length) {
    setError('Pick at least one kind of report.');
    return;
  }

  if (!start || !end || start > end) {
    setError('Check the dates. The “From” date needs to be on or before the “To” date.');
    return;
  }

  if (new Date(end) > new Date()) {
    setError('The “To” date can’t be in the future.');
    return;
  }

  setError('');
  setWarning('');
  state.loadWarning = '';

  const button = $('loadData');
  button.disabled = true;
  button.textContent = 'Gathering reports…';

  $('dataTimestamp').textContent = '';
  setStatus('Asking the City for the latest reports…', 'loading');

  const rawRows = [];
  const capped = [];

  try {
    for (let i = 0; i < categories.length; i++) {
      const key = categories[i];

      setStatus(`Gathering reports: ${CATEGORIES[key].label.toLowerCase()} (${i + 1} of ${categories.length})`, 'loading');

      const result = await fetchCategory(key, start, end, maxRows);
      rawRows.push(...result.records);

      if (result.capped) capped.push(CATEGORIES[key].label);
    }

    setStatus('Putting everything on the map…', 'loading');
    await yieldToBrowser();

    const normalized = normalizeRecords(rawRows, {
      excludeDuplicates: $('excludeDuplicates').checked
    });

    state.records = normalized.records;
    state.rejected = normalized.rejected;
    state.loadedCategories = new Set(categories);
    state.capped = capped;

    reanalyzeCurrentRecords(false);
    state.loaded = true;
    state.lastLoadAt = new Date();

    const rejectedTotal = Object.values(state.rejected).reduce((sum, value) => sum + value, 0);
    const warningParts = [];

    if (capped.length) {
      warningParts.push(`There were more reports than we loaded for ${listText(capped.map(label => label.toLowerCase()))}. You’re seeing the newest ${maxRows.toLocaleString()} of each, so older waves may be missing. To see more, raise the number under “More options.”`);
    }

    if (rejectedTotal) {
      const reasons = [
        [state.rejected.duplicateFlagged, 'marked as duplicates by the City'],
        [state.rejected.duplicateRows, 'listed twice'],
        [state.rejected.invalidCoordinates, 'missing a location'],
        [state.rejected.invalidDate, 'missing a date'],
        [state.rejected.outsideBounds, 'outside Chicago']
      ].filter(([count]) => count).map(([count, reason]) => `${count.toLocaleString()} ${reason}`);
      warningParts.push(`We left out ${plural(rejectedTotal, 'report')}: ${listText(reasons)}.`);
    }

    state.loadWarning = warningParts.join(' ');
    state.querySnapshot = {
      start,
      end,
      maxRows,
      excludeDuplicates: $('excludeDuplicates').checked
    };

    renderDashboard();

    $('dataTimestamp').textContent = `Updated ${state.lastLoadAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;

    setStatus(`Here are ${plural(state.records.length, 'report')} from Chicago neighbors. Choose a dot to learn more.`);

  } catch (error) {
    console.error(error);
    setStatus('The reports didn’t load', 'error');

    setError(`${error instanceof TypeError ? 'We couldn’t reach the City’s data site.' : error.message} Try again in a minute, or load fewer reports under “More options.”`);

    $('dataTimestamp').textContent = '';

  } finally {
    button.disabled = false;
    button.textContent = 'Show the reports';
  }
}

async function fetchCategory(key, start, end, maxRows) {
  const type = CATEGORIES[key].type;

  const nextDay = new Date(`${end}T00:00:00Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);

  const endExclusive = `${nextDay.toISOString().slice(0, 10)}T00:00:00`;
  const escapedType = type.replace(/'/g, "''");

  const where = `sr_type = '${escapedType}' AND created_date >= '${start}T00:00:00' AND created_date < '${endExclusive}' AND latitude IS NOT NULL AND longitude IS NOT NULL`;

  const select = [
    'sr_number',
    'sr_type',
    'status',
    'origin',
    'created_date',
    'closed_date',
    'street_address',
    'zip_code',
    'latitude',
    'longitude',
    'ward',
    'community_area',
    'duplicate',
    'parent_sr_number',
    'legacy_record',
    'owner_department'
  ].join(',');

  const params = new URLSearchParams({
    '$select': select,
    '$where': where,
    '$order': 'created_date DESC',
    '$limit': String(maxRows)
  });

  const response = await fetch(`${API}?${params.toString()}`, {
    headers: { Accept: 'application/json' }
  });

  if (!response.ok) {
    if (response.status === 429) {
      throw new Error('The City’s data site is busy right now.');
    }

    throw new Error(`The City’s data site had a problem sending ${CATEGORIES[key].label.toLowerCase()} (error ${response.status}).`);
  }

  const records = await response.json();

  if (!Array.isArray(records)) {
    throw new Error('The City’s data site sent something we couldn’t read.');
  }

  let capped = false;

  if (records.length === maxRows) {
    const probe = new URLSearchParams({
      '$select': 'sr_number',
      '$where': where,
      '$order': 'created_date DESC',
      '$limit': '1',
      '$offset': String(maxRows)
    });

    const probeResponse = await fetch(`${API}?${probe.toString()}`, {
      headers: { Accept: 'application/json' }
    });

    if (!probeResponse.ok) {
      throw new Error(`The City’s data site had a problem sending ${CATEGORIES[key].label.toLowerCase()} (error ${probeResponse.status}).`);
    }

    capped = (await probeResponse.json()).length > 0;
  }

  return {
    records: records.map(row => ({ ...row, _category: key })),
    capped
  };
}

function yieldToBrowser() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

function reanalyzeCurrentRecords(updateStatus = true) {
  const { clusters, summary } = analyzeRecords(state.records, {
    radiusM: Number($('radius').value),
    episodeGapDays: Number($('episodeGap').value)
  });

  state.clusters = clusters;
  state.summary = summary;

  renderDashboard();

  if (updateStatus && state.loaded) {
    setStatus(`Regrouped the reports into ${plural(clusters.length, 'spot')}.`);
  }
}

function activeClusters() {
  const selected = new Set(selectedCategories());
  const loaded = new Set(state.loadedCategories);

  return state.clusters.filter(cluster =>
    selected.has(cluster.category) && loaded.has(cluster.category)
  );
}

function renderWarnings() {
  const messages = [];

  if (state.loadWarning) messages.push(state.loadWarning);

  const missing = selectedCategories().filter(key => !state.loadedCategories.has(key));

  if (missing.length) {
    messages.push(`${listText(missing.map(key => CATEGORIES[key].label))} ${missing.length === 1 ? 'isn’t' : 'aren’t'} loaded yet. Choose “Show the reports” to add ${missing.length === 1 ? 'it' : 'them'}.`);
  }

  if (state.querySnapshot) {
    const changed =
      $('startDate').value !== state.querySnapshot.start ||
      $('endDate').value !== state.querySnapshot.end ||
      Number($('recordLimit').value) !== state.querySnapshot.maxRows ||
      $('excludeDuplicates').checked !== state.querySnapshot.excludeDuplicates;

    if (changed) {
      messages.push('You’ve changed the settings, but the map still shows the earlier ones. Choose “Show the reports” to update it.');
    }
  }

  setWarning(messages.join(' '));
}

function renderDashboard() {
  if (!state.loaded) return;

  const clusters = activeClusters();

  renderWarnings();

  const selectedKeys = new Set(selectedCategories());
  const records = state.records.filter(record => selectedKeys.has(record.category));
  const recurring = clusters.filter(cluster => cluster.recurring);
  const after = clusters.reduce((sum, cluster) => sum + cluster.afterClosureCount, 0);
  const anomalyCount = clusters.filter(cluster => cluster.anomalyCandidate).length;
  const closureValues = records.map(record => record.closureDays).filter(value => value !== null);
  const medianClosure = median(closureValues);

  $('stats').hidden = false;
  $('metricRequests').textContent = formatNumber(records.length);
  $('metricLocations').textContent = formatNumber(clusters.length);
  $('metricRecurring').textContent = formatNumber(recurring.length);
  $('metricAfterClose').textContent = formatNumber(after);
  $('metricAnomalies').textContent = formatNumber(anomalyCount);
  $('metricClosure').textContent = medianClosure === null ? '–' : `${medianClosure.toFixed(1)} days`;

  const visible = clusters.filter(cluster => !$('recurringOnly').checked || cluster.recurring);

  $('mapCount').textContent = plural(visible.length, 'spot');

  renderMap(visible);
  renderTop(visible);

  if (state.selectedId && visible.some(cluster => cluster.id === state.selectedId)) {
    selectCluster(state.selectedId, false);
  } else {
    clearDetail();
  }
}

function metricValue(cluster, metric) {
  if (metric === 'reports') return cluster.reports;
  if (metric === 'afterClosure') return cluster.afterClosureCount;
  if (metric === 'anomaly') return cluster.anomalyZ === null ? 0 : Math.max(0, cluster.anomalyZ);

  return cluster.persistenceIndex;
}

function renderMap(clusters) {
  if (!state.map || !state.markerLayer) return;

  state.markerLayer.clearLayers();

  const metric = $('mapMetric').value;

  for (const cluster of clusters) {
    const value = metricValue(cluster, metric);

    const radius = metric === 'reports'
      ? Math.max(4, Math.min(15, 4 + Math.sqrt(value) * 1.1))
      : metric === 'anomaly'
        ? Math.max(4, Math.min(15, 4 + value * 2.2))
        : Math.max(4, Math.min(15, 4 + value / 10));

    const marker = L.circleMarker([cluster.lat, cluster.lon], {
      radius,
      color: cluster.anomalyCandidate ? '#17324d' : '#fff',
      weight: cluster.anomalyCandidate ? 2.4 : 1.3,
      fillColor: cluster.color,
      fillOpacity: metric === 'anomaly' && !cluster.anomalyCandidate ? .38 : .86
    });

    marker.bindPopup(`
      <div class="popup-title">${escapeHtml(friendlyAddress(cluster.address))}</div>
      <div>${escapeHtml(cluster.label)}: ${plural(cluster.reports, 'report')} in ${plural(cluster.episodeCount, 'wave')}</div>
      <div>Repeat score: ${cluster.persistenceIndex.toFixed(0)} out of 100</div>
      ${cluster.anomalyCandidate ? '<div>Stands out from similar spots</div>' : ''}
    `);

    marker.on('click', () => selectCluster(cluster.id));
    state.markerLayer.addLayer(marker);
  }

  if (clusters.length) fitMapToResults();
}

function fitMapToResults() {
  if (!state.markerLayer || !state.map) return;

  const layers = state.markerLayer.getLayers();

  if (!layers.length) {
    state.map.setView(CITY_CENTER, 11);
    return;
  }

  const bounds = L.featureGroup(layers).getBounds();

  if (bounds.isValid()) {
    state.map.fitBounds(bounds.pad(.12), { maxZoom: 14 });
  }
}

function rankScore(cluster, mode) {
  if (mode === 'anomaly') return cluster.anomalyZ === null ? -Infinity : cluster.anomalyZ;
  if (mode === 'afterClosure') return cluster.afterClosureCount;
  if (mode === 'episodes') return cluster.episodeCount;
  if (mode === 'reports') return cluster.reports;

  return cluster.persistenceIndex;
}

function renderTop(clusters) {
  const mode = $('rankMode').value;

  const ordered = [...clusters]
    .sort((a, b) => rankScore(b, mode) - rankScore(a, mode) || b.reports - a.reports)
    .slice(0, 15);

  const container = $('topLocations');

  container.innerHTML = '';
  container.classList.toggle('empty-list', !ordered.length);

  if (!ordered.length) {
    container.innerHTML = '<div class="empty-state">Nothing matches these choices. Try more kinds of reports or a longer stretch of time.</div>';
    return;
  }

  ordered.forEach(cluster => {
    const button = document.createElement('button');

    button.type = 'button';
    button.className = 'location-row';
    button.dataset.id = cluster.id;

    const value = rankScore(cluster, mode);

    const units = {
      persistence: 'out of 100',
      anomaly: 'above typical',
      afterClosure: 'after closing',
      episodes: value === 1 ? 'wave' : 'waves',
      reports: value === 1 ? 'report' : 'reports'
    };

    const valueText = value === -Infinity ? '–'
      : mode === 'persistence' ? value.toFixed(0)
        : mode === 'anomaly' ? value.toFixed(1)
          : formatNumber(value);

    const unitText = value === -Infinity ? 'too few to compare' : mode === 'anomaly' && value <= 0 ? 'typical or below' : units[mode];

    button.innerHTML = `<span><span class="location-name">${escapeHtml(friendlyAddress(cluster.address))}</span><span class="location-meta"><i class="category-swatch inline ${cluster.category}"></i>${escapeHtml(cluster.label)}: ${plural(cluster.reports, 'report')} in ${plural(cluster.episodeCount, 'wave')}</span></span><span class="location-value">${escapeHtml(valueText)}<small>${unitText}</small></span>`;

    button.addEventListener('click', () => selectCluster(cluster.id));
    container.appendChild(button);
  });
}

function selectCluster(id, scroll = true) {
  const cluster = state.clusters.find(item => item.id === id);

  if (!cluster) return;

  state.selectedId = id;

  document.querySelectorAll('.location-row').forEach(row =>
    row.classList.toggle('selected', row.dataset.id === id)
  );

  const sameDay = dateText(cluster.first) === dateText(cluster.last);
  const when = sameDay ? `on ${dateText(cluster.first)}` : `between ${dateText(cluster.first)} and ${dateText(cluster.last)}`;
  const maxReports = Math.max(1, ...cluster.episodes.map(episode => Number(episode.reportCount) || 0));

  $('detailTitle').textContent = friendlyAddress(cluster.address);
  $('detailTitle').className = 'street-sign';
  $('detailSubtitle').textContent = `Neighbors made ${plural(cluster.reports, 'report')} here ${when}, in ${plural(cluster.episodeCount, 'wave')}. Kind of report: ${cluster.label.toLowerCase()}.${cluster.afterClosureCount ? ` ${plural(cluster.afterClosureCount, 'report')} came in after an earlier one was closed.` : ''}`;

  const waves = cluster.episodes.map(episode => {
    const count = Number(episode.reportCount) || 0;
    const first = dateText(episode.first);
    const last = dateText(episode.last);

    return `<li><span>${first === last ? first : `${first} to ${last}`}</span><span class="episode-bar-wrap" aria-hidden="true"><span class="episode-bar ${cluster.category}" style="width:${count / maxReports * 100}%"></span></span><span>${plural(count, 'report')}</span></li>`;
  }).join('');

  $('detailContent').innerHTML = `
    <p class="episode-heading">Waves of reports</p>
    <ol class="episode-list">${waves}</ol>
    <p class="evidence-note">A new wave starts after more than ${$('episodeGap').value} days without a report. These reports are all within ${cluster.radiusM} meters of the first one, so some may be about different things nearby.</p>
  `;

  if (scroll) {
    $('detailCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  if (state.map) {
    state.map.setView([cluster.lat, cluster.lon], Math.max(state.map.getZoom(), 15));
  }
}

function clearDetail() {
  state.selectedId = null;

  $('detailTitle').textContent = 'Get to know a spot';
  $('detailTitle').className = '';
  $('detailSubtitle').textContent = 'Choose a dot on the map or a spot from the list to see its story over time.';
  $('detailContent').innerHTML = '';
}

function median(values) {
  if (!values.length) return null;

  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}
