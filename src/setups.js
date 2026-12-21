'use strict';
/**
 * Setup storage: one JSON file per setup.
 *
 * The folder lives beside the app's other user data rather than inside the
 * install, for one blunt reason: rebuilding overwrites the install, and your
 * setups must survive that. The same path is used in development and when
 * packaged, so there is exactly one place to look. Override with
 * SETUP_LAUNCHER_DIR.
 *
 * The app shows this path in its footer, so it stays discoverable without being
 * hard-coded anywhere.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const layout = require('./layout');

function defaultRoot() {
  // Resolvable only inside Electron; tools/ and the tests run under plain node.
  try {
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') {
      return path.join(app.getPath('userData'), 'setups');
    }
  } catch { /* not running under Electron */ }

  // Must match Electron's userData folder exactly, or the CLI tools would look
  // somewhere the app never writes. Electron names it after package.json
  // "name" ("setup-launcher"), not productName ("Setup Launcher").
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'setup-launcher', 'setups');
}

const ROOT = process.env.SETUP_LAUNCHER_DIR || defaultRoot();

/** Examples shipped with the app, copied in once so a fresh install is not empty. */
const SEED_DIR = path.join(__dirname, '..', 'setups');

const KNOWN_TYPES = new Set([
  'launch', 'browser', 'app', 'open', 'run', 'command',
  'close', 'move', 'position', 'focus', 'delay', 'wait', 'desktop',
]);

/** One previous version of each setup, so a re-capture can be undone. */
const BACKUP_DIR = path.join(ROOT, '_backups');

function ensureDir() {
  const existed = fs.existsSync(ROOT);
  fs.mkdirSync(ROOT, { recursive: true });
  if (!existed) seedExamples();
  return ROOT;
}

/**
 * Copy the bundled examples in on first run only. Never overwrites: a rebuild
 * must not resurrect an example the user deliberately deleted.
 */
function seedExamples() {
  if (path.resolve(SEED_DIR) === path.resolve(ROOT)) return;
  let entries = [];
  try { entries = fs.readdirSync(SEED_DIR); } catch { return; }
  for (const f of entries) {
    if (!f.toLowerCase().endsWith('.json') || f.startsWith('_')) continue;
    const dest = path.join(ROOT, f);
    if (fs.existsSync(dest)) continue;
    try { fs.copyFileSync(path.join(SEED_DIR, f), dest); } catch { /* seed is optional */ }
  }
}

function slugify(name) {
  return String(name).toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'setup';
}

function fileFor(id) {
  return path.join(ROOT, `${id}.json`);
}

function uniqueId(name, { ignore } = {}) {
  const base = slugify(name);
  let id = base;
  let n = 2;
  while (fs.existsSync(fileFor(id)) && id !== ignore) id = `${base}-${n++}`;
  return id;
}

