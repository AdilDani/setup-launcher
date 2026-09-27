'use strict';
/**
 * Executes a setup plan: launches things, waits for their windows to appear,
 * then positions them. Every step reports progress through `onEvent` so the UI
 * can show a live log, and a failing step never aborts the rest of the run.
 */
const { spawn } = require('child_process');
const path = require('path');
const win32 = require('./win32');
const layout = require('./layout');
const displays = require('./displays');
const virtualDesktops = require('./desktops');
const { resolveApp } = require('./apps');

const DEFAULT_WAIT_MS = 15000;
const POLL_MS = 150;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* --------------------------------------------------------------- matching */

function toRegExp(v) {
  if (v == null) return null;
  if (v instanceof RegExp) return v;
  const s = String(v);
  const m = /^\/(.*)\/([gimsuy]*)$/.exec(s);   // "/^Gmail/i" style
  if (m) return new RegExp(m[1], m[2]);
  return new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); // substring
}

/** Does a window description satisfy a match spec? */
function windowMatches(w, spec) {
  if (!spec) return true;
  if (spec.process) {
    const want = String(spec.process).toLowerCase();
    if (String(w.process || '').toLowerCase() !== want) return false;
  }
  if (spec.class && String(w.className || '').toLowerCase() !== String(spec.class).toLowerCase()) return false;
  if (spec.title && !toRegExp(spec.title).test(w.title || '')) return false;
  if (spec.titleNot && toRegExp(spec.titleNot).test(w.title || '')) return false;
  if (spec.exe) {
    const want = String(spec.exe).toLowerCase();
    if (!String(w.exePath || '').toLowerCase().includes(want)) return false;
  }
  return true;
}

function findWindows(spec) {
  return win32.listWindows().filter((w) => windowMatches(w, spec));
}

/**
 * Wait for a window satisfying `spec` that was not in `before`.
 * Returns the window description, or null on timeout.
 */
async function waitForNewWindow(spec, before, timeoutMs, token) {
  const deadline = Date.now() + timeoutMs;
  const seen = new Set(before);
  let lastSeen = null;
  while (Date.now() < deadline) {
    // The wait for a slow app is where a run spends most of its time, so this
    // is the one place cancelling has to be responsive.
    if (token && token.cancelled) return null;
    const candidates = win32.listWindows().filter((w) => !seen.has(w.id) && windowMatches(w, spec));
    if (candidates.length) {
      lastSeen = candidates[0];
      // Give the app a beat to finish sizing itself before we override it,
      // otherwise the app's own restore-geometry lands after ours.
      await sleep(250);
      const still = win32.listWindows().find((w) => w.id === lastSeen.id);
      return still || lastSeen;
    }
    await sleep(POLL_MS);
  }
  return null;
}

/* -------------------------------------------------------------- launching */

function spawnDetached(cmd, args, opts = {}) {
  const child = spawn(cmd, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: !!opts.hidden,
    cwd: opts.cwd || undefined,
    env: opts.env ? { ...process.env, ...opts.env } : process.env,
    windowsVerbatimArguments: !!opts.verbatim,
  });
  child.unref();
  return child;
}

/**
 * Launch elevated, via the shell's runas verb so Windows raises the UAC prompt.
 *
 * Note that an elevated window cannot then be positioned unless Setup Launcher
 * is itself elevated — see isElevationBlocked. The step still runs; placement is
 * what degrades, and applyPlacement explains why when it does.
 */
function spawnElevated(target, args, opts = {}) {
  const list = args.length
    ? ` -ArgumentList ${args.map((a) => `'${String(a).replace(/'/g, "''")}'`).join(',')}`
    : '';
  const cwd = opts.cwd ? ` -WorkingDirectory '${String(opts.cwd).replace(/'/g, "''")}'` : '';
  const ps = `Start-Process -FilePath '${String(target).replace(/'/g, "''")}' -Verb RunAs${list}${cwd}`;
  return spawnDetached('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
    { ...opts, hidden: true });
}

