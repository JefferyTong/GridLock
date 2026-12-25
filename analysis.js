/*
 * CityTrace analysis engine.
 * All geography is approximate: clusters are analytical groupings of 311 request
 * coordinates, not verified physical assets or incident IDs.
 */
export const CATEGORIES = {
  pothole: { label: 'Potholes', type: 'Pothole in Street Complaint', color: '#d58a43' },
  streetlight: { label: 'Streetlight outages', type: 'Street Light Out Complaint', color: '#7886d8' },
  graffiti: { label: 'Graffiti removal', type: 'Graffiti Removal Request', color: '#ca7294' },
  rodent: { label: 'Rodent complaints', type: 'Rodent Baiting/Rat Complaint', color: '#559879' }
};

const DAY = 86_400_000;
const CHICAGO_BOUNDS = { minLat: 41.60, maxLat: 42.08, minLon: -88.00, maxLon: -87.45 };
const CHICAGO_PARTS = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

// Socrata Floating Timestamp values have no timezone suffix. Interpret those as
// Chicago wall-clock time so visitors in other time zones get the same dates.
export function parseSourceTimestamp(value) {
  if (!value) return NaN;
  const text = String(value).trim();
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) return Date.parse(text);
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/);
  if (!match) return Date.parse(text);
  const [, y, mo, d, h, mi, sec = '0', fraction = '0'] = match;
  const millis = Number((fraction + '000').slice(0, 3));
  const wallAsUtc = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(sec), millis);
  let guess = wallAsUtc;
  for (let i = 0; i < 3; i++) {
    const parts = Object.fromEntries(CHICAGO_PARTS.formatToParts(new Date(guess)).map(part => [part.type, part.value]));
    const chicagoWallAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
    guess = wallAsUtc - (chicagoWallAsUtc - guess);
  }
  return guess;
}

