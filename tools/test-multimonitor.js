'use strict';
/**
 * Multi-monitor logic, exercised against synthetic display sets.
 *
 * This machine has one screen attached, so the two- and three-monitor paths
 * cannot be verified against real hardware. The display shapes here match what
 * src/displays.js actually produces (verified against the real adapter), and
 * every function under test takes the display list as an argument, so the
 * logic is covered even when the hardware is not.
 *
 *   node tools/test-multimonitor.js
 */
const assert = require('assert');
const layout = require('../src/layout');
const displays = require('../src/displays');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL ${name}\n         ${err.message}`);
  }
}

/* ------------------------------------------------------------- fixtures */

// Laptop panel, left; Lenovo external, right; a second identical Lenovo above.
const LAPTOP = {
  index: 0, key: 'CMN1621', name: 'Integrated Monitor', hardwareId: 'CMN1621',
  uid: 'UID8388688', instanceId: 'DISPLAY\\CMN1621\\4&2F618693&0&UID8388688',
  primary: true, internal: true,
  bounds: { x: 0, y: 0, w: 1920, h: 1200 }, workArea: { x: 0, y: 0, w: 1920, h: 1140 },
};
const LENOVO = {
  index: 1, key: 'LEN61F6', name: 'LEN T23i-20', hardwareId: 'LEN61F6',
  uid: 'UID4354', instanceId: 'DISPLAY\\LEN61F6\\5&F418EF9&0&UID4354',
  primary: false, internal: false,
  bounds: { x: 1920, y: 0, w: 1920, h: 1080 }, workArea: { x: 1920, y: 0, w: 1920, h: 1080 },
};
const LENOVO_2 = {
  index: 2, key: 'LEN61F6#UID4355', name: 'LEN T23i-20 (2)', hardwareId: 'LEN61F6',
  uid: 'UID4355', instanceId: 'DISPLAY\\LEN61F6\\5&F418EF9&0&UID4355',
  primary: false, internal: false,
  bounds: { x: 1920, y: -1080, w: 1920, h: 1080 }, workArea: { x: 1920, y: -1080, w: 1920, h: 1080 },
};

const ONE = [LAPTOP];
const TWO = [LAPTOP, LENOVO];
const THREE = [LAPTOP, LENOVO, LENOVO_2];

/* ---------------------------------------------------- placement by key */

console.log('\nplacement resolves monitors by identity');

test('preset on the primary when no monitor is named', () => {
  const { box } = layout.resolvePlace('left-half', { monitors: TWO });
  assert.deepStrictEqual(box, { x: 0, y: 0, w: 960, h: 1140 });
});

test('preset on a named secondary monitor', () => {
  const { box } = layout.resolvePlace({ preset: 'right-half', monitor: 'LEN61F6' }, { monitors: TWO });
  assert.deepStrictEqual(box, { x: 2880, y: 0, w: 960, h: 1080 });
});

test('monitor may also be given by friendly name', () => {
  const { box } = layout.resolvePlace({ preset: 'left-half', monitor: 'LEN T23i-20' }, { monitors: TWO });
  assert.deepStrictEqual(box, { x: 1920, y: 0, w: 960, h: 1080 });
});

test('numeric index still works for older setups', () => {
  const { box } = layout.resolvePlace({ preset: 'left-half', monitor: 1 }, { monitors: TWO });
  assert.deepStrictEqual(box, { x: 1920, y: 0, w: 960, h: 1080 });
});

test('two identical monitors are told apart by their UID-suffixed keys', () => {
  const a = layout.resolvePlace({ preset: 'full', monitor: 'LEN61F6' }, { monitors: THREE }).box;
  const b = layout.resolvePlace({ preset: 'full', monitor: 'LEN61F6#UID4355' }, { monitors: THREE }).box;
  assert.deepStrictEqual(a, { x: 1920, y: 0, w: 1920, h: 1080 });
  assert.deepStrictEqual(b, { x: 1920, y: -1080, w: 1920, h: 1080 });
});

test('grid cells resolve against the named monitor work area', () => {
  const { box } = layout.resolvePlace({ grid: '2x2', cell: 3, monitor: 'LEN61F6' }, { monitors: TWO });
  assert.deepStrictEqual(box, { x: 2880, y: 540, w: 960, h: 540 });
});

test('a monitor that is not attached is an error, not a silent fallback', () => {
  assert.throws(
    () => layout.resolvePlace({ preset: 'left-half', monitor: 'LEN61F6' }, { monitors: ONE }),
    /Monitor "LEN61F6" is not connected/);
});

test('lenient mode tolerates a missing monitor, for file validation', () => {
  const { box } = layout.resolvePlace(
    { preset: 'left-half', monitor: 'LEN61F6' }, { monitors: ONE, lenient: true });
  assert.deepStrictEqual(box, { x: 0, y: 0, w: 960, h: 1140 });
});

/* ------------------------------------------------------------- describe */

console.log('\ncapture describes boxes with monitor keys');

test('single monitor leaves the monitor implicit', () => {
  const out = layout.describeBox({ x: 0, y: 0, w: 960, h: 1140 }, 'CMN1621', ONE);
  assert.strictEqual(out, 'left-half');
});

test('multi monitor names the monitor by key', () => {
  const out = layout.describeBox({ x: 1920, y: 0, w: 960, h: 1080 }, 'LEN61F6', TWO);
  assert.deepStrictEqual(out, { preset: 'left-half', monitor: 'LEN61F6' });
});

test('non-preset boxes keep fractions plus the monitor key', () => {
  const out = layout.describeBox({ x: 2112, y: 108, w: 1152, h: 756 }, 'LEN61F6', TWO);
  assert.strictEqual(out.units, 'fraction');
  assert.strictEqual(out.monitor, 'LEN61F6');
  assert.strictEqual(out.x, 0.1);
  assert.strictEqual(out.w, 0.6);
});

test('a described box round-trips back to the same pixels', () => {
  const original = { x: 2112, y: 108, w: 1152, h: 756 };
  const described = layout.describeBox(original, 'LEN61F6', TWO);
  const { box } = layout.resolvePlace(described, { monitors: TWO });
  assert.deepStrictEqual(box, original);
});

/* ---------------------------------------------------------- requirements */

console.log('\nrequirements gate whether a setup can run');

test('no requires means always runnable', () => {
  assert.strictEqual(displays.checkRequirements(null, ONE).ok, true);
});

test('required monitors present -> ok', () => {
  const r = displays.checkRequirements({ monitors: ['CMN1621', 'LEN61F6'] }, TWO);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.satisfied.length, 2);
});

test('required monitor missing -> blocked, and named in the reason', () => {
  const r = displays.checkRequirements(
    { monitors: ['CMN1621', 'LEN61F6'], monitorNames: { LEN61F6: 'LEN T23i-20' } }, ONE);
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.missing, ['LEN61F6']);
  assert.match(r.problems[0], /LEN T23i-20 \(LEN61F6\)/);
});

test('several missing monitors are listed together', () => {
  const r = displays.checkRequirements({ monitors: ['CMN1621', 'LEN61F6', 'DEL A0C2'] }, ONE);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.missing.length, 2);
  assert.match(r.problems[0], /^Monitors not connected/);
});

test('exact monitor count is enforced', () => {
  assert.strictEqual(displays.checkRequirements({ monitorCount: 2 }, TWO).ok, true);
  assert.strictEqual(displays.checkRequirements({ monitorCount: 2 }, ONE).ok, false);
  assert.strictEqual(displays.checkRequirements({ monitorCount: 2 }, THREE).ok, false,
    'three attached must not satisfy an exact count of two');
});

test('atLeast mode allows extra monitors', () => {
  const req = { monitorCount: 2, monitorCountMode: 'atLeast' };
  assert.strictEqual(displays.checkRequirements(req, THREE).ok, true);
  assert.strictEqual(displays.checkRequirements(req, ONE).ok, false);
});

test('identity and count requirements combine', () => {
  const req = { monitors: ['CMN1621', 'LEN61F6'], monitorCount: 2 };
  assert.strictEqual(displays.checkRequirements(req, TWO).ok, true);
  const r = displays.checkRequirements(req, THREE);
  assert.strictEqual(r.ok, false, 'right monitors but too many attached');
  assert.strictEqual(r.missing.length, 0);
});

test('requirement summary reads sensibly', () => {
  const text = displays.describeRequirements({
    monitors: ['CMN1621', 'LEN61F6'],
    monitorNames: { CMN1621: 'Integrated Monitor', LEN61F6: 'LEN T23i-20' },
    monitorCount: 2,
  });
  assert.match(text, /2 monitors/);
  assert.match(text, /Integrated Monitor .* \+ .*LEN T23i-20/);
});

/* ---------------------------------------------------------------- report */

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
