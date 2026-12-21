'use strict';
/**
 * Electron main process.
 *
 * Two modes:
 *   normal            opens the manager window
 *   --run <setupId>   applies one setup with no UI and exits (this is what the
 *                     Startup entry and the desktop shortcuts use)
 */
const { app, BrowserWindow, ipcMain, dialog, shell, Notification, globalShortcut, screen } = require('electron');
const path = require('path');
const fs = require('fs');

const setups = require('./src/setups');
const config = require('./src/config');
const shortcuts = require('./src/shortcuts');
const capture = require('./src/capture');
const win32 = require('./src/win32');
const layout = require('./src/layout');
const displays = require('./src/displays');
const { runSetup } = require('./src/runner');
const { resolveApp, knownAppNames } = require('./src/apps');

const ICON = path.join(__dirname, 'assets', 'icon.png');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------ cli parsing */

function parseArgs(argv) {
  // In development the first arg is the app directory; skip anything that is
  // not a flag we own.
  const out = { run: null, startup: false, delay: 0 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--run') out.run = argv[++i];
    else if (argv[i] === '--startup') out.startup = true;
    else if (argv[i] === '--delay') out.delay = Number(argv[++i]) || 0;
  }
  return out;
}

const cli = parseArgs(process.argv.slice(1));

/* ------------------------------------------------------- progress window */

let progressWindow = null;
let activeToken = null;

/**
 * A small always-on-top panel showing each step as it runs, with a cancel
 * button. It exists mostly for the shortcut and startup paths, which otherwise
 * spend up to fifteen seconds per step with nothing on screen at all.
 *
 * Placed in the top-right corner of the primary display and never focused:
 * stealing focus would be self-defeating, since the setup is busy arranging
 * and activating the very windows the user is waiting for.
 */