function chicagoDateParts(timestamp) {
  const parts = Object.fromEntries(CHICAGO_PARTS.formatToParts(new Date(timestamp)).map(part => [part.type, part.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, month: `${parts.year}-${parts.month}` };
}

export function normalizeRecords(rows, { excludeDuplicates = true } = {}) {
  const seen = new Set();
  const records = [];
  const rejected = { duplicateRows: 0, duplicateFlagged: 0, invalidDate: 0, invalidCoordinates: 0, outsideBounds: 0 };
  for (const row of rows) {
    const id = String(row.sr_number || '').trim();
    if (id && seen.has(id)) { rejected.duplicateRows++; continue; }
    if (id) seen.add(id);

    const isDuplicate = row.duplicate === true || String(row.duplicate).toLowerCase() === 'true' || /duplicate/i.test(String(row.status || ''));
    if (excludeDuplicates && isDuplicate) { rejected.duplicateFlagged++; continue; }

    const created = parseSourceTimestamp(row.created_date);
    if (!Number.isFinite(created)) { rejected.invalidDate++; continue; }
    const lat = Number(row.latitude), lon = Number(row.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) { rejected.invalidCoordinates++; continue; }
    if (lat < CHICAGO_BOUNDS.minLat || lat > CHICAGO_BOUNDS.maxLat || lon < CHICAGO_BOUNDS.minLon || lon > CHICAGO_BOUNDS.maxLon) {
      rejected.outsideBounds++; continue;
    }

    const closedRaw = row.closed_date ? parseSourceTimestamp(row.closed_date) : NaN;
    const closed = Number.isFinite(closedRaw) && closedRaw >= created ? closedRaw : null;
    const category = row._category || categoryForType(row.sr_type);
    if (!category) continue;
    const dateKeys = chicagoDateParts(created);
    const status = String(row.status || 'Unknown');
    records.push({
      id: id || `${category}-${created}-${lat}-${lon}`,
      category,
      type: String(row.sr_type || CATEGORIES[category].type),
      status,
      origin: String(row.origin || 'Not recorded'),
      address: String(row.street_address || 'Address not recorded'),
      zip: String(row.zip_code || ''),
      ward: String(row.ward || ''),
      communityArea: String(row.community_area || ''),
      ownerDepartment: String(row.owner_department || ''),
      parentId: String(row.parent_sr_number || ''),
      duplicate: isDuplicate,
      legacy: row.legacy_record === true || String(row.legacy_record).toLowerCase() === 'true',
      lat, lon, created, closed,
      closureDays: closed === null ? null : (closed - created) / DAY,
      day: dateKeys.day,
      month: dateKeys.month
    });
  }
  records.sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
  return { records, rejected };
}

function categoryForType(type) {
  return Object.keys(CATEGORIES).find(key => CATEGORIES[key].type === type) || null;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function mode(values) {
  const counts = new Map();
  for (const value of values.filter(Boolean)) counts.set(value, (counts.get(value) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0]?.[0] || '';
}

function toMeters(record) {
  const metersPerLon = 111_320 * Math.cos(41.88 * Math.PI / 180);
  return { x: record.lon * metersPerLon, y: record.lat * 110_540 };
}

/*
 * Fixed-anchor spatial grouping prevents single-linkage chaining. Every request
 * assigned to a cluster must be within radiusM of that cluster's first-record
 * anchor. It is deterministic for the same sorted input, but still approximate.
 */
export function buildSpatialClusters(records, radiusM = 40, episodeGapDays = 60) {
  const byCategory = new Map();
  for (const record of records) {
    if (!byCategory.has(record.category)) byCategory.set(record.category, []);
    byCategory.get(record.category).push(record);
  }

  const clusters = [];
  for (const [category, unsorted] of byCategory) {
    const list = [...unsorted].sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
    const buckets = new Map();
    const groups = [];
    for (const record of list) {
      const point = toMeters(record);
      const cellX = Math.floor(point.x / radiusM);
      const cellY = Math.floor(point.y / radiusM);
      let best = null, bestDistance = Infinity;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const candidates = buckets.get(`${cellX + dx}:${cellY + dy}`) || [];
        for (const group of candidates) {
          const distance = Math.hypot(point.x - group.anchor.x, point.y - group.anchor.y);
          if (distance <= radiusM && distance < bestDistance) { best = group; bestDistance = distance; }
        }
      }
      if (best) best.records.push(record);
      else {
        const group = { anchor: point, anchorRecord: record, records: [] };
        group.records.push(record);
        groups.push(group);
        const key = `${cellX}:${cellY}`;
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(group);
      }
    }
    for (const group of groups) clusters.push(summarizeCluster(category, group.records, radiusM, episodeGapDays));
  }
  calculateAnomalySignals(clusters);
  return clusters.sort((a, b) => b.persistenceIndex - a.persistenceIndex || b.reports - a.reports);
}

function summarizeCluster(category, records, radiusM, episodeGapDays) {
  const sorted = [...records].sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
  const lats = sorted.map(r => r.lat).sort((a, b) => a - b);
  const lons = sorted.map(r => r.lon).sort((a, b) => a - b);
  const lat = median(lats), lon = median(lons);
  const first = sorted[0].created, last = sorted[sorted.length - 1].created;
  const activeMonths = new Set(sorted.map(r => r.month)).size;
  const activeDays = new Set(sorted.map(r => r.day)).size;
  const address = mode(sorted.map(r => r.address)) || 'Address not recorded';
  const communityArea = mode(sorted.map(r => r.communityArea));

  // A new episode starts after a user-configurable period with no new report.
  const episodes = [];
  for (const record of sorted) {
    let current = episodes[episodes.length - 1];
    if (!current || record.created - current.lastCreated > episodeGapDays * DAY) {
      current = { index: episodes.length + 1, first: record.created, last: record.created, lastCreated: record.created, records: [] };
      episodes.push(current);
    }
    current.records.push(record);
    current.last = record.created;
    current.lastCreated = record.created;
  }
  const episodeSummaries = episodes.map(ep => ({
    index: ep.index, first: ep.first, last: ep.last,
    reportCount: ep.records.length,
    distinctDays: new Set(ep.records.map(r => r.day)).size
  }));

  // Mark a later request if at least one earlier request had a recorded closure
  // strictly before that later request. This is a sequence flag, not proof of failure.
  const heap = new MinHeap();
  const afterClosureRecords = new Set();
  let mostRecentEligibleClosure = null;
  for (let i = 0; i < sorted.length;) {
    let j = i + 1;
    while (j < sorted.length && sorted[j].created === sorted[i].created) j++;
    const timestamp = sorted[i].created;
    while (heap.size && heap.peek() <= timestamp) mostRecentEligibleClosure = heap.pop();
    for (let k = i; k < j; k++) {
      const record = sorted[k];
      record.afterPriorClosure = mostRecentEligibleClosure !== null && mostRecentEligibleClosure < record.created;
      record.daysAfterPriorClosure = record.afterPriorClosure ? (record.created - mostRecentEligibleClosure) / DAY : null;
      if (record.afterPriorClosure) afterClosureRecords.add(record.id);
    }
    for (let k = i; k < j; k++) if (sorted[k].closed !== null) heap.push(sorted[k].closed);
    i = j;
  }

  const closureDurations = sorted.map(r => r.closureDays).filter(v => v !== null);
  const postClosureEpisodeCount = episodes.filter(ep => ep.records.some(r => afterClosureRecords.has(r.id))).length;
  const spanDays = Math.max(0, (last - first) / DAY);
  const recurrenceComponent = Math.min(Math.max(episodes.length - 1, 0) / 3, 1) * 100;
  const monthComponent = Math.min(activeMonths / 12, 1) * 100;
  const spanComponent = Math.min(spanDays / 365, 1) * 100;
  const postClosureComponent = closureDurations.length > 0 && sorted.length > 1
    ? (afterClosureRecords.size / Math.max(1, sorted.length - 1)) * 100 : null;
  const components = [
    { key: 'episodes', label: 'Separated report episodes', value: recurrenceComponent, weight: 0.35 },
    { key: 'months', label: 'Active months', value: monthComponent, weight: 0.25 },
    { key: 'span', label: 'Observation span', value: spanComponent, weight: 0.20 },
    { key: 'postClosure', label: 'Reports after recorded closure', value: postClosureComponent, weight: 0.20 }
  ];
  const availableWeight = components.filter(c => c.value !== null).reduce((sum, c) => sum + c.weight, 0);
  const persistenceIndex = availableWeight
    ? components.filter(c => c.value !== null).reduce((sum, c) => sum + c.value * c.weight, 0) / availableWeight : 0;

  const stableSeed = sorted.map(r => r.id).slice(0, 3).join('|');
  const id = `${category}-${Math.round(lat * 1e5)}-${Math.round(lon * 1e5)}-${hashString(stableSeed)}`;
  return {
    id, category, label: CATEGORIES[category].label, color: CATEGORIES[category].color,
    lat, lon, anchorLat: sorted[0].lat, anchorLon: sorted[0].lon, radiusM,
    address, communityArea, ward: mode(sorted.map(r => r.ward)), zip: mode(sorted.map(r => r.zip)),
    reports: sorted.length, distinctDays: activeDays, activeMonths,
    spanDays: Math.round(spanDays), first, last,
    episodes: episodeSummaries, episodeCount: episodes.length,
    recurring: episodes.length >= 2,
    closedCount: closureDurations.length,
    openCount: sorted.length - closureDurations.length,
    medianClosureDays: median(closureDurations),
    afterClosureCount: afterClosureRecords.size,
    afterClosureEpisodeCount: postClosureEpisodeCount,
    medianDaysAfterClosure: median(sorted.filter(r => r.afterPriorClosure).map(r => r.daysAfterPriorClosure)),
    persistenceIndex, persistenceComponents: components,
    records: sorted
  };
}

function hashString(input) {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) { hash ^= input.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0).toString(36);
}

class MinHeap {
  constructor() { this.values = []; }
  get size() { return this.values.length; }
  peek() { return this.values[0]; }
  push(value) {
    const a = this.values; a.push(value); let i = a.length - 1;
    while (i > 0) { const p = Math.floor((i - 1) / 2); if (a[p] <= value) break; a[i] = a[p]; i = p; }
    a[i] = value;
  }
  pop() {
    const a = this.values; if (!a.length) return undefined;
    const root = a[0], tail = a.pop();
    if (a.length) {
      let i = 0;
      while (true) {
        let child = i * 2 + 1;
        if (child >= a.length) break;
        if (child + 1 < a.length && a[child + 1] < a[child]) child++;
        if (a[child] >= tail) break;
        a[i] = a[child]; i = child;
      }
      a[i] = tail;
    }
    return root;
  }
}

function calculateAnomalySignals(clusters) {
  const byCategory = new Map();
  for (const cluster of clusters) {
    if (!byCategory.has(cluster.category)) byCategory.set(cluster.category, []);
    byCategory.get(cluster.category).push(cluster);
  }

  for (const [category, categoryClusters] of byCategory) {
    const byArea = new Map();
    for (const cluster of categoryClusters) {
      if (!cluster.communityArea) continue;
      if (!byArea.has(cluster.communityArea)) byArea.set(cluster.communityArea, []);
      byArea.get(cluster.communityArea).push(cluster);
    }
    for (const cluster of categoryClusters) {
      const localPeers = cluster.communityArea ? (byArea.get(cluster.communityArea) || []) : [];
      let peers = localPeers.length >= 8 ? localPeers : categoryClusters.length >= 12 ? categoryClusters : [];
      const peerScope = localPeers.length >= 8 ? `Community area ${cluster.communityArea}` : peers.length ? 'Citywide, same issue type' : 'Insufficient peer sample';
      const values = peers.map(p => p.persistenceIndex);
      const med = median(values);
      const deviations = values.map(v => Math.abs(v - med));
      const mad = median(deviations);
      let z = null;
      if (peers.length >= 8 && mad > 0) z = 0.67448975 * (cluster.persistenceIndex - med) / mad;
      else if (peers.length >= 8) {
        const mean = values.reduce((s, v) => s + v, 0) / values.length;
        const sd = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length);
        if (sd > 0) z = (cluster.persistenceIndex - mean) / sd;
      }
      cluster.peerScope = peerScope;
      cluster.peerCount = peers.length;
      cluster.peerMedian = med;
      cluster.anomalyZ = Number.isFinite(z) ? z : null;
      cluster.anomalyCandidate = cluster.anomalyZ !== null && cluster.anomalyZ >= 2.5;
    }
  }
}

export function analyzeRecords(records, { radiusM = 40, episodeGapDays = 60 } = {}) {
  const clusters = buildSpatialClusters(records, radiusM, episodeGapDays);
  const closures = records.map(r => r.closureDays).filter(v => v !== null);
  const recurring = clusters.filter(c => c.recurring);
  return {
    records, clusters,
    summary: {
      requests: records.length,
      locations: clusters.length,
      recurringLocations: recurring.length,
      postClosureReports: clusters.reduce((sum, c) => sum + c.afterClosureCount, 0),
      anomalyCandidates: clusters.filter(c => c.anomalyCandidate).length,
      medianClosureDays: median(closures)
    }
  };
}

export function formatNumber(value) {
  return Number(value || 0).toLocaleString();
}
