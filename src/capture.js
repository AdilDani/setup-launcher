'use strict';
/**
 * Snapshots the current desktop into a setup plan.
 *
 * Geometry alone would only tell us where windows are, not how to recreate
 * them, so this also reads each process's real command line via CIM. That is
 * what lets a captured step reopen VS Code on the right folder or a terminal
 * in the right directory, rather than just launching a bare app.
 */
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);
const win32 = require('./win32');
const layout = require('./layout');
const displaysMod = require('./displays');
const { KNOWN } = require('./apps');

/** exe name -> friendly alias, derived from the resolver's own table. */
const ALIAS_BY_PROCESS = (() => {
  const m = new Map();
  for (const [alias, def] of Object.entries(KNOWN)) {
    if (def.process && !m.has(def.process.toLowerCase())) m.set(def.process.toLowerCase(), alias);
  }
  return m;
})();

/** Flags that describe a single launch, not a reproducible setup. */
const NOISE_ARG = /^(--(type|field-trial-handle|mojo-|lang=|service-sandbox|no-appcompat-clear|enable-features=|disable-features=|user-data-dir=|remote-debugging|first-renderer|crashpad|annotation|initial-client|from-installer|prefetch|force-launch|allow-pre-commit|flag-switches|no-startup-window|do-not-de-elevate|restore-last-session|win-session-start)|-Embedding$|\/prefetch)/i;

/** Browsers need different treatment: their args and titles are per-session. */
const BROWSER_PROCESSES = new Set(['chrome.exe', 'msedge.exe', 'firefox.exe', 'brave.exe', 'opera.exe']);

/** Hosts UWP apps; the window's own title is the only usable identity. */
const UWP_HOST = 'applicationframehost.exe';

/**
 * Async on purpose: this is a ~3s WMI query, and it runs in the Electron main
 * process. Doing it synchronously stops the main process servicing window
 * messages, which freezes the whole UI rather than merely delaying it.
 */
