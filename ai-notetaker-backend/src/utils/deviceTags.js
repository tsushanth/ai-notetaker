// Device fields on analytics events, so robot traffic (Play pre-launch / Firebase Test Lab devices, emulators, sideloads,
// PR test builds) can be left out of the numbers. Contract: ~/.claude/threads/robot-tagging-1225.md.
//
// Six optional keys, each accepted at the top level of the request body (applies to every event in the batch) and on
// each event (the event's own value wins). All nullable: old app versions that send none keep working, and a value of
// the wrong type is stored as null, never a 400.
//   device_model text, sdk_int int, installer text, is_test_lab bool, robot_suspect bool, prtest bool
// robot_suspect is recomputed here: client value OR known robot model OR installer set and not Play OR is_test_lab.

const PLAY_INSTALLER = 'com.android.vending';
const MAX_TEXT = 100;

function text(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s ? s.slice(0, MAX_TEXT) : null;
}

function int(v) {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10000) return v;
  if (typeof v === 'string' && /^\d{1,5}$/.test(v.trim())) return Number(v.trim());
  return null;
}

function bool(v) {
  if (typeof v === 'boolean') return v;
  if (v === 'true') return true;
  if (v === 'false') return false;
  return null;
}

const COERCE = { device_model: text, sdk_int: int, installer: text, is_test_lab: bool, robot_suspect: bool, prtest: bool };
const DEVICE_KEYS = Object.keys(COERCE);

// The model may come as Build.MODEL ("OnePlus8Pro") or "<MANUFACTURER> <MODEL>" ("OnePlus OnePlus8Pro"): both match.
function modelForms(model) {
  const m = String(model).trim().toLowerCase();
  const i = m.indexOf(' ');
  return i > 0 ? [m, m.slice(i + 1)] : [m];
}

/** Known robot devices (Play pre-launch report / Test Lab fleet, emulators). Same rule as the analytics_events_real view. */
function isKnownRobotModel(model, sdkInt) {
  if (typeof model !== 'string' || !model.trim()) return false;
  for (const m of modelForms(model)) {
    if (['oneplus8pro', 'in2025', 'in2023'].includes(m) && sdkInt === 30) return true;
    if (m === 'pixel 8 pro' && [30, 33, 35].includes(sdkInt)) return true;
    if (m === 'hry-lx1t' || m === 'a0001') return true;
    if (m.startsWith('sdk_gphone') || m.startsWith('generic') || m.startsWith('qemu') || m.includes('emulator')) return true;
  }
  return false;
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Device columns for one event: the event's own values win over the batch's top-level ones.
 * robot_suspect stays null only when nothing at all was sent (an old app version).
 */
function deviceColumns(body, event) {
  const top = isPlainObject(body) ? body : {};
  const ev = isPlainObject(event) ? event : {};
  const out = {};
  for (const k of DEVICE_KEYS) {
    const own = COERCE[k](ev[k]);
    out[k] = own !== null ? own : COERCE[k](top[k]);
  }
  const anySent = DEVICE_KEYS.some((k) => out[k] !== null);
  if (anySent) {
    out.robot_suspect = out.robot_suspect === true
      || isKnownRobotModel(out.device_model, out.sdk_int)
      || (out.installer !== null && out.installer !== PLAY_INSTALLER)
      || out.is_test_lab === true;
  }
  return out;
}

const PLATFORMS = ['android', 'ios', 'web'];

/**
 * 'android' | 'ios' | 'web' | null. An explicit `platform` key (event, then top level) wins; otherwise the User-Agent:
 * the Android app sends with OkHttp, the iOS app with URLSession (CFNetwork/Darwin). Same mapping as featureOutcomes.clientKind.
 */
function platformOf(body, event, userAgent) {
  for (const src of [event, body]) {
    const p = isPlainObject(src) && typeof src.platform === 'string' ? src.platform.trim().toLowerCase() : '';
    if (PLATFORMS.includes(p)) return p;
  }
  const ua = String(userAgent || '');
  if (/okhttp/i.test(ua)) return 'android';
  if (/CFNetwork|Darwin/i.test(ua)) return 'ios';
  if (/Mozilla/i.test(ua)) return 'web';
  return null;
}

module.exports = { deviceColumns, isKnownRobotModel, platformOf, DEVICE_KEYS, PLAY_INSTALLER };
