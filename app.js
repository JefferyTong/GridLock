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
function selectedCategories() { return [...document.querySelectorAll('.category-option input:checked')].map(input => input.value); }
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}
function medianText(value, suffix = '') { return value === null || value === undefined ? '—' : `${Number(value).toFixed(1)}${suffix}`; }
function dateText(timestamp) {
  if (!Number.isFinite(timestamp)) return '—';
  return new Date(timestamp).toLocaleDateString(undefined, { timeZone: 'America/Chicago', year: 'numeric', month: 'short', day: 'numeric' });
}
function setStatus(message, mode = '') {
  const el = $('statusMessage');
  el.className = `status-message ${mode}`;
  el.innerHTML = `<span class="status-indicator"></span>${escapeHtml(message)}`;
}
function setError(message) { $('errorBanner').hidden = !message; $('errorBanner').textContent = message || ''; }
function setWarning(message) { $('warningBanner').hidden = !message; $('warningBanner').textContent = message || ''; }
function updateSelectedCount() { $('selectedCount').textContent = `${selectedCategories().length} selected`; }

function initMap() {
  if (!window.L) {
    setError('The map library did not load. Check your connection and reload.');
    return;
  }

  state.map = L.map('map', {
    zoomControl: true,
    scrollWheelZoom: true
  }).setView(CITY_CENTER, 11);

  L.tileLayer(
    `https://basemaps.cartocdn.com/rastertiles/light_all/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(CARTO_BASEMAP_KEY)}`,
    {
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
      maxNativeZoom: 18,
      maxZoom: 20
    }
  ).addTo(state.map);

  state.markerLayer = L.layerGroup().addTo(state.map);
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
    if (state.loaded) setStatus('Duplicate filter changed. Reload data to rebuild the analysis with this setting.');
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
  $('downloadClusters').addEventListener('click', downloadClusters);
  $('downloadRecords').addEventListener('click', downloadRecords);
}

function resetFilters() {
  document.querySelectorAll('.category-option input').forEach(input => input.checked = true);
  $('startDate').value = '2021-01-01';
  $('endDate').value = localDate(new Date());
  $('radius').value = '40'; $('radiusValue').textContent = '40 m';
  $('episodeGap').value = '60'; $('gapValue').textContent = '60 days';
  $('excludeDuplicates').checked = true;
  $('recurringOnly').checked = false;
  $('recordLimit').value = '10000';
  $('mapMetric').value = 'persistence';
  $('rankMode').value = 'persistence';
  document.querySelectorAll('[data-range]').forEach(button => button.classList.toggle('active', button.dataset.range === 'all'));
  updateSelectedCount();
  if (state.loaded) { renderDashboard(); setStatus('Controls reset. Load data to apply the new date, duplicate, and category selections.'); }
}

