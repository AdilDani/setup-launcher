'use strict';
/**
 * Turns a `place` value from a setup file into an absolute pixel box.
 *
 * A place can be:
 *   "left-half"                     a named preset (see PRESETS)
 *   { preset: "left-half", monitor: 1 }
 *   { x: 0, y: 0, w: 0.5, h: 1 }    fractions of the monitor work area
 *   { x: 0, y: 0, w: 960, h: 1140 } absolute pixels
 *   { grid: "3x2", cell: 0 }        grid slot, or cell: [col, row, colSpan, rowSpan]
 *   "maximized" / "minimized"       handled as window state, not a box
 *
 * `monitor` may be an index, but should preferably be a stable monitor key
 * ("LEN61F6") — see src/displays.js for why indices are unreliable.
 */
const displays = require('./displays');

// Fractions of the work area: [x, y, w, h].
const PRESETS = {
  'full':              [0, 0, 1, 1],
  'maximized':         [0, 0, 1, 1],
  'left-half':         [0, 0, 1 / 2, 1],
  'right-half':        [1 / 2, 0, 1 / 2, 1],
  'top-half':          [0, 0, 1, 1 / 2],
  'bottom-half':       [0, 1 / 2, 1, 1 / 2],
  'left-third':        [0, 0, 1 / 3, 1],
  'center-third':      [1 / 3, 0, 1 / 3, 1],
  'right-third':       [2 / 3, 0, 1 / 3, 1],
  'left-two-thirds':   [0, 0, 2 / 3, 1],
  'right-two-thirds':  [1 / 3, 0, 2 / 3, 1],
  'left-quarter':      [0, 0, 1 / 4, 1],
  'right-quarter':     [3 / 4, 0, 1 / 4, 1],
  'left-three-quarters':  [0, 0, 3 / 4, 1],
  'right-three-quarters': [1 / 4, 0, 3 / 4, 1],
  'top-left':          [0, 0, 1 / 2, 1 / 2],
  'top-right':         [1 / 2, 0, 1 / 2, 1 / 2],
  'bottom-left':       [0, 1 / 2, 1 / 2, 1 / 2],
  'bottom-right':      [1 / 2, 1 / 2, 1 / 2, 1 / 2],
  'center':            [1 / 8, 1 / 8, 3 / 4, 3 / 4],
  'centered':          [1 / 8, 1 / 8, 3 / 4, 3 / 4],
  'center-large':      [1 / 16, 1 / 16, 7 / 8, 7 / 8],
  'center-small':      [1 / 4, 1 / 4, 1 / 2, 1 / 2],
};

const PRESET_NAMES = Object.keys(PRESETS);

/** States that describe a window mode rather than a rectangle. */
const STATE_PLACES = new Set(['maximized', 'minimized', 'fullscreen']);

/**
 * Resolve a `monitor` spec against the attached displays.
 *
 * A missing named monitor is an error rather than a silent fall back to the
 * primary: quietly piling every window onto one screen is worse than saying
 * the setup cannot run. `lenient` is for validation, which checks file shape
 * rather than what happens to be plugged in right now.
 */
function monitorFor(spec, monitors, { lenient = false } = {}) {
  if (!monitors || !monitors.length) return null;
  const hit = displays.resolveMonitorSpec(spec, monitors);
  if (hit) return hit;
  if (spec == null || lenient) return monitors.find((m) => m.primary) || monitors[0];
  throw new Error(`Monitor "${spec}" is not connected`);
}

/** Values in [0,1] mean "fraction of the work area"; anything larger is pixels. */
function isFractional(v) {
  return typeof v === 'number' && v >= 0 && v <= 1;
}

function fromFractions([fx, fy, fw, fh], area, gap) {
  const x = area.x + fx * area.w;
  const y = area.y + fy * area.h;
  const w = fw * area.w;
  const h = fh * area.h;
  return applyGap({ x, y, w, h }, gap);
}

function applyGap(box, gap) {
  if (!gap) return round(box);
  return round({
    x: box.x + gap, y: box.y + gap,
    w: box.w - gap * 2, h: box.h - gap * 2,
  });
}

function round(b) {
  return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) };
}

function parseGrid(spec) {
  const m = /^(\d+)\s*x\s*(\d+)$/i.exec(String(spec).trim());
  if (!m) return null;
  return { cols: Number(m[1]), rows: Number(m[2]) };
}

/**
 * @returns {{box: object|null, state: string|null, monitor: object|null}}
 *   `box` is null when the place is a pure state (maximized/minimized).
 */
