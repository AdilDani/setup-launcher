'use strict';
/**
 * Rebuild the app from source and overwrite the installed copy.
 *
 *   npm run rebuild-app                  build, then install over the existing version
 *   npm run rebuild-app -- --no-install  build the installer only
 *
 * Your setups are not touched: they live in %APPDATA%\setup-launcher\setups,
 * outside the install directory, precisely so this is safe to run.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const BUILD_DIR = path.join(ROOT, 'build');
const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const PROGRAMS = path.join(LOCAL, 'Programs');
const APP_EXE_NAME = 'Setup Launcher.exe';

const skipInstall = process.argv.slice(2).includes('--no-install');

const step = (msg) => console.log(`\n> ${msg}`);
const info = (msg) => console.log(`  ${msg}`);
const pause = (s) => {
  try { execFileSync('cmd.exe', ['/c', 'timeout', '/t', String(s), '/nobreak'], { stdio: 'ignore' }); }
  catch { /* best effort */ }
};

function fail(msg) {
  console.error(`\nRebuild failed: ${msg}\n`);
  process.exit(1);
}

/* --------------------------------------------------------------- shutdown */

/**
 * Must happen before the build, not only before the install: electron-builder
 * rewrites build/win-unpacked, and a copy running from there holds a lock on
 * icudtl.dat and the build dies with EBUSY.
 */
function stopRunningApp() {
  step('Closing any running copy');
  try {
    const win32 = require('../src/win32');
    let closed = 0;
    for (const w of win32.listWindows()) {
      if (/^Setup Launcher$/i.test(w.title || '')) { win32.closeWindow(w.handle); closed++; }
    }
    info(closed ? `asked ${closed} window(s) to close` : 'not running');
  } catch (err) {
    info(`could not enumerate windows (${err.message}); continuing`);
  }
  try {
    execFileSync('taskkill.exe', ['/IM', APP_EXE_NAME, '/T', '/F'], { stdio: 'ignore', timeout: 15000 });
    info('stopped leftover processes');
  } catch { /* nothing was running */ }
  pause(2); // let Windows release the file handles
}

/* ------------------------------------------------------------------ build */

async function build() {
  step('Building');
  require('./make-icon');   // regenerates assets/icon.png as a side effect

  // The programmatic API rather than `npm run build`: spawning npm.cmd needs
  // shell:true on Windows, which Node warns about for argument escaping.
  const builder = require('electron-builder');
  await builder.build({
    targets: builder.Platform.WINDOWS.createTarget('nsis', builder.Arch.x64),
    projectDir: ROOT,
  });
}

function newestInstaller() {
  const hit = fs.readdirSync(BUILD_DIR)
    .filter((f) => /^Setup-Launcher-Setup-.*\.exe$/i.test(f))
    .map((f) => ({ f, m: fs.statSync(path.join(BUILD_DIR, f)).mtimeMs }))
    .sort((a, b) => b.m - a.m)[0];
  return hit ? path.join(BUILD_DIR, hit.f) : null;
}

/* ---------------------------------------------------------------- install */

function findInstalledExe() {
  const direct = [
    path.join(PROGRAMS, 'setup-launcher', APP_EXE_NAME),
    path.join(PROGRAMS, 'Setup Launcher', APP_EXE_NAME),
  ];
  for (const c of direct) if (fs.existsSync(c)) return c;

  let dirs = [];
  try { dirs = fs.readdirSync(PROGRAMS); } catch { return null; }
  for (const d of dirs) {
    const p = path.join(PROGRAMS, d, APP_EXE_NAME);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function install(installerPath) {
  step('Installing over the existing version');
  const res = spawnSync(installerPath, ['/S'], { stdio: 'inherit', timeout: 300000 });
  if (res.error) fail(`could not run the installer: ${res.error.message}`);
  if (res.status != null && res.status !== 0) fail(`installer exited with code ${res.status}`);

  step('Verifying');
  // The silent installer returns before it has finished writing.
  let exe = null;
  const deadline = Date.now() + 20000;
  while (!exe && Date.now() < deadline) {
    exe = findInstalledExe();
    if (!exe) pause(1);
  }
  if (!exe) fail(`installed, but no executable was found under ${PROGRAMS}`);

  info(`installed: ${exe}`);
  info(`updated:   ${fs.statSync(exe).mtime.toLocaleString()}`);
  return exe;
}

/**
 * Shortcuts created before the app was ever packaged point into node_modules
 * and would break. Re-create the startup entry against the installed exe.
 */
function refreshStartupShortcut() {
  try {
    const config = require('../src/config');
    const shortcuts = require('../src/shortcuts');
    const cfg = config.read();
    if (!cfg.startupSetupId) return;
    shortcuts.setStartupSetup(cfg.startupSetupId, cfg.startupDelaySeconds || 0);
    info(`refreshed startup entry for "${cfg.startupSetupId}"`);
  } catch (err) {
    info(`could not refresh the startup shortcut: ${err.message}`);
  }
}

/* ------------------------------------------------------------------- main */

(async function main() {
  stopRunningApp();

  try {
    await build();
  } catch (err) {
    fail(err && err.message ? err.message : String(err));
  }

  const installerPath = newestInstaller();
  if (!installerPath) fail(`no installer produced in ${BUILD_DIR}`);
  info(`installer: ${installerPath}`);

  if (skipInstall) {
    console.log('\nBuilt. Run the installer yourself when you are ready.\n');
    return;
  }

  install(installerPath);
  refreshStartupShortcut();

  console.log(`
Done. "Setup Launcher" on your desktop now runs the new build.
Your setups were untouched.
`);
})();