async function readCommandLines() {
  try {
    const { stdout } = await execFileAsync('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command',
       'Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress'],
      { encoding: 'utf8', timeout: 25000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
    const rows = JSON.parse(stdout);
    const map = new Map();
    for (const r of (Array.isArray(rows) ? rows : [rows])) {
      if (r && r.ProcessId && r.CommandLine) map.set(r.ProcessId, r.CommandLine);
    }
    return map;
  } catch {
    return new Map(); // capture still works, just without arguments
  }
}

/** Split a Windows command line into argv, honouring quoted segments. */
function parseCommandLine(cmdline) {
  const args = [];
  let cur = '';
  let quoted = false;
  let has = false;
  for (let i = 0; i < cmdline.length; i++) {
    const c = cmdline[i];
    if (c === '"') { quoted = !quoted; has = true; continue; }
    if (!quoted && /\s/.test(c)) {
      if (has || cur) { args.push(cur); cur = ''; has = false; }
      continue;
    }
    cur += c;
  }
  if (has || cur) args.push(cur);
  return args;
}

function aliasFor(win) {
  const proc = String(win.process || '').toLowerCase();
  return ALIAS_BY_PROCESS.get(proc) || null;
}

/**
 * A title regex stable enough to re-find this window later: strip the app's
 * own suffix and any leading unsaved/notification markers.
 */
function titleHint(title, process) {
  if (!title) return null;
  let t = String(title)
    .replace(/\s+[-–—]\s+(Visual Studio Code|Google Chrome|Microsoft.?\s?Edge|Mozilla Firefox|File Explorer|Notepad|Brave)\s*$/i, '')
    .replace(/^\(\d+\)\s*/, '')      // "(507) " unread counters
    .replace(/^[*●•◑✳]\s*/, '')      // dirty/attention markers
    .trim();
  if (!t || t.length < 3) return null;
  if (t.length > 40) t = t.slice(0, 40);
  return t;
}

/** Monitor reference for a captured window: a stable key, never an index. */
function monitorRefFor(win, monitors) {
  const mon = monitors[win.monitorIndex] || monitors.find((m) => m.primary) || monitors[0];
  return mon ? (mon.key || mon.index) : null;
}

function placeFor(win, monitors) {
  const ref = monitorRefFor(win, monitors);
  if (!win.maximized) return layout.describeBox(win.bounds, ref, monitors);
  return monitors.length > 1 ? { preset: 'maximized', monitor: ref } : 'maximized';
}

function stepForWindow(win, cmdlines, monitors) {
  const alias = aliasFor(win);
  const proc = String(win.process || '').toLowerCase();
  const cmdline = cmdlines.get(win.pid);
  const argv = cmdline ? parseCommandLine(cmdline) : [];
  const args = argv.slice(1).filter((a) => !NOISE_ARG.test(a));
  const label = titleHint(win.title, win.process) || win.process;

  // A browser: the open tabs are the point, and we cannot read them from the
  // outside, so emit a tabs list to fill in rather than a bare relaunch.
  if (BROWSER_PROCESSES.has(proc)) {
    const profileArg = args.find((a) => /^--profile-directory=/i.test(a));
    const step = {
      type: 'browser',
      label,
      browser: alias || proc.replace(/\.exe$/, ''),
      tabs: [],
      place: placeFor(win, monitors),
      match: { process: win.process },
      _note: `was showing "${win.title}" — add the URLs you want in "tabs"`,
    };
    if (profileArg) step.profile = profileArg.split('=').slice(1).join('=');
    return step;
  }

  // A UWP app: the real program is behind the frame host, but its window title
  // is usually the Start-menu name, which the app resolver can look up.
  if (proc === UWP_HOST) {
    return {
      type: 'launch',
      label,
      app: win.title,
      place: placeFor(win, monitors),
      match: { title: win.title },
      _note: 'Store app — resolved by its Start menu name',
    };
  }

  const step = {
    type: 'launch',
    label,
    app: alias || win.exePath || win.process,
  };
  if (args.length) step.args = args;
  step.place = placeFor(win, monitors);

  const match = { process: win.process };
  // Titles change as you work; only keep one when it looks like a stable
  // identity (a project or folder name) rather than a document of the moment.
  const hint = titleHint(win.title, win.process);
  if (hint && args.some((a) => hint.includes(path.basename(a)))) match.title = hint;
  step.match = match;

  // Recorded so an unrecognised app is still identifiable when editing later.
  if (!alias && win.exePath) step._exe = win.exePath;
  if (!cmdline) step._note = 'command line unavailable — arguments may be missing';

  return step;
}

/**
 * @param {object} opts
 *   exclude   array of process names to skip (case-insensitive)
 *   only      array of window ids to include; everything else is skipped
 * @returns {{name, createdFrom, capturedAt, monitors, steps}}
 */
async function captureSetup(opts = {}) {
  const monitors = await displaysMod.listDisplaysAsync({ refresh: true, nameOverrides: opts.nameOverrides || {} });
  const exclude = new Set((opts.exclude || []).map((s) => s.toLowerCase()));
  const only = opts.only ? new Set(opts.only) : null;

  const windows = win32.listWindows()
    .filter((w) => w.bounds)
    .filter((w) => w.pid !== process.pid)   // never capture the manager itself
    .filter((w) => !exclude.has(String(w.process || '').toLowerCase()))
    .filter((w) => (only ? only.has(w.id) : true));

  const cmdlines = await readCommandLines();

  // Back-to-front, so the window that was on top ends up focused at the end.
  const steps = windows.slice().reverse().map((w) => stepForWindow(w, cmdlines, monitors));

  const doc = {
    name: opts.name || 'Captured setup',
    description: opts.description || `Captured ${new Date().toLocaleString()}`,
    createdFrom: 'capture',
    capturedAt: new Date().toISOString(),
    displays: monitors.map((m) => ({
      key: m.key, name: m.name, index: m.index, primary: m.primary,
      bounds: m.bounds, workArea: m.workArea, vendor: m.vendor, internal: m.internal,
    })),
    steps,
  };

  // A multi-monitor capture only makes sense on the screens it was taken from,
  // so record which ones it needs. Requiring only the monitors actually used
  // keeps it from failing over a screen the layout never touches.
  if (monitors.length > 1 && opts.requireMonitors !== false) {
    const usedKeys = [...new Set(windows.map((w) => monitorRefFor(w, monitors)).filter(Boolean))];
    const ordered = monitors.filter((m) => usedKeys.includes(m.key)).map((m) => m.key);
    if (ordered.length) {
      doc.requires = {
        monitors: ordered,
        monitorNames: Object.fromEntries(
          monitors.filter((m) => ordered.includes(m.key)).map((m) => [m.key, m.name])),
      };
      if (opts.requireExactCount) doc.requires.monitorCount = monitors.length;
    }
  }

  return doc;
}

/** Window list for the capture picker, with the alias each one would use. */
async function listCapturable({ nameOverrides = {} } = {}) {
  const monitors = await displaysMod.listDisplaysAsync({ refresh: true, nameOverrides });
  return win32.listWindows().filter((w) => w.pid !== process.pid).map((w) => {
    const mon = monitors[w.monitorIndex] || monitors[0];
    return {
      id: w.id,
      title: w.title,
      process: w.process,
      exePath: w.exePath,
      alias: aliasFor(w),
      bounds: w.bounds,
      maximized: w.maximized,
      monitorIndex: w.monitorIndex,
      monitorKey: mon ? mon.key : null,
      monitorName: mon ? mon.name : null,
      place: placeFor(w, monitors),
    };
  });
}

module.exports = { captureSetup, listCapturable, parseCommandLine };