function listSetups() {
  ensureDir();
  const out = [];
  for (const f of fs.readdirSync(ROOT)) {
    if (!f.toLowerCase().endsWith('.json')) continue;
    if (f.startsWith('_')) continue;   // _config.json and friends are ours, not setups
    const id = f.slice(0, -5);
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
      out.push({
        id,
        name: doc.name || id,
        description: doc.description || '',
        createdFrom: doc.createdFrom || 'manual',
        prompt: doc.prompt || '',
        requires: doc.requires || null,
        displays: doc.displays || null,
        hotkey: doc.hotkey || null,
        hasBackup: hasBackup(id),
        stepCount: Array.isArray(doc.steps) ? doc.steps.length : 0,
        activeStepCount: Array.isArray(doc.steps)
          ? doc.steps.filter((s) => s && s.enabled !== false).length : 0,
        isDraft: !Array.isArray(doc.steps) || doc.steps.length === 0,
        problems: validateSetup(doc).problems,
        file: path.join(ROOT, f),
        mtime: fs.statSync(path.join(ROOT, f)).mtimeMs,
      });
    } catch (err) {
      out.push({
        id, name: id, description: '', stepCount: 0, isDraft: true,
        problems: [`File is not valid JSON: ${err.message}`],
        file: path.join(ROOT, f), mtime: 0, broken: true,
      });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function readSetup(id) {
  const doc = JSON.parse(fs.readFileSync(fileFor(id), 'utf8'));
  doc.id = id;
  return doc;
}

function readRaw(id) {
  return fs.readFileSync(fileFor(id), 'utf8');
}

function backupFileFor(id) {
  return path.join(BACKUP_DIR, `${id}.json`);
}

/**
 * Keep the version about to be overwritten.
 *
 * Exactly one generation is kept, deliberately: this exists so a re-capture
 * that turns out worse than what it replaced can be undone, not to be a
 * history. A deeper stack would raise the question of which version to restore,
 * which is a question the user should never have to answer.
 */
function snapshot(id) {
  const current = fileFor(id);
  if (!fs.existsSync(current)) return false;
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.copyFileSync(current, backupFileFor(id));
    return true;
  } catch {
    return false;   // a failed backup must never block the save itself
  }
}

function writeSetup(id, doc, { backup = true } = {}) {
  ensureDir();
  if (backup) snapshot(id);
  const { id: _drop, ...body } = doc;
  fs.writeFileSync(fileFor(id), `${JSON.stringify(body, null, 2)}\n`, 'utf8');
  return id;
}

function writeRaw(id, text, { backup = true } = {}) {
  JSON.parse(text); // refuse to save something that will not load
  ensureDir();
  if (backup) snapshot(id);
  fs.writeFileSync(fileFor(id), text.endsWith('\n') ? text : `${text}\n`, 'utf8');
  return id;
}

function hasBackup(id) {
  try {
    return fs.existsSync(backupFileFor(id));
  } catch { return false; }
}

/** @returns {{restored:boolean, at:number|null}} */
function backupInfo(id) {
  try {
    const st = fs.statSync(backupFileFor(id));
    return { exists: true, at: st.mtimeMs };
  } catch { return { exists: false, at: null }; }
}

/**
 * Swap the setup with its backup. The swap is two-way on purpose — reverting
 * stores what you had, so pressing it twice puts you back, and an accidental
 * revert is as recoverable as the re-capture that prompted it.
 */
function revertSetup(id) {
  const backup = backupFileFor(id);
  if (!fs.existsSync(backup)) throw new Error('There is no previous version of this setup to restore.');
  const current = fileFor(id);
  const backupText = fs.readFileSync(backup, 'utf8');
  const currentText = fs.existsSync(current) ? fs.readFileSync(current, 'utf8') : null;
  fs.writeFileSync(current, backupText, 'utf8');
  if (currentText != null) fs.writeFileSync(backup, currentText, 'utf8');
  else fs.unlinkSync(backup);
  return id;
}

function deleteBackup(id) {
  try { fs.unlinkSync(backupFileFor(id)); return true; } catch { return false; }
}

function createSetup(doc) {
  const id = uniqueId(doc.name || 'setup');
  writeSetup(id, doc);
  return id;
}

function deleteSetup(id) {
  fs.unlinkSync(fileFor(id));
  deleteBackup(id);
}

function renameSetup(id, newName) {
  const doc = readSetup(id);
  doc.name = newName;
  const newId = uniqueId(newName, { ignore: id });
  writeSetup(newId, doc);
  if (newId !== id) fs.unlinkSync(fileFor(id));
  return newId;
}

/**
 * A draft holds the prompt until a plan is written for it. Kept as a normal
 * setup file so it shows up in the list with its steps still empty.
 */
function createDraftFromPrompt(name, prompt) {
  return createSetup({
    name: name || 'New setup',
    description: 'Draft — no steps yet.',
    createdFrom: 'prompt',
    prompt,
    steps: [],
  });
}

/**
 * Pulls the setup JSON out of an assistant's reply. Replies usually wrap it in
 * a ```json fence and some prose, so take the fenced block if there is one,
 * else everything from the first "{" to the last "}".
 */
function extractJson(text) {
  const src = String(text || '');
  const fence = /```(?:json)?\s*\n([\s\S]*?)```/i.exec(src);
  let body = fence ? fence[1] : '';
  if (!fence) {
    const starts = [src.indexOf('{'), src.indexOf('[')].filter((i) => i >= 0);
    const start = starts.length ? Math.min(...starts) : -1;
    const end = Math.max(src.lastIndexOf('}'), src.lastIndexOf(']'));
    if (start >= 0 && end > start) body = src.slice(start, end + 1);
  }
  if (!body.trim()) throw new Error('No JSON found. Copy the assistant\'s whole reply, then try again.');
  try {
    return JSON.parse(body);
  } catch (err) {
    throw new Error(`The reply's JSON does not parse: ${err.message}`);
  }
}

/** Every shell command a setup would execute, for showing before it is saved. */
function commandsIn(doc) {
  return (Array.isArray(doc && doc.steps) ? doc.steps : [])
    .filter((s) => s && s.type === 'run' && s.command)
    .map((s) => String(s.command));
}

/**
 * Writes the steps from an assistant's reply into a draft. The draft keeps
 * its own name and prompt; only the plan comes from the reply. A bare steps
 * array is accepted too.
 */
function applyAssistantReply(id, text, { dryRun = false } = {}) {
  const parsed = extractJson(text);
  const reply = Array.isArray(parsed) ? { steps: parsed } : parsed;
  if (!reply || !Array.isArray(reply.steps) || reply.steps.length === 0) {
    throw new Error('The reply has no "steps". Ask the assistant for the complete setup JSON.');
  }
  const current = readSetup(id);
  const next = { ...reply, name: current.name, prompt: current.prompt, createdFrom: current.createdFrom || 'prompt' };
  if (!reply.description || /^Draft/.test(reply.description)) next.description = current.description && !/^Draft/.test(current.description) ? current.description : '';
  const validation = validateSetup(next);
  if (!dryRun) writeSetup(id, next);
  return { validation, commands: commandsIn(next), stepCount: next.steps.length };
}

/** @returns {{ok:boolean, problems:string[]}} */
function validateSetup(doc) {
  const problems = [];
  if (!doc || typeof doc !== 'object') return { ok: false, problems: ['Not an object'] };
  if (!doc.name) problems.push('Missing "name"');

  if (doc.hotkey != null && (typeof doc.hotkey !== 'string' || !doc.hotkey.trim())) {
    problems.push('"hotkey" must be a shortcut string like "Ctrl+Alt+1"');
  }
  if (doc.finishOnDesktop != null
      && doc.finishOnDesktop !== 'stay'
      && !(Number.isInteger(doc.finishOnDesktop) && doc.finishOnDesktop >= 0)) {
    problems.push('"finishOnDesktop" must be "stay" or a desktop number from 0');
  }

  if (doc.requires != null) {
    const r = doc.requires;
    if (typeof r !== 'object' || Array.isArray(r)) {
      problems.push('"requires" must be an object');
    } else {
      if (r.monitors != null && !Array.isArray(r.monitors)) {
        problems.push('"requires.monitors" must be an array of monitor keys');
      } else if (Array.isArray(r.monitors) && r.monitors.some((m) => typeof m !== 'string' || !m.trim())) {
        problems.push('"requires.monitors" entries must be non-empty monitor keys');
      }
      if (r.monitorCount != null && (!Number.isInteger(r.monitorCount) || r.monitorCount < 1)) {
        problems.push('"requires.monitorCount" must be a whole number of 1 or more');
      }
      if (r.monitorCountMode != null && !['exact', 'atLeast'].includes(r.monitorCountMode)) {
        problems.push('"requires.monitorCountMode" must be "exact" or "atLeast"');
      }
      if (r.monitorNames != null && (typeof r.monitorNames !== 'object' || Array.isArray(r.monitorNames))) {
        problems.push('"requires.monitorNames" must map monitor keys to labels');
      }
    }
  }

  if (!Array.isArray(doc.steps)) {
    problems.push('Missing "steps" array');
    return { ok: false, problems };
  }

  doc.steps.forEach((step, i) => {
    const at = `Step ${i + 1}`;
    if (!step || typeof step !== 'object') { problems.push(`${at}: not an object`); return; }
    if (!step.type) { problems.push(`${at}: missing "type"`); return; }
    if (!KNOWN_TYPES.has(step.type)) {
      problems.push(`${at}: unknown type "${step.type}" (expected one of ${[...KNOWN_TYPES].join(', ')})`);
      return;
    }
    if ((step.type === 'launch' || step.type === 'app') && !step.app) problems.push(`${at}: needs "app"`);
    if (step.type === 'open' && !step.target && !step.path) problems.push(`${at}: needs "target"`);
    if ((step.type === 'run' || step.type === 'command') && !step.command) problems.push(`${at}: needs "command"`);
    if (step.type === 'browser' && !step.browser && !step.app) problems.push(`${at}: needs "browser"`);
    if (step.enabled != null && typeof step.enabled !== 'boolean') {
      problems.push(`${at}: "enabled" must be true or false`);
    }
    if (step.desktop != null && !(Number.isInteger(step.desktop) && step.desktop >= 0)) {
      problems.push(`${at}: "desktop" must be a whole number from 0`);
    }
    if (step.type === 'desktop' && step.desktop == null && step.index == null) {
      problems.push(`${at}: needs "desktop"`);
    }
    if (step.tabs && !Array.isArray(step.tabs)) problems.push(`${at}: "tabs" must be an array`);
    if (step.args && !Array.isArray(step.args)) problems.push(`${at}: "args" must be an array`);
    if (step.place) {
      try {
        // Validation checks file shape, not what is plugged in right now, so
        // an unattached monitor must not fail here: `lenient` allows it, and
        // the runner's pre-flight check is what actually blocks a run.
        layout.resolvePlace(step.place, {
          lenient: true,
          monitors: [{
            index: 0, key: '__any__', name: 'validation', primary: true,
            bounds: { x: 0, y: 0, w: 1920, h: 1080 },
            workArea: { x: 0, y: 0, w: 1920, h: 1040 },
          }],
        });
      } catch (err) {
        problems.push(`${at}: ${err.message}`);
      }

      // A step placed on a monitor the setup never requires will silently land
      // on the primary the day that screen is missing.
      const ref = step.place && typeof step.place === 'object' ? step.place.monitor : null;
      if (typeof ref === 'string' && ref.trim()) {
        const required = (doc.requires && doc.requires.monitors) || [];
        if (!required.some((m) => String(m).toLowerCase() === ref.toLowerCase())) {
          problems.push(`${at}: places on monitor "${ref}", which is not listed in "requires.monitors"`);
        }
      }
    }
  });

  return { ok: problems.length === 0, problems };
}

module.exports = {
  ROOT, BACKUP_DIR, ensureDir, listSetups, readSetup, readRaw, writeSetup, writeRaw,
  createSetup, createDraftFromPrompt, deleteSetup, renameSetup,
  applyAssistantReply, extractJson, commandsIn,
  validateSetup, slugify, fileFor, uniqueId, KNOWN_TYPES,
  snapshot, revertSetup, hasBackup, backupInfo, deleteBackup, backupFileFor,
};
