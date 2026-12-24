'use strict';
// Recall deletes bot media 30 days after the meeting (recording_config.retention), so the copy to our storage must not be lost
// to one transient failure: retried, then reported.
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert');

const reports = [];
const reporterPath = require.resolve(path.join(__dirname, '..', 'src', 'utils', 'failureReporter'));
const realReporter = require(reporterPath);
require.cache[reporterPath].exports = { ...realReporter, reportFailure: (flow, err, ctx) => { reports.push({ flow, message: err.message, ctx }); } };

const { db, storage, meetings, seed, recallReturns } = require('./helpers/meetingFakes');

const args = { recallBotId: 'bot-1', userId: 'u1', meetingId: 'm1', botRunId: 'r1' };

test('a failed upload is retried and the copy is stored', async () => {
  seed(); reports.length = 0;
  recallReturns({ recording: { download_url: 'https://example.test/r.mp4', duration_seconds: 240 } });
  let uploads = 0;
  const realUploadError = storage.uploadError;
  Object.defineProperty(storage, 'uploadError', { configurable: true, get: () => (++uploads === 1 ? { message: 'timeout' } : null) });
  const copy = await meetings.storeRecordingCopy(args);
  Object.defineProperty(storage, 'uploadError', { configurable: true, writable: true, value: realUploadError });
  assert.deepStrictEqual(copy, { path: 'meetings/u1/m1/recording.mp4', durationSeconds: 240 });
  assert.strictEqual(uploads, 2);
  assert.strictEqual(db.meeting_recordings.length, 1);
  assert.deepStrictEqual(reports, []);
});

test('media not ready at first (no download URL) is asked for again', async () => {
  seed(); reports.length = 0;
  recallReturns();
  const recall = require('../src/services/recallService');
  let asks = 0;
  recall.getRecordingUrl = async () => (++asks < 3 ? {} : { download_url: 'https://example.test/r.mp4', duration_seconds: 60 });
  const copy = await meetings.storeRecordingCopy(args);
  assert.strictEqual(asks, 3);
  assert.strictEqual(copy.durationSeconds, 60);
});

test('a copy that still fails after 3 tries is reported, with no URL in the report', async () => {
  seed(); reports.length = 0;
  recallReturns({ recording: { download_url: 'https://example.test/secret-signed.mp4', duration_seconds: 240 } });
  storage.uploadError = { message: 'Payload too large' };
  const copy = await meetings.storeRecordingCopy(args);
  assert.strictEqual(copy, null);
  assert.strictEqual(db.meeting_recordings.length, 0);
  assert.strictEqual(reports.length, 1);
  assert.strictEqual(reports[0].flow, 'recording_copy');
  assert.deepStrictEqual(reports[0].ctx, { code: 'RECORDING_COPY_FAILED', stage: 'upload', recall_bot_id: 'bot-1' });
  assert.ok(!JSON.stringify(reports).includes('secret-signed'));
});

test('new bots ask Recall to keep the media 30 days', async () => {
  const recall = require('../src/services/recallService');
  let sent;
  const realClient = recall.client;
  recall.client = { post: async (_url, body) => { sent = body; return { data: { id: 'b' } }; } };
  try {
    await recall.createBot('https://zoom.us/j/1');
  } finally {
    recall.client = realClient;
  }
  assert.deepStrictEqual(sent.recording_config.retention, { type: 'timed', hours: 720 });
});
