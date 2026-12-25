import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRecords, buildSpatialClusters, analyzeRecords, CATEGORIES, parseSourceTimestamp } from '../analysis.js';

const baseTime = Date.parse('2024-01-01T12:00:00Z');
const day = n => baseTime + n * 86_400_000;
const lonForMeters = meters => -87.62 + meters / (111320 * Math.cos(41.88 * Math.PI / 180));

function record(id, { category = 'pothole', dayOffset = 0, xMeters = 0, closedAfterDays = null, communityArea = '24', duplicate = false } = {}) {
  const created = day(dayOffset);
  return {
    sr_number: id,
    sr_type: CATEGORIES[category].type,
    _category: category,
    status: closedAfterDays === null ? 'Open' : 'Completed',
    created_date: new Date(created).toISOString(),
    closed_date: closedAfterDays === null ? null : new Date(day(dayOffset + closedAfterDays)).toISOString(),
    latitude: '41.88', longitude: String(lonForMeters(xMeters)),
    street_address: '100 W TEST ST', community_area: communityArea,
    duplicate, parent_sr_number: ''
  };
}

test('normalization excludes duplicate-flagged requests and duplicate IDs by default', () => {
  const rows = [record('A'), record('B', { duplicate: true }), record('A')];
  const result = normalizeRecords(rows, { excludeDuplicates: true });
  assert.equal(result.records.length, 1);
  assert.equal(result.rejected.duplicateFlagged, 1);
  assert.equal(result.rejected.duplicateRows, 1);
});

test('fixed-anchor clustering does not chain distant points into one large cluster', () => {
  const normalized = normalizeRecords([
    record('A', { xMeters: 0 }),
    record('B', { xMeters: 30, dayOffset: 1 }),
    record('C', { xMeters: 60, dayOffset: 2 })
  ]).records;
  const clusters = buildSpatialClusters(normalized, 40, 60);
  assert.equal(clusters.length, 2);
  assert.deepEqual(clusters.map(cluster => cluster.reports).sort(), [1, 2]);
});

test('episode segmentation separates reporting bursts after the configured quiet period', () => {
  const normalized = normalizeRecords([
    record('A', { dayOffset: 0 }), record('B', { dayOffset: 3, xMeters: 5 }),
    record('C', { dayOffset: 100, xMeters: 4 }), record('D', { dayOffset: 110, xMeters: 3 })
  ]).records;
  const clusters = buildSpatialClusters(normalized, 40, 60);
  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].episodeCount, 2);
  assert.equal(clusters[0].recurring, true);
});

test('post-closure flags require an earlier close date before the later report', () => {
  const normalized = normalizeRecords([
    record('A', { dayOffset: 0, closedAfterDays: 5 }),
    record('B', { dayOffset: 4, xMeters: 4 }),
    record('C', { dayOffset: 8, xMeters: 3 }),
    record('D', { dayOffset: 15, xMeters: 2, closedAfterDays: 2 }),
    record('E', { dayOffset: 20, xMeters: 1 })
  ]).records;
  const clusters = buildSpatialClusters(normalized, 40, 60);
  assert.equal(clusters.length, 1);
  const c = clusters[0];
  assert.equal(c.records.find(r => r.id === 'B').afterPriorClosure, false);
  assert.equal(c.records.find(r => r.id === 'C').afterPriorClosure, true);
  assert.equal(c.records.find(r => r.id === 'D').afterPriorClosure, true);
  assert.equal(c.records.find(r => r.id === 'E').afterPriorClosure, true);
  assert.equal(c.afterClosureCount, 3);
});

test('outlier comparison is within request type and peer geography, and flags a high persistence candidate', () => {
  const rows = [];
  rows.push(record('HIGH1', { dayOffset: 0, xMeters: 0, closedAfterDays: 1 }));
  rows.push(record('HIGH2', { dayOffset: 100, xMeters: 3, closedAfterDays: 1 }));
  rows.push(record('HIGH3', { dayOffset: 220, xMeters: 4, closedAfterDays: 1 }));
  rows.push(record('HIGH4', { dayOffset: 400, xMeters: 2, closedAfterDays: 1 }));
  for (let i = 0; i < 9; i++) rows.push(record(`LOW${i}`, { xMeters: 200 + i * 100, communityArea: '24' }));
  const normalized = normalizeRecords(rows).records;
  const result = analyzeRecords(normalized, { radiusM: 40, episodeGapDays: 60 });
  const high = result.clusters.find(cluster => cluster.records.some(r => r.id === 'HIGH1'));
  assert.equal(high.peerCount, 10);
  assert.equal(high.peerScope, 'Community area 24');
  assert.ok(high.anomalyZ > 2.5);
  assert.equal(high.anomalyCandidate, true);
});

test('floating source timestamps are interpreted as Chicago wall-clock time across daylight-saving seasons', () => {
  assert.equal(parseSourceTimestamp('2026-06-01T12:00:00.000'), Date.parse('2026-06-01T17:00:00.000Z'));
  assert.equal(parseSourceTimestamp('2026-01-01T12:00:00.000'), Date.parse('2026-01-01T18:00:00.000Z'));
});