async function loadData() {
  const categories = selectedCategories();
  const start = $('startDate').value;
  const end = $('endDate').value;
  const maxRows = Number($('recordLimit').value);
  if (!categories.length) { setError('Select at least one request type.'); return; }
  if (!start || !end || start > end) { setError('Choose a valid date window. The start date must be on or before the end date.'); return; }
  if (new Date(end) > new Date()) { setError('The end date cannot be in the future.'); return; }

  setError(''); setWarning(''); state.loadWarning = '';
  const button = $('loadData'); button.disabled = true; button.textContent = 'Loading public records…';
  $('dataTimestamp').textContent = 'QUERYING CHICAGO 311';
  setStatus('Starting Chicago 311 query…', 'loading');
  const rawRows = []; const capped = [];
  try {
    for (let i = 0; i < categories.length; i++) {
      const key = categories[i];
      setStatus(`Fetching ${CATEGORIES[key].label.toLowerCase()} · ${i + 1} of ${categories.length}`, 'loading');
      const result = await fetchCategory(key, start, end, maxRows);
      rawRows.push(...result.records);
      if (result.capped) capped.push(CATEGORIES[key].label);
    }

    setStatus('Cleaning records and building approximate location histories…', 'loading');
    await yieldToBrowser();
    const normalized = normalizeRecords(rawRows, { excludeDuplicates: $('excludeDuplicates').checked });
    state.records = normalized.records;
    state.rejected = normalized.rejected;
    state.loadedCategories = new Set(categories);
    state.capped = capped;
    reanalyzeCurrentRecords(false);
    state.loaded = true;
    state.lastLoadAt = new Date();

    const rejectedTotal = Object.values(state.rejected).reduce((sum, value) => sum + value, 0);
    const warningParts = [];
    if (capped.length) warningParts.push(`The per-type limit was reached for ${capped.join(', ')}. These categories show only the newest ${maxRows.toLocaleString()} records in the selected date window; their recurrence results are sample-limited.`);
    if (rejectedTotal) warningParts.push(`${rejectedTotal.toLocaleString()} rows were excluded during cleaning (${state.rejected.duplicateFlagged.toLocaleString()} duplicate-flagged, ${state.rejected.invalidCoordinates.toLocaleString()} invalid-coordinate, ${state.rejected.invalidDate.toLocaleString()} invalid-date, ${state.rejected.outsideBounds.toLocaleString()} outside study bounds, ${state.rejected.duplicateRows.toLocaleString()} duplicate IDs).`);
    state.loadWarning = warningParts.join(' ');
    state.querySnapshot = { start, end, maxRows, excludeDuplicates: $('excludeDuplicates').checked };
    renderDashboard();
    $('dataTimestamp').textContent = `UPDATED ${state.lastLoadAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    setStatus(`Analyzed ${formatNumber(state.records.length)} usable requests across ${categories.length} request type${categories.length === 1 ? '' : 's'}.`);
  } catch (error) {
    console.error(error);
    setStatus('Could not load Chicago 311 data', 'error');
    setError(`${error.message || 'A network or API error occurred.'} The site queries the public Chicago Socrata API directly from your browser. Try a smaller record limit or retry later.`);
    $('dataTimestamp').textContent = 'LOAD FAILED';
  } finally {
    button.disabled = false; button.innerHTML = '<span class="button-icon">↻</span> Load and analyze 311 data';
  }
}

async function fetchCategory(key, start, end, maxRows) {
  const type = CATEGORIES[key].type;
  const nextDay = new Date(`${end}T00:00:00Z`); nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const endExclusive = `${nextDay.toISOString().slice(0, 10)}T00:00:00`;
  const escapedType = type.replace(/'/g, "''");
  const where = `sr_type = '${escapedType}' AND created_date >= '${start}T00:00:00' AND created_date < '${endExclusive}' AND latitude IS NOT NULL AND longitude IS NOT NULL`;
  const select = [
    'sr_number', 'sr_type', 'status', 'origin', 'created_date', 'closed_date',
    'street_address', 'zip_code', 'latitude', 'longitude', 'ward', 'community_area',
    'duplicate', 'parent_sr_number', 'legacy_record', 'owner_department'
  ].join(',');
  const params = new URLSearchParams({
    '$select': select, '$where': where, '$order': 'created_date DESC',
    '$limit': String(maxRows)
  });
  const response = await fetch(`${API}?${params.toString()}`, { headers: { Accept: 'application/json' } });
  if (!response.ok) {
    if (response.status === 429) throw new Error('Chicago’s open-data API is temporarily rate-limiting requests. Wait briefly and retry.');
    throw new Error(`Chicago’s 311 API returned HTTP ${response.status} while loading ${CATEGORIES[key].label.toLowerCase()}.`);
  }
  const records = await response.json();
  if (!Array.isArray(records)) throw new Error('The 311 API returned an unexpected response format.');
  let capped = false;
  if (records.length === maxRows) {
    const probe = new URLSearchParams({ '$select': 'sr_number', '$where': where, '$order': 'created_date DESC', '$limit': '1', '$offset': String(maxRows) });
    const probeResponse = await fetch(`${API}?${probe.toString()}`, { headers: { Accept: 'application/json' } });
    if (!probeResponse.ok) throw new Error(`Could not check whether the ${CATEGORIES[key].label.toLowerCase()} result was truncated (HTTP ${probeResponse.status}).`);
    capped = (await probeResponse.json()).length > 0;
  }
  return { records: records.map(row => ({ ...row, _category: key })), capped };
}

function yieldToBrowser() { return new Promise(resolve => setTimeout(resolve, 0)); }

function reanalyzeCurrentRecords(updateStatus = true) {
  const { clusters, summary } = analyzeRecords(state.records, {
    radiusM: Number($('radius').value),
    episodeGapDays: Number($('episodeGap').value)
  });
  state.clusters = clusters;
  state.summary = summary;
  renderDashboard();
  if (updateStatus) setStatus(`Recomputed ${formatNumber(clusters.length)} location clusters from the records already loaded.`);
}

function activeClusters() {
  const selected = new Set(selectedCategories());
  const loaded = new Set(state.loadedCategories);
  return state.clusters.filter(cluster => selected.has(cluster.category) && loaded.has(cluster.category));
}

function renderWarnings() {
  const messages = [];
  if (state.loadWarning) messages.push(state.loadWarning);
  const missing = selectedCategories().filter(key => !state.loadedCategories.has(key));
  if (missing.length) messages.push(`You selected ${missing.map(key => CATEGORIES[key].label).join(', ')}, but those categories were not part of the last data load. Click “Load and analyze 311 data” to include them.`);
  if (state.querySnapshot) {
    const changed = $('startDate').value !== state.querySnapshot.start || $('endDate').value !== state.querySnapshot.end || Number($('recordLimit').value) !== state.querySnapshot.maxRows || $('excludeDuplicates').checked !== state.querySnapshot.excludeDuplicates;
    if (changed) messages.push('The date window, record limit, or duplicate setting has changed since the last data load. The displayed results still reflect the previous query until you reload.');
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

  $('metricRequests').textContent = formatNumber(records.length);
  $('metricLocations').textContent = formatNumber(clusters.length);
  $('metricRecurring').textContent = formatNumber(recurring.length);
  $('metricAfterClose').textContent = formatNumber(after);
  $('metricAnomalies').textContent = formatNumber(anomalyCount);
  $('metricClosure').textContent = medianClosure === null ? '—' : `${medianClosure.toFixed(1)}d`;

  const visible = clusters.filter(cluster => !$('recurringOnly').checked || cluster.recurring);
  $('mapCount').textContent = `${formatNumber(visible.length)} clusters`;
  renderMap(visible);
  renderTop(visible);
  if (state.selectedId && visible.some(cluster => cluster.id === state.selectedId)) selectCluster(state.selectedId, false);
  else clearDetail();
  $('downloadClusters').disabled = clusters.length === 0;
  $('downloadRecords').disabled = records.length === 0;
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
      radius, color: cluster.anomalyCandidate ? '#8c5528' : '#fff',
      weight: cluster.anomalyCandidate ? 2.4 : 1.3,
      fillColor: cluster.color, fillOpacity: metric === 'anomaly' && !cluster.anomalyCandidate ? .38 : .86
    });
    const anomalyLine = cluster.anomalyZ === null ? 'No adequate peer comparison' : `Peer signal: ${cluster.anomalyZ.toFixed(2)} · ${cluster.peerScope}`;
    marker.bindPopup(`
      <div class="popup-title">${escapeHtml(cluster.label)}</div>
      <div><strong>${cluster.reports.toLocaleString()}</strong> reports · ${cluster.episodeCount} separated episode${cluster.episodeCount === 1 ? '' : 's'}</div>
      <div>Persistence index: <strong>${cluster.persistenceIndex.toFixed(1)}</strong>/100</div>
      <div class="popup-meta">${escapeHtml(cluster.address)}</div>
      <div class="popup-meta">${escapeHtml(anomalyLine)}</div>
      <div class="popup-action">Select marker to inspect evidence</div>
    `);
    marker.on('click', () => selectCluster(cluster.id));
    state.markerLayer.addLayer(marker);
  }
  if (clusters.length) fitMapToResults();
}

function fitMapToResults() {
  if (!state.markerLayer || !state.map) return;
  const layers = state.markerLayer.getLayers();
  if (!layers.length) { state.map.setView(CITY_CENTER, 11); return; }
  const bounds = L.featureGroup(layers).getBounds();
  if (bounds.isValid()) state.map.fitBounds(bounds.pad(.12), { maxZoom: 14 });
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
  const ordered = [...clusters].sort((a, b) => rankScore(b, mode) - rankScore(a, mode) || b.reports - a.reports).slice(0, 15);
  const container = $('topLocations');
  container.innerHTML = '';
  container.classList.toggle('empty-list', !ordered.length);
  if (!ordered.length) {
    container.innerHTML = '<div class="empty-state">No locations meet the current view. Try including more request types or a wider date window.</div>';
    return;
  }
  ordered.forEach((cluster, index) => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'location-row'; button.dataset.id = cluster.id;
    const value = rankScore(cluster, mode);
    const valueText = value === -Infinity ? '—' : mode === 'persistence' ? `${value.toFixed(0)}` : mode === 'anomaly' ? `${value.toFixed(1)}z` : formatNumber(value);
    const detail = `${cluster.episodeCount} episode${cluster.episodeCount === 1 ? '' : 's'} · ${cluster.activeMonths} active months · ${cluster.reports} reports`;
    button.innerHTML = `<span class="rank-number">${String(index + 1).padStart(2, '0')}</span><span class="location-main"><span class="location-name" title="${escapeHtml(cluster.address)}">${escapeHtml(cluster.address)}</span><span class="location-meta"><i class="category-swatch inline ${cluster.category}"></i>${escapeHtml(cluster.label)} · ${escapeHtml(detail)}</span></span><span class="location-value">${escapeHtml(valueText)}</span>`;
    button.addEventListener('click', () => selectCluster(cluster.id));
    container.appendChild(button);
  });
}

function selectCluster(id, scroll = true) {
  const cluster = state.clusters.find(item => item.id === id);
  if (!cluster) return;
  state.selectedId = id;
  document.querySelectorAll('.location-row').forEach(row => row.classList.toggle('selected', row.dataset.id === id));
  $('detailTitle').textContent = cluster.address;
  $('detailSubtitle').textContent = `${cluster.label} · ${cluster.reports} reports · approximate ${cluster.radiusM} m fixed-anchor cluster · ${dateText(cluster.first)} to ${dateText(cluster.last)}`;
  $('detailCategory').hidden = false;
  $('detailCategory').textContent = cluster.label.toUpperCase();

  const peerText = cluster.anomalyZ === null
    ? `Not calculated (${cluster.peerScope.toLowerCase()})`
    : `${cluster.anomalyZ.toFixed(2)} robust z · ${cluster.peerScope} · n=${cluster.peerCount}`;
  const closureText = cluster.medianClosureDays === null ? '—' : `${cluster.medianClosureDays.toFixed(1)} days`;
  const afterText = cluster.medianDaysAfterClosure === null ? '—' : `${cluster.medianDaysAfterClosure.toFixed(1)} days`;
  const componentsHtml = cluster.persistenceComponents.map(component => `
    <div class="component-bar"><span>${escapeHtml(component.label)}</span><strong>${component.value === null ? 'N/A' : `${component.value.toFixed(0)}/100`}</strong><div class="bar-track"><div class="bar-fill" style="width:${component.value === null ? 0 : Math.max(0, Math.min(100, component.value))}%"></div></div></div>
  `).join('');
  const episodeHtml = cluster.episodes.map(episode => `
    <div class="episode-chip"><strong>Episode ${episode.index}</strong>${dateText(episode.first)}${episode.first === episode.last ? '' : ` – ${dateText(episode.last)}`}<br />${episode.reportCount} report${episode.reportCount === 1 ? '' : 's'} · ${episode.distinctDays} distinct day${episode.distinctDays === 1 ? '' : 's'}</div>
  `).join('');
  const timelineRows = [...cluster.records].sort((a, b) => b.created - a.created).map(record => `
    <tr>
      <td>${dateText(record.created)}</td>
      <td><span class="status-pill ${record.closed !== null ? 'closed' : 'open'}">${escapeHtml(record.status)}</span></td>
      <td>${record.closed === null ? '—' : dateText(record.closed)}</td>
      <td>${record.closureDays === null ? '—' : `${record.closureDays.toFixed(1)} days`}</td>
      <td>${record.afterPriorClosure ? '<span class="after-close">Yes*</span>' : '—'}</td>
      <td>${escapeHtml(record.origin)}</td>
      <td>${escapeHtml(record.id)}</td>
    </tr>`).join('');

  $('detailContent').className = 'detail-content';
  $('detailContent').innerHTML = `
    <div class="detail-summary">
      <div class="detail-stat"><span>REPORTS</span><strong>${formatNumber(cluster.reports)}</strong></div>
      <div class="detail-stat"><span>SEPARATED EPISODES</span><strong>${cluster.episodeCount}</strong></div>
      <div class="detail-stat"><span>ACTIVE MONTHS</span><strong>${cluster.activeMonths}</strong></div>
      <div class="detail-stat"><span>POST-CLOSURE REPORTS</span><strong>${cluster.afterClosureCount}</strong></div>
      <div class="detail-stat"><span>MEDIAN RECORDED CLOSURE</span><strong>${closureText}</strong></div>
    </div>
    <div class="detail-summary secondary-summary">
      <div class="detail-stat"><span>PERSISTENCE INDEX</span><strong>${cluster.persistenceIndex.toFixed(1)} / 100</strong></div>
      <div class="detail-stat"><span>OUTLIER COMPARISON</span><strong>${cluster.anomalyCandidate ? '<span class="anomaly-pill">Candidate</span>' : cluster.anomalyZ === null ? 'Insufficient peers' : 'Not flagged'}</strong></div>
      <div class="detail-stat"><span>PEER SIGNAL</span><strong>${cluster.anomalyZ === null ? '—' : cluster.anomalyZ.toFixed(2)}</strong></div>
      <div class="detail-stat"><span>MEDIAN DAYS AFTER CLOSE</span><strong>${afterText}</strong></div>
      <div class="detail-stat"><span>COMMUNITY AREA</span><strong>${escapeHtml(cluster.communityArea || '—')}</strong></div>
    </div>
    <div class="subsection-heading"><strong>Persistence index components</strong><span>Experimental composite · not validated</span></div>
    <div class="component-bars">${componentsHtml}</div>
    <div class="subsection-heading"><strong>Separated reporting episodes</strong><span>Gap threshold: ${$('episodeGap').value} days</span></div>
    <div class="episode-list">${episodeHtml || '<div class="empty-state">No report episodes available.</div>'}</div>
    <div class="timeline-head"><strong>Underlying 311 request records</strong><span>${cluster.records.length} records · *later report after earlier recorded closure</span></div>
    <div class="timeline-table-wrap"><table class="timeline-table"><thead><tr><th>CREATED</th><th>STATUS</th><th>CLOSED</th><th>RECORDED CLOSURE TIME</th><th>AFTER PRIOR CLOSE</th><th>ORIGIN</th><th>REQUEST ID</th></tr></thead><tbody>${timelineRows}</tbody></table></div>
    <p class="field-help">Interpretation: the cluster is an approximate coordinate grouping. A later report after closure may represent a new or nearby issue; it does not establish failed repair.</p>
  `;
  if (scroll) $('detailCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  if (state.map) state.map.setView([cluster.lat, cluster.lon], Math.max(state.map.getZoom(), 15));
}

function clearDetail() {
  state.selectedId = null;
  $('detailTitle').textContent = 'Inspect a location';
  $('detailSubtitle').textContent = 'Select a marker or ranked location to see the records behind its analytical signals.';
  $('detailCategory').hidden = true;
  $('detailContent').className = 'detail-content empty-detail';
  $('detailContent').innerHTML = '<div class="detail-placeholder"><div class="placeholder-mark">⌖</div><div><strong>No location selected</strong><span>Choose a marker or a ranked location to inspect its history.</span></div></div>';
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}
function downloadCsv(filename, rows, columns) {
  const lines = [columns.map(column => csvCell(column.label)).join(',')];
  for (const row of rows) lines.push(columns.map(column => csvCell(column.value(row))).join(','));
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = url; link.download = filename;
  document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
}
function downloadClusters() {
  const clusters = activeClusters();
  const columns = [
    { label: 'category', value: r => r.label }, { label: 'address', value: r => r.address },
    { label: 'latitude', value: r => r.lat }, { label: 'longitude', value: r => r.lon },
    { label: 'community_area', value: r => r.communityArea }, { label: 'requests', value: r => r.reports },
    { label: 'separated_episodes', value: r => r.episodeCount }, { label: 'active_months', value: r => r.activeMonths },
    { label: 'span_days', value: r => r.spanDays }, { label: 'persistence_index_experimental', value: r => r.persistenceIndex.toFixed(2) },
    { label: 'post_closure_reports', value: r => r.afterClosureCount }, { label: 'median_recorded_closure_days', value: r => r.medianClosureDays },
    { label: 'anomaly_robust_z', value: r => r.anomalyZ }, { label: 'anomaly_peer_group', value: r => r.peerScope },
    { label: 'anomaly_peer_count', value: r => r.peerCount }
  ];
  downloadCsv('gridlock-cluster-analysis.csv', clusters, columns);
}
function downloadRecords() {
  const selected = new Set(selectedCategories());
  const records = state.records.filter(record => selected.has(record.category));
  const columns = [
    { label: 'request_id', value: r => r.id }, { label: 'category', value: r => CATEGORIES[r.category].label },
    { label: 'request_type', value: r => r.type }, { label: 'created_date', value: r => new Date(r.created).toISOString() },
    { label: 'status', value: r => r.status }, { label: 'closed_date', value: r => r.closed === null ? '' : new Date(r.closed).toISOString() },
    { label: 'closure_days', value: r => r.closureDays }, { label: 'street_address', value: r => r.address },
    { label: 'latitude', value: r => r.lat }, { label: 'longitude', value: r => r.lon },
    { label: 'community_area', value: r => r.communityArea }, { label: 'ward', value: r => r.ward },
    { label: 'zip_code', value: r => r.zip }, { label: 'duplicate_flag', value: r => r.duplicate },
    { label: 'parent_request_id', value: r => r.parentId }, { label: 'origin', value: r => r.origin }
  ];
  downloadCsv('gridlock-cleaned-311-records.csv', records, columns);
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
