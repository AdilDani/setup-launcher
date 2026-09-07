'use strict';
/**
 * Windows shortcut plumbing: the Startup-folder entry that applies a setup at
 * login, and the desktop shortcuts that let a setup be double-clicked without
 * opening the app at all.
 *
 * The Startup folder is used rather than Task Scheduler because it needs no
 * elevation and is somewhere you can actually see and remove by hand.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ENV = process.env;
const STARTUP_DIR = path.join(
  ENV['APPDATA'] || path.join(os.homedir(), 'AppData\\Roaming'),
  'Microsoft\\Windows\\Start Menu\\Programs\\Startup');
const DESKTOP_DIR = path.join(os.homedir(), 'Desktop');
const STARTUP_LNK = path.join(STARTUP_DIR, 'Setup Launcher.lnk');

const APP_EXE_NAME = 'Setup Launcher.exe';

/**
 * The installed build, if there is one. Shortcuts should prefer it even when
 * created from a development run: it keeps working when the project folder is
 * moved, cleaned or rebuilt, which a path into node_modules does not.
 */
function installedExePath() {
  const local = ENV['LOCALAPPDATA'] || path.join(os.homedir(), 'AppData\\Local');
  const programs = path.join(local, 'Programs');
  const direct = [
    path.join(programs, 'setup-launcher', APP_EXE_NAME),
    path.join(programs, 'Setup Launcher', APP_EXE_NAME),
  ];
  for (const p of direct) if (fs.existsSync(p)) return p;

  let dirs = [];
  try { dirs = fs.readdirSync(programs); } catch { return null; }
  for (const d of dirs) {
    const p = path.join(programs, d, APP_EXE_NAME);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * How to invoke this app from outside it: the packaged exe when there is one,
 * otherwise Electron run against the project folder.
 */
function launchCommand(extraArgs = []) {
  const electronApp = tryRequireElectronApp();
  const packaged = !!(electronApp && electronApp.isPackaged);
  const appDir = path.join(__dirname, '..');

  if (packaged) {
    return { target: process.execPath, args: extraArgs, cwd: path.dirname(process.execPath) };
  }

  const installed = installedExePath();
  if (installed) {
    return { target: installed, args: extraArgs, cwd: path.dirname(installed) };
  }

  const electronExe = path.join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe');
  return { target: electronExe, args: [appDir, ...extraArgs], cwd: appDir };
}

function tryRequireElectronApp() {
  try {
    // Only resolvable inside the Electron main process.
    return require('electron').app || null;
  } catch { return null; }
}

function quoteArg(a) {
  return /[\s"]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : a;
}

function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

function createShortcut({ lnkPath, target, args = [], cwd, icon, description }) {
  fs.mkdirSync(path.dirname(lnkPath), { recursive: true });
  const lines = [
    '$s = (New-Object -ComObject WScript.Shell).CreateShortcut(' + psQuote(lnkPath) + ')',
    '$s.TargetPath = ' + psQuote(target),
    '$s.Arguments = ' + psQuote(args.map(quoteArg).join(' ')),
    '$s.WorkingDirectory = ' + psQuote(cwd || path.dirname(target)),
    '$s.WindowStyle = 7',
  ];
  if (icon) lines.push('$s.IconLocation = ' + psQuote(icon));
  if (description) lines.push('$s.Description = ' + psQuote(description));
  lines.push('$s.Save()');

  execFileSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', lines.join('; ')],
    { stdio: ['ignore', 'ignore', 'pipe'], timeout: 20000 });
  return lnkPath;
}

/* --------------------------------------------------------------- startup */

function startupShortcutExists() {
  return fs.existsSync(STARTUP_LNK);
}

/**
 * @param {string|null} setupId  setup to apply at login, or null to disable
 * @param {number} delaySeconds  pause before running, letting the shell settle
 */
function setStartupSetup(setupId, delaySeconds = 5) {
  if (!setupId) {
    if (fs.existsSync(STARTUP_LNK)) fs.unlinkSync(STARTUP_LNK);
    return { enabled: false, path: null };
  }
  const args = ['--run', setupId, '--startup'];
  if (delaySeconds > 0) args.push('--delay', String(delaySeconds));
  const { target, args: baseArgs, cwd } = launchCommand(args);
  createShortcut({
    lnkPath: STARTUP_LNK,
    target,
    args: baseArgs,
    cwd,
    description: `Apply the "${setupId}" desktop setup at login`,
  });
  return { enabled: true, path: STARTUP_LNK };
}

/* --------------------------------------------------------------- desktop */

function desktopShortcutPath(name) {
  const safe = String(name).replace(/[\\/:*?"<>|]/g, '-').trim() || 'Setup';
  return path.join(DESKTOP_DIR, `${safe}.lnk`);
}

/** A double-clickable shortcut that applies one setup and exits. */
function createDesktopShortcut(setupId, displayName) {
  const lnkPath = desktopShortcutPath(displayName || setupId);
  const { target, args: baseArgs, cwd } = launchCommand(['--run', setupId]);
  createShortcut({
    lnkPath,
    target,
    args: baseArgs,
    cwd,
    description: `Apply the "${displayName || setupId}" desktop setup`,
  });
  return lnkPath;
}

function removeDesktopShortcut(displayName) {
  const p = desktopShortcutPath(displayName);
  if (fs.existsSync(p)) { fs.unlinkSync(p); return true; }
  return false;
}

function desktopShortcutExists(displayName) {
  return fs.existsSync(desktopShortcutPath(displayName));
}

module.exports = {
  STARTUP_DIR, STARTUP_LNK, DESKTOP_DIR, installedExePath,
  setStartupSetup, startupShortcutExists,
  createDesktopShortcut, removeDesktopShortcut, desktopShortcutExists, desktopShortcutPath,
  launchCommand,
};