function resolvePlace(place, opts = {}) {
  const monitors = opts.monitors || displays.listDisplays();
  const gap = opts.gap || 0;
  const lenient = !!opts.lenient;

  if (place == null) return { box: null, state: null, monitor: null };

  // "left-half" or "maximized"
  if (typeof place === 'string') {
    const key = place.trim().toLowerCase();
    if (STATE_PLACES.has(key) && key !== 'maximized') {
      return { box: null, state: key, monitor: monitorFor(null, monitors, { lenient }) };
    }
    if (key === 'maximized') {
      // Prefer the real maximize (keeps the OS snap state) over a full-size box.
      return { box: null, state: 'maximized', monitor: monitorFor(null, monitors, { lenient }) };
    }
    const preset = PRESETS[key];
    if (!preset) throw new Error(`Unknown place preset "${place}". Known: ${PRESET_NAMES.join(', ')}`);
    const mon = monitorFor(null, monitors, { lenient });
    return { box: fromFractions(preset, mon.workArea, gap), state: 'normal', monitor: mon };
  }

  if (typeof place !== 'object') throw new Error(`Invalid place: ${JSON.stringify(place)}`);

  const mon = monitorFor(place.monitor, monitors, { lenient });
  const area = place.area === 'monitor' ? mon.bounds : mon.workArea;
  const g = place.gap != null ? place.gap : gap;

  if (place.state && STATE_PLACES.has(place.state) && !place.preset && place.x == null) {
    return { box: null, state: place.state, monitor: mon };
  }

  if (place.preset) {
    const key = String(place.preset).trim().toLowerCase();
    if (key === 'maximized') return { box: null, state: 'maximized', monitor: mon };
    const preset = PRESETS[key];
    if (!preset) throw new Error(`Unknown place preset "${place.preset}". Known: ${PRESET_NAMES.join(', ')}`);
    return { box: fromFractions(preset, area, g), state: 'normal', monitor: mon };
  }

  if (place.grid) {
    const grid = parseGrid(place.grid);
    if (!grid) throw new Error(`Invalid grid "${place.grid}" (expected e.g. "3x2")`);
    const { cols, rows } = grid;
    let col, row, colSpan = 1, rowSpan = 1;
    if (Array.isArray(place.cell)) {
      [col, row, colSpan = 1, rowSpan = 1] = place.cell;
    } else {
      const n = Number(place.cell) || 0; // left-to-right, top-to-bottom
      col = n % cols;
      row = Math.floor(n / cols);
    }
    return {
      box: fromFractions([col / cols, row / rows, colSpan / cols, rowSpan / rows], area, g),
      state: 'normal',
      monitor: mon,
    };
  }

  if (place.x != null || place.w != null) {
    const fx = place.x != null ? place.x : 0;
    const fy = place.y != null ? place.y : 0;
    const fw = place.w != null ? place.w : 1;
    const fh = place.h != null ? place.h : 1;
    const fractional = place.units === 'fraction' ||
      (place.units !== 'px' && [fx, fy, fw, fh].every(isFractional));
    const box = fractional
      ? fromFractions([fx, fy, fw, fh], area, g)
      : applyGap({ x: area.x + fx, y: area.y + fy, w: fw, h: fh }, g);
    return { box, state: place.state || 'normal', monitor: mon };
  }

  throw new Error(`Place object has nothing to position by: ${JSON.stringify(place)}`);
}

/**
 * Describe a captured box as fractions of its monitor, so a saved setup keeps
 * working if the resolution changes. Falls back to pixels when the box does
 * not land on a clean fraction.
 */
function describeBox(box, monitorRef, monitors) {
  const list = monitors || displays.listDisplays();
  const mon = monitorFor(monitorRef, list, { lenient: true });
  const area = mon.workArea;

  // With one screen the monitor is implicit; with several, always name it, and
  // by key rather than index so the setup survives displays being reordered.
  const namedMonitor = list.length > 1 ? (mon.key || mon.index) : null;
  const frac = {
    x: (box.x - area.x) / area.w,
    y: (box.y - area.y) / area.h,
    w: box.w / area.w,
    h: box.h / area.h,
  };

  // If it matches a preset within a couple of percent, name it: far more
  // readable in the saved file, and resolution independent.
  for (const [name, p] of Object.entries(PRESETS)) {
    if (name === 'full' || name === 'maximized' || name === 'centered' ) continue;
    const close = Math.abs(frac.x - p[0]) < 0.02 && Math.abs(frac.y - p[1]) < 0.02 &&
                  Math.abs(frac.w - p[2]) < 0.02 && Math.abs(frac.h - p[3]) < 0.02;
    if (close) return namedMonitor ? { preset: name, monitor: namedMonitor } : name;
  }

  const out = {
    x: Number(frac.x.toFixed(4)),
    y: Number(frac.y.toFixed(4)),
    w: Number(frac.w.toFixed(4)),
    h: Number(frac.h.toFixed(4)),
    units: 'fraction',
  };
  if (namedMonitor) out.monitor = namedMonitor;
  return out;
}

module.exports = { resolvePlace, describeBox, PRESETS, PRESET_NAMES, STATE_PLACES };