function createProgressWindow(setup) {
  const steps = (setup.steps || []);
  const area = screen.getPrimaryDisplay().workArea;
  const width = 380;
  const height = Math.min(460, 150 + steps.length * 34);

  progressWindow = new BrowserWindow({
    width,
    height,
    x: area.x + area.width - width - 16,
    y: area.y + 16,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    show: false,
    backgroundColor: '#14161a',
    webPreferences: {
      preload: path.join(__dirname, 'progress-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  progressWindow.loadFile(path.join(__dirname, 'renderer', 'progress.html'));
  progressWindow.once('ready-to-show', () => {
    if (!progressWindow || progressWindow.isDestroyed()) return;
    progressWindow.showInactive();
    progressWindow.webContents.send('progress:init', {
      name: setup.name || setup.id,
      total: steps.length,
      labels: steps.map((s) =>
        s.label || s.app || s.browser || s.target || s.command || s.type),
    });
  });
  progressWindow.on('closed', () => { progressWindow = null; });
  return progressWindow;
}

function sendProgress(event) {
  if (progressWindow && !progressWindow.isDestroyed()) {
    progressWindow.webContents.send('progress:event', event);
  }
}

function closeProgressWindow() {
  if (progressWindow && !progressWindow.isDestroyed()) progressWindow.close();
  progressWindow = null;
}

/* -------------------------------------------------------------- headless */

async function runHeadless(id, { startup, delay }) {
  const lines = [];
  try {
    if (delay > 0) await sleep(delay * 1000);
    const doc = setups.readSetup(id);
    activeToken = { cancelled: false };
    createProgressWindow(doc);
    const result = await runSetup(doc, (e) => {
      if (e.message) lines.push(`[${e.level || e.phase}] ${e.message}`);
      sendProgress(e);
    }, { token: activeToken });
    // Leave the panel up briefly so a finished run is legible rather than
    // vanishing the instant the last window lands.
    await sleep(result.cancelled ? 600 : 1400);
    closeProgressWindow();
    if (result.cancelled) { app.quit(); return; }
    if (!result.ok && !startup) {
      dialog.showMessageBox({
        type: 'warning',
        title: 'Setup finished with problems',
        message: `"${doc.name}" ran, but ${result.errors.length} step(s) failed.`,
        detail: result.errors.map((e) => `Step ${e.index + 1}: ${e.message}`).join('\n'),
      });
    } else if (!result.ok && startup && Notification.isSupported()) {
      new Notification({
        title: 'Setup Launcher',
        body: `"${doc.name}" ran with ${result.errors.length} problem(s).`,
      }).show();
      await sleep(1500);
    }
  } catch (err) {
    closeProgressWindow();
    if (startup) {
      // A login-time failure must not pop a modal nobody is there to dismiss.
      try {
        fs.appendFileSync(path.join(setups.ROOT, '_startup.log'),
          `${new Date().toISOString()} ${id}: ${err.message}\n${lines.join('\n')}\n`);
      } catch { /* nothing more we can do */ }
    } else {
      dialog.showErrorBox('Could not run setup', `${id}: ${err.message}`);
    }
  }
  app.quit();
}

/* ----------------------------------------------------------- main window */

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 720,
    minHeight: 520,
    title: 'Setup Launcher',
    backgroundColor: '#14161a',
    icon: fs.existsSync(ICON) ? ICON : undefined,
    autoHideMenuBar: true,
    // Stay hidden until the first frame is painted, rather than showing an
    // empty frame while the renderer boots.
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
}

/* -------------------------------------------------------------- hotkeys */

/**
 * Two kinds of shortcut, because they answer two different questions.
 *
 * A per-setup hotkey ("take me to work") is the one that earns its keystroke:
 * it applies that setup wherever you are, without the manager ever appearing.
 * It belongs to the setup, travels with it, and lives in that setup's own
 * settings. The single global hotkey only summons this window, so it belongs
 * to the app and lives in Settings.
 *
 * Registration is all-or-nothing per accelerator: Windows hands a hotkey to one
 * process, so a combination another app already owns simply fails. That is
 * reported back rather than swallowed, because a shortcut that silently does
 * nothing is worse than one you know you have to change.
 */
function registerHotkeys() {
  globalShortcut.unregisterAll();
  const failures = [];
  const cfg = config.read();

  if (cfg.openHotkey) {
    if (!tryRegister(cfg.openHotkey, showMainWindow)) {
      failures.push({ scope: 'app', accelerator: cfg.openHotkey });
    }
  }

  for (const s of setups.listSetups()) {
    if (!s.hotkey || s.broken) continue;
    if (!tryRegister(s.hotkey, () => runFromHotkey(s.id))) {
      failures.push({ scope: 'setup', id: s.id, name: s.name, accelerator: s.hotkey });
    }
  }
  return failures;
}

function tryRegister(accelerator, fn) {
  try {
    return globalShortcut.register(accelerator, fn) && globalShortcut.isRegistered(accelerator);
  } catch {
    return false;   // malformed accelerator
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) { createWindow(); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/**
 * A hotkey run shows the progress panel rather than the manager. The point of
 * the shortcut is to not have to look at the app.
 */
async function runFromHotkey(id) {
  if (activeToken && !activeToken.cancelled && progressWindow) return;  // already running
  let doc;
  try { doc = setups.readSetup(id); } catch { return; }

  const attached = await displays.listDisplaysAsync({ refresh: true });
  const status = displays.checkRequirements(doc.requires, attached);
  if (!status.ok) {
    if (Notification.isSupported()) {
      new Notification({
        title: `Cannot run "${doc.name || id}"`,
        body: status.problems.join('; '),
      }).show();
    }
    return;
  }

  activeToken = { cancelled: false };
  createProgressWindow(doc);
  const result = await runSetup(doc, sendProgress, { token: activeToken });
  await sleep(result.cancelled ? 600 : 1400);
  closeProgressWindow();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('setups:changed');
}

/* ------------------------------------------------------------------- IPC */

function ok(data) { return { ok: true, data }; }
function fail(err) { return { ok: false, error: err && err.message ? err.message : String(err) }; }

function handle(channel, fn) {
  ipcMain.handle(channel, async (_evt, ...args) => {
    try { return ok(await fn(...args)); } catch (err) { return fail(err); }
  });
}

function registerIpc() {
  handle('setups:list', async () => {
    const cfg = config.read();
    const attached = await displays.listDisplaysAsync({ refresh: true, nameOverrides: cfg.displayNames || {} });
    const list = setups.listSetups().map((s) => {
      const status = displays.checkRequirements(s.requires, attached);
      return {
        ...s,
        runnable: status.ok && !s.isDraft && !s.broken,
        requirementOk: status.ok,
        requirementProblems: status.problems,
        missingMonitors: status.missing,
        requirementText: displays.describeRequirements(s.requires),
      };
    });
    return {
      setups: list,
      config: cfg,
      root: setups.ROOT,
      startupActive: shortcuts.startupShortcutExists(),
      displays: attached,
    };
  });

  handle('setups:read', (id) => setups.readSetup(id));
  handle('setups:readRaw', (id) => setups.readRaw(id));
  handle('setups:saveRaw', (id, text) => {
    setups.writeRaw(id, text);
    return setups.validateSetup(JSON.parse(text));
  });
  handle('setups:create', (doc) => setups.createSetup(doc));
  handle('setups:createDraft', (name, prompt) => setups.createDraftFromPrompt(name, prompt));
  // The step format, embedded in the request the user copies to an assistant.
  // Shipped with the app, so the request works on any machine.
  handle('system:schema', () => fs.readFileSync(path.join(__dirname, 'SCHEMA.md'), 'utf8'));
  handle('setups:applyReply', (id, text, dryRun) => setups.applyAssistantReply(id, text, { dryRun: !!dryRun }));
  handle('setups:delete', (id) => {
    const doc = (() => { try { return setups.readSetup(id); } catch { return null; } })();
    if (doc) shortcuts.removeDesktopShortcut(doc.name || id);
    if (config.read().startupSetupId === id) {
      config.write({ startupSetupId: null });
      shortcuts.setStartupSetup(null);
    }
    setups.deleteSetup(id);
    return true;
  });
  handle('setups:rename', (id, name) => setups.renameSetup(id, name));

  handle('setups:setStepEnabled', (id, index, enabled) => {
    const doc = setups.readSetup(id);
    const step = (doc.steps || [])[index];
    if (!step) throw new Error(`step ${index + 1} does not exist`);
    // Enabled is the default, so record only the exception. Keeps hand-written
    // and captured files free of `"enabled": true` on every step.
    if (enabled) delete step.enabled;
    else step.enabled = false;
    setups.writeSetup(id, doc);
    return doc.steps.filter((s) => s.enabled !== false).length;
  });
  handle('setups:validate', (id) => setups.validateSetup(setups.readSetup(id)));

  handle('setups:run', async (id) => {
    const doc = setups.readSetup(id);
    const send = (e) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('run:event', { id, ...e });
      sendProgress(e);
    };
    // Get out of the way: our own window would otherwise sit on top of
    // everything the setup is arranging.
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
    activeToken = { cancelled: false };
    createProgressWindow(doc);
    const result = await runSetup(doc, send, { token: activeToken });
    await sleep(result.cancelled ? 600 : 1400);
    closeProgressWindow();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.restore();
    return result;
  });

  handle('setups:cancel', () => {
    if (activeToken) activeToken.cancelled = true;
    return true;
  });

  handle('setups:revert', (id) => {
    setups.revertSetup(id);
    registerHotkeys();          // the restored version may carry a different hotkey
    return setups.readSetup(id);
  });
  handle('setups:backupInfo', (id) => setups.backupInfo(id));

  handle('setups:setHotkey', (id, accelerator) => {
    const doc = setups.readSetup(id);
    if (accelerator && String(accelerator).trim()) doc.hotkey = String(accelerator).trim();
    else delete doc.hotkey;
    // Not a content change, so it must not consume the undo slot the user is
    // keeping for a re-capture.
    setups.writeSetup(id, doc, { backup: false });
    const failures = registerHotkeys();
    const mine = failures.find((f) => f.id === id);
    return { hotkey: doc.hotkey || null, ok: !mine, conflict: !!mine };
  });

  handle('system:hotkeyStatus', () => {
    const cfg = config.read();
    return {
      openHotkey: cfg.openHotkey || null,
      failures: registerHotkeys(),
    };
  });

  handle('capture:windows', async () => {
    const cfg = config.read();
    return {
      windows: await capture.listCapturable({ nameOverrides: cfg.displayNames || {} }),
      displays: await displays.listDisplaysAsync({ refresh: true, nameOverrides: cfg.displayNames || {} }),
    };
  });
  handle('capture:create', async (opts) => {
    const cfg = config.read();
    const doc = await capture.captureSetup({
      ...opts,
      nameOverrides: cfg.displayNames || {},
      tabs: cfg.captureBrowserTabs !== false,
    });
    const id = setups.createSetup(doc);
    return { id, doc };
  });

  handle('displays:list', async () => {
    const cfg = config.read();
    // Explicit user action, so re-read the hardware names too.
    return displays.listDisplaysAsync({ refreshDetails: true, nameOverrides: cfg.displayNames || {} });
  });
  handle('displays:known', () => {
    const cfg = config.read();
    return displays.listKnownDisplays({ nameOverrides: cfg.displayNames || {} });
  });
  handle('displays:rename', (key, name) => {
    const cfg = config.read();
    const names = { ...(cfg.displayNames || {}) };
    if (name && name.trim()) names[key] = name.trim();
    else delete names[key];
    config.write({ displayNames: names });
    return displays.listDisplaysAsync({ refresh: true, nameOverrides: names });
  });
  handle('setups:setRequires', (id, requires) => {
    const doc = setups.readSetup(id);
    if (requires && (
      (Array.isArray(requires.monitors) && requires.monitors.length) || requires.monitorCount != null)) {
      doc.requires = requires;
    } else {
      delete doc.requires;
    }
    setups.writeSetup(id, doc);
    return doc.requires || null;
  });

  handle('system:monitors', () => win32.listMonitors({ refresh: true }));
  handle('system:presets', () => layout.PRESET_NAMES);
  handle('system:knownApps', () => knownAppNames());
  handle('system:resolveApp', (name) => resolveApp(name));

  handle('config:get', () => config.read());
  handle('config:set', (patch) => {
    const next = config.write(patch);
    if ('openHotkey' in patch) registerHotkeys();
    return next;
  });

  ipcMain.on('progress:cancel', () => { if (activeToken) activeToken.cancelled = true; });
  ipcMain.on('progress:close', () => closeProgressWindow());

  handle('startup:set', (id, delaySeconds) => {
    const res = shortcuts.setStartupSetup(id, delaySeconds);
    config.write({ startupSetupId: id || null, startupDelaySeconds: delaySeconds });
    return res;
  });

  handle('shortcut:createDesktop', (id, name) => shortcuts.createDesktopShortcut(id, name));
  handle('shortcut:removeDesktop', (name) => shortcuts.removeDesktopShortcut(name));
  handle('shortcut:existsDesktop', (name) => shortcuts.desktopShortcutExists(name));

  handle('shell:openFolder', () => shell.openPath(setups.ensureDir()));
  handle('shell:openFile', (id) => shell.openPath(setups.fileFor(id)));
  handle('shell:openExternal', (url) => shell.openExternal(url));
}

/* ------------------------------------------------------------- lifecycle */

if (cli.run) {
  // Short-lived, fire-and-forget: no single-instance lock, no window.
  app.whenReady().then(() => runHeadless(cli.run, cli));
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const other = parseArgs(argv.slice(1));
    if (other.run) {
      setups.readSetup(other.run); // throws early if it is gone
      runSetup(setups.readSetup(other.run), () => {});
      return;
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    setups.ensureDir();
    registerIpc();
    registerHotkeys();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  // Note that hotkeys only work while the app is open, because closing the last
  // window still quits. Making them work from a cold desktop needs the app to
  // stay resident in the tray — which is what the unimplemented `closeToTray`
  // setting is for. Until then the desktop shortcut remains the way to apply a
  // setup without the app running.
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => globalShortcut.unregisterAll());
}
