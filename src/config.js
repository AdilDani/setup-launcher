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
