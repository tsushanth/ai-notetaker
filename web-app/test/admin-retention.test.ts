import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cellTitle, fmtCell, isRetentionResponse } from '../src/lib/retentionTypes.ts';

test('a return cell shows a rounded percent, or "not yet" while the day has not ended', () => {
  assert.equal(fmtCell({ returned: 1, eligible: 3, rate: 1 / 3 }), '33%');
  assert.equal(fmtCell({ returned: 0, eligible: 4, rate: 0 }), '0%');
  assert.equal(fmtCell({ returned: 0, eligible: 0, rate: null }), 'not yet');
  assert.match(cellTitle({ returned: 1, eligible: 3, rate: 1 / 3 }), /1 of 3/);
  assert.match(cellTitle({ returned: 0, eligible: 0, rate: null }), /not ended/);
});

test('the response guard accepts the backend shape and rejects anything else', () => {
  const ok = { success: true, data: { generatedAt: 'x', days: 42, errors: [], cohorts: null, features: [], failing: [] } };
  assert.equal(isRetentionResponse(ok), true);
  for (const bad of [null, undefined, 'x', {}, { data: null }, { data: { features: [] } }]) assert.equal(isRetentionResponse(bad), false);
});

test('the admin page mounts the retention panel', () => {
  const src = readFileSync(fileURLToPath(new URL('../src/components/AdminDashboard.tsx', import.meta.url)), 'utf8');
  assert.match(src, /<RetentionPanel token=\{token\} apiBase=\{API_BASE\} \/>/);
});
