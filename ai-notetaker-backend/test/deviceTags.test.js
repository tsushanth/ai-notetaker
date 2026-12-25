const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
const { deviceColumns, isKnownRobotModel, platformOf } = require('../src/utils/deviceTags');

const PLAY = 'com.android.vending';

test('old app version: no device keys -> all null, robot_suspect null', () => {
  assert.deepEqual(deviceColumns({ events: [] }, { event: 'app_open' }), {
    device_model: null, sdk_int: null, installer: null, is_test_lab: null, robot_suspect: null, prtest: null,
  });
});

test('top-level keys apply to every event; per-event value wins', () => {
  const body = { device_model: 'SM-S901U', sdk_int: 34, installer: PLAY, is_test_lab: false, prtest: false };
  assert.deepEqual(deviceColumns(body, { event: 'a' }), {
    device_model: 'SM-S901U', sdk_int: 34, installer: PLAY, is_test_lab: false, robot_suspect: false, prtest: false,
  });
  const c = deviceColumns(body, { event: 'b', device_model: 'Pixel 7', prtest: true });
  assert.equal(c.device_model, 'Pixel 7');
  assert.equal(c.prtest, true);
  assert.equal(c.sdk_int, 34);
});

test('bad types become null, never throw', () => {
  const c = deviceColumns({ device_model: 42, sdk_int: 'abc', installer: {}, is_test_lab: 'yes', robot_suspect: 1, prtest: [] }, null);
  assert.deepEqual(c, { device_model: null, sdk_int: null, installer: null, is_test_lab: null, robot_suspect: null, prtest: null });
  assert.equal(deviceColumns(null, 'x').robot_suspect, null);
  assert.equal(deviceColumns({ sdk_int: '33' }, {}).sdk_int, 33);
  assert.equal(deviceColumns({ sdk_int: 33.5 }, {}).sdk_int, null);
  assert.equal(deviceColumns({ is_test_lab: 'true' }, {}).is_test_lab, true);
  assert.equal(deviceColumns({ device_model: 'x'.repeat(500) }, {}).device_model.length, 100);
});

test('robot_suspect: server ORs client value, model rule, non-Play installer, test lab', () => {
  const base = { device_model: 'SM-S901U', sdk_int: 34, installer: PLAY, is_test_lab: false };
  assert.equal(deviceColumns(base, {}).robot_suspect, false);
  assert.equal(deviceColumns({ ...base, robot_suspect: true }, {}).robot_suspect, true);
  assert.equal(deviceColumns({ ...base, installer: 'com.google.android.packageinstaller' }, {}).robot_suspect, true);
  assert.equal(deviceColumns({ ...base, installer: null }, {}).robot_suspect, false); // unknown installer alone is not enough
  assert.equal(deviceColumns({ ...base, is_test_lab: true }, {}).robot_suspect, true);
  assert.equal(deviceColumns({ ...base, device_model: 'OnePlus8Pro', sdk_int: 30 }, {}).robot_suspect, true);
  assert.equal(deviceColumns({ ...base, robot_suspect: false, device_model: 'sdk_gphone64_arm64' }, {}).robot_suspect, true);
});

test('known robot models, with or without a manufacturer prefix', () => {
  assert.equal(isKnownRobotModel('OnePlus8Pro', 30), true);
  assert.equal(isKnownRobotModel('OnePlus OnePlus8Pro', 30), true);
  assert.equal(isKnownRobotModel('OnePlus8Pro', 33), false);
  assert.equal(isKnownRobotModel('IN2025', 30), true);
  assert.equal(isKnownRobotModel('IN2023', 30), true);
  assert.equal(isKnownRobotModel('Pixel 8 Pro', 33), true);
  assert.equal(isKnownRobotModel('Google Pixel 8 Pro', 35), true);
  assert.equal(isKnownRobotModel('Pixel 8 Pro', 34), false);
  assert.equal(isKnownRobotModel('HRY-LX1T', null), true);
  assert.equal(isKnownRobotModel('A0001', 19), true);
  assert.equal(isKnownRobotModel('Android SDK built for x86 emulator', 28), true);
  assert.equal(isKnownRobotModel('generic_x86', 28), true);
  assert.equal(isKnownRobotModel('QEMU x86', 28), true);
  assert.equal(isKnownRobotModel('SM-S901U', 34), false);
  assert.equal(isKnownRobotModel(null, 30), false);
});

test('platform: explicit key wins, else User-Agent', () => {
  assert.equal(platformOf({ platform: 'ios' }, {}, 'okhttp/4.12.0'), 'ios');
  assert.equal(platformOf({}, { platform: 'Android' }, ''), 'android');
  assert.equal(platformOf({}, {}, 'okhttp/4.12.0'), 'android');
  assert.equal(platformOf({}, {}, 'ScribeAI/58 CFNetwork/1490 Darwin/23.0.0'), 'ios');
  assert.equal(platformOf({}, {}, 'Mozilla/5.0'), 'web');
  assert.equal(platformOf({ platform: 'symbian' }, {}, 'curl/8'), null);
  assert.equal(platformOf(null, null, undefined), null);
});

test('analytics route builds rows with the device columns and platform', () => {
  const path = require.resolve('../src/utils/logger');
  require.cache[path] = { id: path, filename: path, loaded: true, exports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } };
  process.env.SUPABASE_URL ||= 'https://dummy.supabase.co';
  process.env.SUPABASE_SERVICE_KEY ||= 'dummy';
  process.env.SUPABASE_ANON_KEY ||= 'dummy';
  const { analyticsRow } = require('../src/routes/analytics');
  const body = { events: [], device_model: 'SM-S901U', sdk_int: 34, installer: PLAY };
  const row = analyticsRow(body, { event: 'app_open', is_test_lab: true }, 'u1', 'okhttp/4', '2026-12-25T00:00:00Z');
  assert.equal(row.event_name, 'app_open');
  assert.equal(row.user_id, 'u1');
  assert.equal(row.platform, 'android');
  assert.equal(row.device_model, 'SM-S901U');
  assert.equal(row.is_test_lab, true);
  assert.equal(row.robot_suspect, true);
  const old = analyticsRow({ events: [] }, { event: 'app_open' }, 'u1', 'CFNetwork Darwin', 'x');
  assert.equal(old.platform, 'ios');
  assert.equal(old.robot_suspect, null);
});
