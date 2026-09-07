'use strict';
/**
 * Electron main process.
 *
 * Two modes:
 *   normal            opens the manager window
 *   --run <setupId>   applies one setup with no UI and exits (this is what the
 *                     Startup entry and the desktop shortcuts use)
 */
const { app, BrowserWindow, ipcMain, dialog, shell, Notification } = require('electron');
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

/* -------------------------------------------------------------- headless */

async function runHeadless(id, { startup, delay }) {
  const lines = [];
  try {
    if (delay > 0) await sleep(delay * 1000);
    const doc = setups.readSetup(id);
    const result = await runSetup(doc, (e) => {
      if (e.message) lines.push(`[${e.level || e.phase}] ${e.message}`);
    });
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
    };
    // Get out of the way: our own window would otherwise sit on top of
    // everything the setup is arranging.
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
    const result = await runSetup(doc, send);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.restore();
    return result;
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
    const doc = await capture.captureSetup({ ...opts, nameOverrides: cfg.displayNames || {} });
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
  handle('config:set', (patch) => config.write(patch));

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
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => app.quit());
}