/** Start whatever `resolveApp` gave us, whichever form it took. */
function launchResolved(resolved, args, opts) {
  if (opts.admin && resolved.kind === 'exe') {
    return spawnElevated(resolved.target, [...resolved.extraArgs, ...args], opts);
  }
  switch (resolved.kind) {
    case 'exe':
      // Node refuses to spawn .bat/.cmd directly (EINVAL since the 2024
      // BatBadBut fix); they have to go through cmd.exe.
      if (/\.(bat|cmd)$/i.test(resolved.target)) {
        // /s + one outer pair of quotes is the only form where cmd keeps every
        // inner quote, whatever mix of spaced paths and arguments follows.
        const line = [resolved.target, ...resolved.extraArgs, ...args]
          .map((a) => (/[\s"]/.test(a) ? `"${String(a).replace(/"/g, '""')}"` : a)).join(' ');
        return spawnDetached('cmd.exe', ['/d', '/s', '/c', `"${line}"`],
          { ...opts, hidden: true, verbatim: true });
      }
      return spawnDetached(resolved.target, [...resolved.extraArgs, ...args], opts);
    case 'appsfolder':
      return spawnDetached('explorer.exe', [`shell:AppsFolder\\${resolved.target}`], opts);
    case 'shell':
    default:
      // `start` needs an empty title argument first, or it eats the target.
      return spawnDetached('cmd.exe', ['/c', 'start', '', resolved.target, ...args], opts);
  }
}

/** Browser-specific command line for opening a set of tabs in one window. */
function browserArgs(resolved, step) {
  const urls = (step.tabs || []).filter(Boolean);
  const extra = step.args || [];
  if (resolved.browser === 'firefox') {
    const [first, ...rest] = urls;
    return [
      ...(step.private ? ['-private-window'] : []),
      ...(first ? ['-new-window', first] : ['-new-window']),
      ...rest.flatMap((u) => ['-new-tab', u]),
      ...extra,
    ];
  }
  // Chromium family (Chrome, Edge, Brave)
  return [
    ...(step.newWindow === false ? [] : ['--new-window']),
    ...(step.profile ? [`--profile-directory=${step.profile}`] : []),
    ...(step.private ? ['--incognito'] : []),
    ...extra,
    ...urls,
  ];
}

/* ------------------------------------------------------------- placement */

function applyPlacement(win, step, monitors, log) {
  if (!step.place && !step.state) return;
  const { box, state } = layout.resolvePlace(step.place || { state: step.state }, { monitors, gap: step.gap });
  const handle = win.handle;

  if (box) {
    const ok = win32.moveWindow(handle, box, { activate: !!step.focus });
    log(ok ? 'place' : 'warn',
      ok ? `positioned at ${box.x},${box.y} ${box.w}x${box.h}`
        // A refusal is nearly always the integrity-level boundary rather than a
        // bad rectangle, and saying so is the difference between a dead end and
        // something the user can act on.
        : win32.isElevationBlocked(handle)
          ? `Windows will not let us move "${trim(win.title)}" — it runs as administrator `
            + 'and Setup Launcher does not. Run Setup Launcher as administrator to place this window.'
          : 'SetWindowPos was refused');
    // Some apps (Electron ones especially) re-apply their own saved geometry
    // just after showing; a second nudge makes placement stick.
    setTimeout(() => { try { win32.moveWindow(handle, box, { activate: false }); } catch {} }, 400);
  }
  const finalState = step.state || (box ? null : state);
  if (finalState && finalState !== 'normal') {
    win32.setWindowState(handle, finalState);
    log('place', `state -> ${finalState}`);
  }
  if (step.focus) win32.focusWindow(handle);
}

/* ----------------------------------------------------------- step runners */

async function runLaunchStep(step, ctx) {
  const { log, monitors } = ctx;
  const isBrowser = step.type === 'browser';
  const appName = step.app || step.browser || (isBrowser ? 'chrome' : null);
  if (!appName) throw new Error('launch step needs an "app"');

  const resolved = resolveApp(appName);
  const matchSpec = {
    ...(step.match || {}),
    process: (step.match && step.match.process) || resolved.process || undefined,
  };

  // Reuse an already-open window instead of stacking duplicates, unless the
  // step explicitly wants a fresh one. A browser step with tabs always
  // launches: with newWindow false that is what adds the tabs to the open
  // window (or starts the browser with them, if none is running).
  const wantsNew = step.newWindow === true || (isBrowser && step.newWindow !== false);
  const addsTabs = isBrowser && (step.tabs || []).some(Boolean);
  if (!wantsNew && !addsTabs && step.reuse !== false) {
    const existing = findWindows(matchSpec);
    if (existing.length) {
      log('reuse', `${appName}: reusing open window "${trim(existing[0].title)}"`);
      applyPlacement(existing[0], step, monitors, log);
      return existing[0];
    }
  }

  const args = isBrowser ? browserArgs(resolved, step) : (step.args || []);
  const before = new Set(win32.listWindows().map((w) => w.id));

  log('launch', `${appName} (${resolved.source}) ${args.length ? args.join(' ') : ''}`.trim());
  try {
    launchResolved(resolved, args, { cwd: step.cwd, hidden: step.hidden, env: step.env, admin: step.admin });
  } catch (err) {
    throw new Error(`could not start ${appName}: ${err.message}`);
  }

  if (step.place || step.state || step.focus) {
    const waitMs = step.waitMs || DEFAULT_WAIT_MS;
    const win = await waitForNewWindow(matchSpec, before, waitMs, ctx.token);
    if (!win) {
      // Falling back to any matching window covers apps that reuse an existing
      // process (VS Code, browsers) and so never create a "new" one.
      const any = findWindows(matchSpec);
      if (any.length) {
        log('warn', `${appName}: no new window appeared, positioning the existing one`);
        applyPlacement(any[any.length - 1], step, monitors, log);
        return any[any.length - 1];
      }
      log('warn', `${appName}: no window within ${waitMs}ms, left unpositioned`);
      return null;
    }
    log('ok', `window "${trim(win.title)}"`);
    applyPlacement(win, step, monitors, log);
    return win;
  }
  return null;
}

async function runOpenStep(step, ctx) {
  const { log, monitors } = ctx;
  const target = step.target || step.path;
  if (!target) throw new Error('open step needs a "target"');

  const before = new Set(win32.listWindows().map((w) => w.id));
  if (step.with) {
    const resolved = resolveApp(step.with);
    log('open', `${target} with ${step.with}`);
    launchResolved(resolved, [...(step.args || []), target], { cwd: step.cwd });
    if (!step.match) step.match = { process: resolved.process };
  } else {
    log('open', target);
    spawnDetached('cmd.exe', ['/c', 'start', '', target], { cwd: step.cwd });
  }

  if (step.place || step.state) {
    const win = await waitForNewWindow(step.match || {}, before, step.waitMs || DEFAULT_WAIT_MS, ctx.token);
    if (win) {
      log('ok', `window "${trim(win.title)}"`);
      applyPlacement(win, step, monitors, log);
      return win;
    }
    log('warn', 'opened, but no matching window appeared to position');
  }
  return null;
}

function runCommandStep(step, ctx) {
  const { log } = ctx;
  const cmd = step.command;
  if (!cmd) throw new Error('run step needs a "command"');
  log('run', cmd);

  return new Promise((resolve, reject) => {
    const usePs = step.shell === 'powershell';
    const child = usePs
      ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd],
              { detached: !step.wait, stdio: 'ignore', windowsHide: step.hidden !== false, cwd: step.cwd })
      // Verbatim: Node would otherwise escape quotes inside the command as \",
      // which cmd.exe does not understand, so `-File "C:\x.ps1"` arrives with
      // literal quotes in the path.
      : spawn('cmd.exe', ['/c', cmd],
              { detached: !step.wait, stdio: 'ignore', windowsHide: step.hidden !== false, cwd: step.cwd,
                windowsVerbatimArguments: true });

    if (!step.wait) { child.unref(); return resolve(null); }
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0 || step.ignoreExitCode) resolve(null);
      else reject(new Error(`command exited with code ${code}`));
    });
  });
}

function runCloseStep(step, ctx) {
  const { log } = ctx;
  const targets = findWindows(step.match || {});
  if (!targets.length) { log('skip', 'nothing matched, nothing to close'); return null; }
  for (const w of targets) {
    win32.closeWindow(w.handle);
    log('close', `${w.process} "${trim(w.title)}"`);
  }
  return null;
}

function runMoveStep(step, ctx) {
  const { log, monitors } = ctx;
  const targets = findWindows(step.match || {});
  if (!targets.length) { log('warn', 'no window matched'); return null; }
  const target = step.all ? targets : [targets[0]];
  for (const w of target) {
    log('move', `${w.process} "${trim(w.title)}"`);
    applyPlacement(w, step, monitors, log);
  }
  return target[0];
}

function runFocusStep(step, ctx) {
  const { log } = ctx;
  const targets = findWindows(step.match || {});
  if (!targets.length) { log('warn', 'no window matched'); return null; }
  win32.focusWindow(targets[0].handle);
  log('focus', `${targets[0].process} "${trim(targets[0].title)}"`);
  return targets[0];
}

const trim = (s, n = 48) => {
  const t = String(s || '');
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/* --------------------------------------------------------------- the run */

/**
 * Move to a virtual desktop, so the steps that follow land there.
 *
 * This is the whole of the app's virtual desktop story, and it is deliberately
 * small: a window opens on whichever desktop is active, so switching before
 * launching puts it in the right place with no need to move it afterwards —
 * which Windows would refuse to do anyway.
 */
async function switchToDesktop(index, log) {
  if (index == null) return true;
  if (!virtualDesktops.isAvailable()) {
    log('warn', 'virtual desktops unavailable; running everything on the current desktop');
    return false;
  }
  if (virtualDesktops.currentDesktopIndex() === index) return true;

  const res = await virtualDesktops.ensureDesktop(index);
  if (res.ok) {
    log('desktop', `on desktop ${index + 1} of ${res.count}`
      + (res.created ? ` (created ${res.created})` : ''));
  } else {
    log('warn', `could not reach desktop ${index + 1}; continuing on desktop ${res.index + 1}`);
  }
  return res.ok;
}

async function runDesktopStep(step, ctx) {
  const index = step.desktop != null ? step.desktop : step.index;
  if (index == null) throw new Error('desktop step needs a "desktop" index');
  await switchToDesktop(index, ctx.log);
}

const HANDLERS = {
  launch: runLaunchStep,
  browser: runLaunchStep,
  app: runLaunchStep,
  desktop: runDesktopStep,
  open: runOpenStep,
  run: runCommandStep,
  command: runCommandStep,
  close: runCloseStep,
  move: runMoveStep,
  position: runMoveStep,
  focus: runFocusStep,
  delay: async (step, ctx) => { ctx.log('wait', `${step.ms || 500}ms`); await sleep(step.ms || 500); },
  wait: async (step, ctx) => { ctx.log('wait', `${step.ms || 500}ms`); await sleep(step.ms || 500); },
};

/**
 * @param {object} setup      a setup document ({ name, steps: [...] })
 * @param {function} onEvent  ({phase, step, index, level, message}) => void
 * @returns {Promise<{ok:boolean, errors:Array}>}
 */
async function runSetup(setup, onEvent = () => {}, opts = {}) {
  const monitors = await displays.listDisplaysAsync({ refresh: true, nameOverrides: opts.nameOverrides || {} });
  const steps = setup.steps || [];
  const errors = [];

  // Monitor requirements are checked before anything launches. Half-applying a
  // three-screen layout onto one screen is worse than not starting at all.
  const requirements = displays.checkRequirements(setup.requires, monitors);
  if (!requirements.ok) {
    onEvent({
      phase: 'blocked',
      level: 'error',
      message: `Cannot run "${setup.name || setup.id}": ${requirements.problems.join('; ')}`,
      requirements,
    });
    return { ok: false, blocked: true, requirements, errors: requirements.problems.map((message) => ({ message })) };
  }

  // Cancellation is a plain mutable flag rather than an AbortSignal: the caller
  // owns it, can set it from an IPC handler at any time, and every check is a
  // synchronous read with no listener bookkeeping.
  const token = opts.token || { cancelled: false };

  // Where the user was before we started moving them around.
  const startDesktop = virtualDesktops.isAvailable() ? virtualDesktops.currentDesktopIndex() : -1;

  const active = steps.filter((s) => s.enabled !== false).length;
  onEvent({
    phase: 'start',
    message: `Running "${setup.name || setup.id}" — ${active} step(s)`
      + (active < steps.length ? ` (${steps.length - active} disabled)` : '')
      + (monitors.length > 1 ? ` on ${monitors.length} monitors` : ''),
    total: steps.length,
  });

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const label = step.label || step.app || step.browser || step.target || step.command || step.type;
    const log = (level, message) => onEvent({ phase: 'step', index: i, step, level, message, label });

    // Cancelling stops the steps that have not started. What already launched
    // stays — killing the user's apps because they changed their mind would be
    // a far worse surprise than leaving them open.
    if (token.cancelled) {
      onEvent({
        phase: 'cancelled',
        level: 'warn',
        message: `Cancelled — ${steps.length - i} step(s) not run`,
        index: i,
      });
      break;
    }

    // A step switched off in the UI stays in the file — it is muted, not lost.
    if (step.enabled === false) {
      onEvent({
        phase: 'step-skip', index: i, step, label, level: 'skip',
        message: `${i + 1}/${steps.length} ${label} — disabled`,
      });
      continue;
    }

    const handler = HANDLERS[step.type];
    if (!handler) {
      const message = `unknown step type "${step.type}"`;
      errors.push({ index: i, message });
      onEvent({ phase: 'step', index: i, step, level: 'error', message, label });
      continue;
    }

    onEvent({ phase: 'step-start', index: i, step, label, message: `${i + 1}/${steps.length} ${label}` });
    try {
      const ctx = { log, monitors, setup, token };
      // Any step may name a desktop; getting there first is what makes the
      // window land there, so it happens before the handler runs.
      if (step.type !== 'desktop') await switchToDesktop(step.desktop, log);
      await handler(step, ctx);
      if (step.after) await sleep(step.after);
    } catch (err) {
      errors.push({ index: i, message: err.message });
      onEvent({ phase: 'step', index: i, step, level: 'error', message: err.message, label });
    }
  }

  // A setup that spans desktops leaves the user wherever the last step ran,
  // which is rarely where they want to be. Land them back where they started
  // unless the setup says otherwise: "stay" to stop wherever it ends up, or an
  // index to finish on a chosen desktop.
  if (startDesktop >= 0 && setup.finishOnDesktop !== 'stay') {
    const target = typeof setup.finishOnDesktop === 'number' ? setup.finishOnDesktop : startDesktop;
    if (virtualDesktops.currentDesktopIndex() !== target) {
      await switchToDesktop(target, (level, message) => onEvent({ phase: 'step', level, message }));
    }
  }

  onEvent({
    phase: 'done',
    level: token.cancelled ? 'warn' : errors.length ? 'warn' : 'ok',
    message: token.cancelled ? 'Cancelled'
      : errors.length ? `Finished with ${errors.length} problem(s)` : 'Finished',
    errors,
    cancelled: token.cancelled,
  });
  return { ok: errors.length === 0 && !token.cancelled, blocked: false, cancelled: token.cancelled, errors };
}

module.exports = { runSetup, findWindows, windowMatches, waitForNewWindow };
