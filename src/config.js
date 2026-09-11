'use strict';
/** Small JSON settings store, kept beside the setups so everything lives together. */
const fs = require('fs');
const path = require('path');
const { ROOT, ensureDir } = require('./setups');

const FILE = path.join(ROOT, '_config.json');

const DEFAULTS = {
  startupSetupId: null,
  startupDelaySeconds: 5,
  closeToTray: true,
  runOnDoubleClick: true,
  // Summons the manager window. Off by default: claiming a global chord on
  // first launch, before the user has asked for one, is the kind of thing that
  // quietly breaks a shortcut they already rely on somewhere else.
  openHotkey: null,
  // Read the browser's own crash-recovery file during a capture, to fill in the
  // tabs a window was showing. On by default: it only runs during a capture the
  // user started, reads only their own browser's data, and nothing leaves the
  // machine — but it is someone else's application's data, so it stays visible
  // and switchable rather than silent.
  captureBrowserTabs: true,
};

function read() {
  try {
    return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
  } catch {
    return { ...DEFAULTS };
  }
}

function write(patch) {
  ensureDir();
  const next = { ...read(), ...patch };
  fs.writeFileSync(FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

module.exports = { read, write, FILE, DEFAULTS };
