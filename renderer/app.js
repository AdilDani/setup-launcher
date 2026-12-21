'use strict';
/* Renderer: setup list, detail view, JSON editor, capture and run log. */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const state = {
  setups: [],
  config: {},
  root: '',
  selectedId: null,
  current: null,      // full document of the selected setup
  rawOnDisk: '',
  monitors: [],       // attached displays, with stable keys
  running: false,
};

/** The list-row metadata for the selected setup (requirement status lives here). */
function currentMeta() {
  return state.setups.find((s) => s.id === state.selectedId) || {};
}

/* ---------------------------------------------------------------- utils */

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

let toastTimer;
function toast(message, bad = false) {
  const t = $('#toast');
  t.textContent = message;
  t.classList.toggle('bad', !!bad);
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
}

async function guard(fn, okMessage) {
  try {
    const r = await fn();
    if (okMessage) toast(okMessage);
    return r;
  } catch (err) {
    toast(err.message, true);
    throw err;
  }
}

/* ---------------------------------------------------------------- busy UI */

// Anything that reaches for PowerShell (capture, display details) takes
// seconds. Disable the actions that would queue more of that work, and say
// what is happening instead of looking hung.
const BUSY_DISABLES = ['#btn-capture', '#btn-new-prompt', '#btn-refresh', '#btn-run'];

function setBusy(message) {
  $('#busy-text').textContent = message;
  $('#busy').classList.remove('hidden');
  BUSY_DISABLES.forEach((sel) => { const el = $(sel); if (el) el.disabled = true; });
}

function clearBusy() {
  $('#busy').classList.add('hidden');
  BUSY_DISABLES.forEach((sel) => { const el = $(sel); if (el) el.disabled = false; });
  // The run button has its own rules: no steps, or unmet monitor requirements.
  const meta = currentMeta();
  const steps = (state.current && state.current.steps) || [];
  const active = steps.filter((s) => s.enabled !== false).length;
  const run = $('#btn-run');
  if (run) run.disabled = active === 0 || meta.requirementOk === false;
}

/** Run an async task with the busy indicator up, releasing it either way. */
async function withBusy(message, fn) {
  setBusy(message);
  try {
    return await fn();
  } finally {
    clearBusy();
  }
}

/** Human-readable summary of a `place` value. */
function describePlace(place) {
  if (!place) return '';
  if (typeof place === 'string') return place;
  if (place.preset) return place.monitor ? `${place.preset} · mon ${place.monitor}` : place.preset;
  if (place.grid) return `grid ${place.grid} · cell ${JSON.stringify(place.cell)}`;
  if (place.state) return place.state;
  if (place.units === 'fraction' || (place.w != null && place.w <= 1)) {
    const pct = (v) => `${Math.round((v || 0) * 100)}%`;
    return `${pct(place.x)},${pct(place.y)} · ${pct(place.w)}×${pct(place.h)}`;
  }
  return `${place.x},${place.y} · ${place.w}×${place.h}`;
}

function stepSummary(step) {
  switch (step.type) {
    case 'browser': {
      const tabs = step.tabs || [];
      if (!tabs.length) return '(no tabs set yet)';
      return tabs.join('  ');
    }
    case 'launch':
    case 'app':
      return [step.app, ...(step.args || [])].join(' ');
    case 'open':
      return step.target || step.path || '';
    case 'run':
    case 'command':
      return step.command || '';
    case 'close':
    case 'focus':
    case 'move':
    case 'position':
      return JSON.stringify(step.match || {});
    case 'delay':
    case 'wait':
      return `${step.ms || 500} ms`;
    default:
      return '';
  }
}

/* ------------------------------------------------------------- sidebar */

function renderList() {
  const list = $('#setup-list');
  list.textContent = '';

  if (!state.setups.length) {
    const li = el('li', 'muted tiny');
    li.style.padding = '12px';
    li.textContent = 'No setups yet. Capture your current layout to make the first one.';
    list.appendChild(li);
    return;
  }

  for (const s of state.setups) {
    const li = el('li', 'setup-item');
    li.dataset.id = s.id;
    if (s.id === state.selectedId) li.classList.add('is-active');

    const row = el('div', 'row');
    row.appendChild(el('span', 'name', s.name));
    if (state.config.startupSetupId === s.id) row.appendChild(el('span', 'pill startup', 'startup'));
    if (s.isDraft) row.appendChild(el('span', 'pill draft', 'draft'));
    else if (!s.requirementOk) row.appendChild(el('span', 'pill bad', 'no monitor'));
    else if (s.problems && s.problems.length) row.appendChild(el('span', 'pill bad', 'check'));
    li.appendChild(row);

    const n = s.activeStepCount != null ? s.activeStepCount : s.stepCount;
    const muted = s.stepCount - n;
    const bits = [s.isDraft
      ? 'no steps yet'
      : `${n} step${n === 1 ? '' : 's'}${muted ? ` (${muted} off)` : ''}`];
    if (s.requirementText) bits.push(s.requirementText);
    li.appendChild(el('div', 'meta', bits.join(' · ')));

    if (!s.runnable && !s.isDraft) li.classList.add('is-blocked');

    li.addEventListener('click', () => select(s.id));
    li.addEventListener('dblclick', () => {
      if (s.isDraft) return;
      if (!s.requirementOk) { toast(s.requirementProblems.join('; '), true); return; }
      selectAndRun(s.id);
    });
    list.appendChild(li);
  }
}

/** Double-clicking a row selects it first, so the log lands on the right setup. */
function selectAndRun(id) {
  select(id).then(runCurrent);
}

/* -------------------------------------------------------------- detail */

async function select(id) {
  state.selectedId = id;
  renderList();
  try {
    state.current = await window.api.read(id);
    state.rawOnDisk = await window.api.readRaw(id);
  } catch (err) {
    state.current = null;
    toast(`Could not read setup: ${err.message}`, true);
    return;
  }
  renderDetail();
}

function renderDetail() {
  const doc = state.current;
  $('#empty-state').classList.toggle('hidden', !!doc);
  $('#detail-body').classList.toggle('hidden', !doc);
  if (!doc) return;

  const meta = currentMeta();

  $('#d-name').textContent = doc.name || state.selectedId;
  $('#d-desc').textContent = doc.description || '';

  // Blocked by a monitor requirement: say which one, and disable running.
  const blocked = meta.requirementOk === false;
  const blockBox = $('#d-blocked');
  blockBox.classList.toggle('hidden', !blocked);
  if (blocked) {
    blockBox.textContent = '';
    blockBox.appendChild(el('strong', null, 'This setup cannot run right now'));
    blockBox.appendChild(document.createTextNode((meta.requirementProblems || []).join(' · ')));
  }

  // problems
  const problems = meta.problems || [];
  const box = $('#d-problems');
  box.classList.toggle('hidden', problems.length === 0);
  if (problems.length) {
    box.textContent = '';
    box.appendChild(el('strong', null, 'This setup has problems:'));
    const ul = el('ul');
    problems.forEach((p) => ul.appendChild(el('li', null, p)));
    box.appendChild(ul);
  }

  // prompt
  const hasPrompt = !!doc.prompt;
  $('#d-prompt-box').classList.toggle('hidden', !hasPrompt);
  if (hasPrompt) $('#d-prompt').textContent = doc.prompt;

  // steps
  const steps = Array.isArray(doc.steps) ? doc.steps : [];
  const ol = $('#d-steps');
  ol.textContent = '';
  $('#d-no-steps').classList.toggle('hidden', steps.length > 0);
  const activeSteps = steps.filter((s) => s.enabled !== false).length;
  $('#btn-run').disabled = activeSteps === 0 || blocked;
  $('#btn-run').title = blocked
    ? (meta.requirementProblems || []).join(' · ')
    : (activeSteps === 0 && steps.length ? 'Every step is disabled' : '');

  steps.forEach((step, i) => {
    const off = step.enabled === false;
    const li = el('li', `step${off ? ' is-off' : ''}`);

    li.appendChild(el('div', 'step-num', String(i + 1)));

    const main = el('div', 'step-main');
    const title = el('div', 'step-title');
    title.appendChild(el('span', 'type', step.type));
    title.appendChild(document.createTextNode(step.label || step.app || step.browser || step.target || step.type));
    main.appendChild(title);

    const summary = stepSummary(step);
    if (summary) main.appendChild(el('div', 'step-detail', summary));
    if (step._note) main.appendChild(el('div', 'step-note', step._note));
    li.appendChild(main);

    const place = describePlace(step.place || (step.state ? { state: step.state } : null));
    if (place) li.appendChild(el('div', 'step-place', place));

    // Muting a step keeps it in the file; it is skipped, not deleted. Sits last
    // so it reads as the row's control, the way toggles usually do.
    const sw = el('label', 'switch switch-sm');
    sw.title = off ? 'Disabled — click to include in runs' : 'Enabled — click to skip';
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = !off;
    cb.addEventListener('change', () => toggleStep(i, cb.checked));
    sw.appendChild(cb);
    sw.appendChild(el('span', 'slider'));
    li.appendChild(sw);

    ol.appendChild(li);
  });

  // json
  $('#json-editor').value = state.rawOnDisk;
  setJsonStatus('', '');

  renderDisplaysPanel(doc, meta);

  // options
  const isStartup = state.config.startupSetupId === state.selectedId;
  $('#opt-startup').checked = isStartup;
  $('#opt-delay').value = state.config.startupDelaySeconds ?? 5;
  $('#opt-delay-row').classList.toggle('hidden', !isStartup);
  $('#opt-name').value = doc.name || '';
  window.api.hasDesktopShortcut(doc.name || state.selectedId)
    .then((has) => { $('#opt-desktop').checked = !!has; })
    .catch(() => {});
}

/**
 * Persist a step's on/off state. The file is the source of truth, so re-read
 * rather than patching the in-memory copy and hoping they agree.
 */
async function toggleStep(index, enabled) {
  await guard(() => window.api.setStepEnabled(state.selectedId, index, enabled));
  await refresh({ keepSelection: true });
  await select(state.selectedId);
}

/* ------------------------------------------------------------- displays */

/**
 * The Displays tab: which monitors this setup requires (ticked, with missing
 * ones flagged) and which are attached right now.
 */
function renderDisplaysPanel(doc, meta) {
  const requires = doc.requires || {};
  const required = Array.isArray(requires.monitors) ? requires.monitors : [];
  const names = requires.monitorNames || {};
  const attachedKeys = new Set(state.monitors.map((m) => m.key));

  // Every monitor worth offering: attached ones, plus any this setup requires
  // that is currently unplugged, plus any Windows remembers.
  const rows = new Map();
  for (const m of state.monitors) {
    rows.set(m.key, { key: m.key, name: m.name, attached: true, primary: m.primary, display: m });
  }
  for (const k of required) {
    if (!rows.has(k)) rows.set(k, { key: k, name: names[k] || k, attached: false, primary: false });
  }
  for (const k of state.knownDisplayKeys || []) {
    if (!rows.has(k)) {
      rows.set(k, { key: k, name: (state.knownDisplayNames || {})[k] || k, attached: false, primary: false });
    }
  }

  const list = $('#req-list');
  list.textContent = '';

  if (rows.size <= 1 && required.length === 0) {
    const note = el('p', 'muted tiny',
      'Only one monitor has ever been connected, so there is nothing to require yet. '
      + 'Connect another screen and it will appear here.');
    list.appendChild(note);
  }

  for (const r of rows.values()) {
    const isRequired = required.some((k) => String(k).toLowerCase() === String(r.key).toLowerCase());
    const missing = isRequired && !attachedKeys.has(r.key);

    const stateClass = missing ? ' is-missing' : (r.attached ? '' : ' is-detached');
    const row = el('div', `req-row${stateClass}`);

    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = isRequired;
    cb.addEventListener('change', () => toggleRequiredMonitor(r, cb.checked));
    row.appendChild(cb);

    row.appendChild(el('span', 'dot'));

    const grow = el('div', 'grow');
    grow.appendChild(el('div', null, r.name + (r.primary ? ' (primary)' : '')));
    grow.appendChild(el('div', 'mono',
      `${r.key}${r.attached ? '' : ' — not connected'}`));
    row.appendChild(grow);

    list.appendChild(row);
  }

  // count requirement
  const mode = requires.monitorCount == null
    ? 'off'
    : (requires.monitorCountMode === 'atLeast' ? 'atLeast' : 'exact');
  $('#req-count-mode').value = mode;
  $('#req-count').value = requires.monitorCount != null ? requires.monitorCount : state.monitors.length;
  $('#req-count').disabled = mode === 'off';

  // attached monitors, renameable
  const dl = $('#display-list');
  dl.textContent = '';
  for (const m of state.monitors) {
    const row = el('div', 'display-row');
    row.appendChild(el('span', 'dot'));

    const grow = el('div', 'grow');
    grow.appendChild(el('div', null, m.label));
    grow.appendChild(el('div', 'mono',
      `${m.key} · ${m.bounds.w}×${m.bounds.h} at ${m.bounds.x},${m.bounds.y}`
      + (m.vendor ? ` · ${m.vendor}` : '')));
    row.appendChild(grow);

    const input = el('input');
    input.type = 'text';
    input.value = m.name;
    input.placeholder = m.autoName;
    input.addEventListener('change', async () => {
      await guard(() => window.api.renameDisplay(m.key, input.value), 'Monitor renamed');
      await refresh({ keepSelection: true });
      if (state.selectedId) await select(state.selectedId);
    });
    row.appendChild(input);

    dl.appendChild(row);
  }
}

async function writeRequires(mutate) {
  const doc = state.current;
  if (!doc) return;
  const requires = JSON.parse(JSON.stringify(doc.requires || {}));
  mutate(requires);

  // Keep the label map in step with the key list so a missing monitor can
  // still be named in the "not connected" message.
  if (Array.isArray(requires.monitors) && requires.monitors.length) {
    const names = requires.monitorNames || {};
    for (const k of requires.monitors) {
      const attached = state.monitors.find((m) => m.key === k);
      if (attached) names[k] = attached.name;
      else if (!names[k]) names[k] = (state.knownDisplayNames || {})[k] || k;
    }
    for (const k of Object.keys(names)) {
      if (!requires.monitors.includes(k)) delete names[k];
    }
    requires.monitorNames = names;
  } else {
    delete requires.monitors;
    delete requires.monitorNames;
  }

  await guard(() => window.api.setRequires(state.selectedId, requires));
  await refresh({ keepSelection: true });
  await select(state.selectedId);
}

function toggleRequiredMonitor(row, wanted) {
  return writeRequires((requires) => {
    const list = Array.isArray(requires.monitors) ? requires.monitors.slice() : [];
    const i = list.findIndex((k) => String(k).toLowerCase() === String(row.key).toLowerCase());
    if (wanted && i < 0) list.push(row.key);
    if (!wanted && i >= 0) list.splice(i, 1);
    requires.monitors = list;
  });
}

$('#req-count-mode').addEventListener('change', (e) => {
  const mode = e.target.value;
  writeRequires((requires) => {
    if (mode === 'off') {
      delete requires.monitorCount;
      delete requires.monitorCountMode;
    } else {
      requires.monitorCount = Number($('#req-count').value) || state.monitors.length || 1;
      requires.monitorCountMode = mode;
    }
  });
});

$('#req-count').addEventListener('change', (e) => {
  const mode = $('#req-count-mode').value;
  if (mode === 'off') return;
  writeRequires((requires) => {
    requires.monitorCount = Number(e.target.value) || 1;
    requires.monitorCountMode = mode;
  });
});

function setJsonStatus(text, kind) {
  const s = $('#json-status');
  s.textContent = text;
  s.className = `status ${kind || ''}`;
}

/* ----------------------------------------------------------------- run */

function logLine(level, message, isHead) {
  const log = $('#run-log');
  const line = el('div', `log-line l-${level || 'info'}${isHead ? ' l-head' : ''}`);
  line.appendChild(el('span', 'log-tag', isHead ? '' : (level || '')));
  line.appendChild(el('span', 'log-msg', message));
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
}

async function runCurrent() {
  if (!state.selectedId || state.running) return;
  const steps = (state.current && state.current.steps) || [];
  if (!steps.length) { toast('This setup has no steps yet.', true); return; }
  if (!steps.some((s) => s.enabled !== false)) { toast('Every step is disabled.', true); return; }

  const meta = currentMeta();
  if (meta.requirementOk === false) {
    toast((meta.requirementProblems || ['Monitor requirements not met']).join('; '), true);
    return;
  }

  state.running = true;
  $('#btn-run').disabled = true;
  $('#btn-run').textContent = 'Running…';
  switchTab('log');
  $('#run-log').textContent = '';
  $('#log-status').textContent = '';

  try {
    const result = await window.api.run(state.selectedId);
    if (result.blocked) {
      $('#log-status').textContent = 'Blocked';
      $('#log-status').className = 'status bad';
      toast(result.requirements.problems.join('; '), true);
      await refresh({ keepSelection: true });
    } else {
      $('#log-status').textContent = result.ok ? 'Completed' : `${result.errors.length} problem(s)`;
      $('#log-status').className = `status ${result.ok ? 'ok' : 'bad'}`;
      toast(result.ok ? 'Setup applied' : `Finished with ${result.errors.length} problem(s)`, !result.ok);
    }
  } catch (err) {
    toast(err.message, true);
    logLine('error', err.message);
  } finally {
    state.running = false;
    $('#btn-run').disabled = false;
    $('#btn-run').textContent = 'Run setup';
  }
}

window.api.onRunEvent((e) => {
  if (e.phase === 'blocked') logLine('error', e.message, true);
  else if (e.phase === 'start') logLine(null, e.message, true);
  else if (e.phase === 'step-start') logLine(null, `▸ ${e.message}`, true);
  else if (e.phase === 'done') logLine(e.level, e.message, true);
  else logLine(e.level, e.message);
});

/* ---------------------------------------------------------------- tabs */

function switchTab(name) {
  $$('.tab').forEach((t) => t.classList.toggle('is-active', t.dataset.tab === name));
  $$('.panel').forEach((p) => p.classList.toggle('is-active', p.dataset.panel === name));
}
$$('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

/* ------------------------------------------------------------- actions */

$('#btn-run').addEventListener('click', runCurrent);
$('#btn-refresh').addEventListener('click', () => refresh());
$('#btn-open-folder').addEventListener('click', () => window.api.openFolder());
$('#btn-open-editor').addEventListener('click', () => window.api.openFile(state.selectedId));

$('#btn-save-json').addEventListener('click', async () => {
  const text = $('#json-editor').value;
  try {
    const validation = await window.api.saveRaw(state.selectedId, text);
    state.rawOnDisk = text;
    if (validation.ok) setJsonStatus('Saved', 'ok');
    else setJsonStatus(`Saved, but: ${validation.problems[0]}`, 'bad');
    await refresh({ keepSelection: true });
  } catch (err) {
    setJsonStatus(err.message, 'bad');
  }
});

$('#btn-revert-json').addEventListener('click', () => {
  $('#json-editor').value = state.rawOnDisk;
  setJsonStatus('Reverted', '');
});

$('#btn-clear-log').addEventListener('click', () => { $('#run-log').textContent = ''; });

// The request is self-contained (it carries the step format), so it works in
// any assistant: Claude, ChatGPT, Gemini, or a coding agent. The app itself
// never contacts an AI or runs anything on its behalf.
async function buildRequest() {
  const doc = state.current;
  const monitorText = (state.monitors || []).filter((m) => m.workArea).map((m) =>
    `monitor ${m.index}${m.key ? ` (key ${m.key})` : ''}${m.primary ? ' (primary)' : ''}: work area ${m.workArea.w}x${m.workArea.h} at ${m.workArea.x},${m.workArea.y}`
  ).join('; ');
  const schema = await window.api.schema().catch(() => '');

  return [
    'I use Setup Launcher, a Windows app that opens apps, places windows and loads browser tabs from a JSON "setup" file.',
    'Please write the setup described below.',
    '',
    'What I want it to do:',
    doc.prompt || doc.description || '(describe here)',
    '',
    `My displays: ${monitorText || 'unknown'}.`,
    '',
    'Reply with the complete setup as a single JSON object in one ```json code block,',
    `with "name": ${JSON.stringify(doc.name || state.selectedId)} and a "steps" array.`,
    'Prefer "launch", "browser" and "open" steps. Only use a "run" step when a command is truly needed,',
    'and say in a sentence what each command does.',
    'If you need a path or a detail you do not know, use a clear placeholder and tell me what to fill in.',
    '',
    'The file format:',
    '',
    schema || '(format reference unavailable)',
  ].join('\n');
}

$('#btn-copy-request').addEventListener('click', async () => {
  window.api.copy(await buildRequest());
  toast('Request copied. Paste it into your AI assistant.');
});

$('#btn-paste-reply').addEventListener('click', async () => {
  const id = state.selectedId;
  const text = window.api.paste();
  if (!text.trim()) { toast('The clipboard is empty. Copy the assistant\'s reply first.', true); return; }
  const preview = await guard(() => window.api.applyReply(id, text, true));
  if (preview.commands.length) {
    const list = preview.commands.map((c) => `  • ${c}`).join('\n');
    const ok = confirm(
      `This reply includes ${preview.commands.length === 1 ? 'a command' : `${preview.commands.length} commands`} `
      + 'that will run on this PC every time you run the setup:\n\n'
      + `${list}\n\n`
      + 'Only continue if you understand what each one does. You can switch a step off, or edit it '
      + 'in the JSON tab, before running.\n\nSave these steps?');
    if (!ok) return;
  }
  const res = await guard(() => window.api.applyReply(id, text, false),
    `${preview.stepCount} step${preview.stepCount === 1 ? '' : 's'} saved. Check them before you run the setup.`);
  await refresh({ keepSelection: true });
  await select(id);
  if (res && res.validation && !res.validation.ok) toast(`Saved with problems: ${res.validation.problems[0]}`, true);
});

/* startup / desktop / rename / delete */

$('#opt-startup').addEventListener('change', async (e) => {
  const on = e.target.checked;
  const delay = Number($('#opt-delay').value) || 0;
  await guard(
    () => window.api.setStartup(on ? state.selectedId : null, delay),
    on ? 'Will run at startup' : 'Startup entry removed');
  $('#opt-delay-row').classList.toggle('hidden', !on);
  await refresh({ keepSelection: true });
});

$('#opt-delay').addEventListener('change', async (e) => {
  const delay = Number(e.target.value) || 0;
  if (state.config.startupSetupId === state.selectedId) {
    await guard(() => window.api.setStartup(state.selectedId, delay), 'Delay updated');
  } else {
    await window.api.setConfig({ startupDelaySeconds: delay });
  }
  await refresh({ keepSelection: true });
});

$('#opt-desktop').addEventListener('change', async (e) => {
  const name = (state.current && state.current.name) || state.selectedId;
  if (e.target.checked) {
    await guard(() => window.api.createDesktopShortcut(state.selectedId, name), 'Desktop shortcut created');
  } else {
    await guard(() => window.api.removeDesktopShortcut(name), 'Desktop shortcut removed');
  }
});

$('#btn-rename').addEventListener('click', async () => {
  const name = $('#opt-name').value.trim();
  if (!name) return;
  const newId = await guard(() => window.api.rename(state.selectedId, name), 'Renamed');
  await refresh();
  await select(newId);
});

$('#btn-delete').addEventListener('click', async () => {
  const name = (state.current && state.current.name) || state.selectedId;
  if (!confirm(`Delete "${name}"? The setup file will be removed.`)) return;
  await guard(() => window.api.remove(state.selectedId), 'Deleted');
  state.selectedId = null;
  state.current = null;
  await refresh();
  renderDetail();
});

/* -------------------------------------------------------- prompt modal */

$('#btn-new-prompt').addEventListener('click', () => {
  const ok = confirm(
    'Create a setup from a description?\n\n'
    + 'This will:\n'
    + '  • save a draft setup holding your description (no steps yet)\n'
    + '  • copy a request to your clipboard, for you to paste into an AI assistant '
    + 'such as Claude, ChatGPT or Gemini\n\n'
    + 'Setup Launcher does not contact any AI and runs nothing now. When the assistant '
    + 'answers, copy its reply and press "Paste reply" to fill in the steps.\n\n'
    + 'Steps can open apps and run commands on this PC, so read what the assistant wrote '
    + 'before you run the setup.');
  if (!ok) return;
  $('#prompt-name').value = '';
  $('#prompt-text').value = '';
  $('#modal-prompt').classList.remove('hidden');
  $('#prompt-name').focus();
});
$('#prompt-cancel').addEventListener('click', () => $('#modal-prompt').classList.add('hidden'));

$('#prompt-save').addEventListener('click', async () => {
  const name = $('#prompt-name').value.trim() || 'New setup';
  const text = $('#prompt-text').value.trim();
  if (!text) { toast('Describe what the setup should do.', true); return; }
  const id = await guard(() => window.api.createDraft(name, text));
  $('#modal-prompt').classList.add('hidden');
  await refresh();
  await select(id);
  $('#btn-copy-request').click();
});

/* ------------------------------------------------------- capture modal */

let captureRows = [];

$('#btn-capture').addEventListener('click', async () => {
  const payload = await withBusy('Reading open windows…',
    () => guard(() => window.api.captureWindows()));
  captureRows = payload.windows;
  const monitors = payload.displays || [];
  $('#capture-name').value = '';

  // Multi-monitor: show which screens are in the capture, and offer to tie the
  // setup to them (on by default) so it never lands on the wrong screens.
  const monBox = $('#capture-monitors');
  monBox.textContent = '';
  const multi = monitors.length > 1;
  monBox.classList.toggle('hidden', !multi);
  $('#capture-screens-row').classList.toggle('hidden', !multi);
  $('#capture-require-screens').checked = true;
  if (multi) {
    const intro = el('span', 'muted tiny');
    intro.textContent = `Captured across ${monitors.length} screens:`;
    monBox.appendChild(intro);
    for (const m of monitors) {
      const chip = el('span', 'chip');
      chip.appendChild(el('strong', null, m.name));
      chip.appendChild(document.createTextNode(` ${m.key}`));
      monBox.appendChild(chip);
    }
  }

  const list = $('#capture-list');
  list.textContent = '';

  captureRows.forEach((w) => {
    const row = el('div', 'capture-row');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = true;
    cb.dataset.id = w.id;

    const info = el('div', 'cap-title');
    info.appendChild(el('div', null, w.title || '(untitled)'));
    const sub = `${w.alias || w.process || '?'}${multi && w.monitorName ? ` · ${w.monitorName}` : ''}`;
    info.appendChild(el('div', 'cap-proc', sub));

    row.appendChild(cb);
    row.appendChild(info);
    row.appendChild(el('div', 'cap-place', describePlace(w.place)));
    list.appendChild(row);
  });

  $('#modal-capture').classList.remove('hidden');
  $('#capture-name').focus();
});

$('#capture-cancel').addEventListener('click', () => $('#modal-capture').classList.add('hidden'));
$('#capture-all').addEventListener('click', () =>
  $$('#capture-list input[type=checkbox]').forEach((c) => { c.checked = true; }));
$('#capture-none').addEventListener('click', () =>
  $$('#capture-list input[type=checkbox]').forEach((c) => { c.checked = false; }));

$('#capture-save').addEventListener('click', async () => {
  const name = $('#capture-name').value.trim() || 'Captured setup';
  const only = $$('#capture-list input[type=checkbox]')
    .filter((c) => c.checked)
    .map((c) => c.dataset.id);
  if (!only.length) { toast('Pick at least one window.', true); return; }

  // Reading every process's command line is the slow part; keep the modal open
  // with its own spinner so the click clearly registered.
  $('#capture-busy').classList.remove('hidden');
  $('#capture-save').disabled = true;
  $('#capture-cancel').disabled = true;

  let id;
  try {
    ({ id } = await withBusy('Capturing…', () => guard(
      () => window.api.captureCreate({
        name,
        only,
        requireMonitors: $('#capture-require-screens').checked,
      }),
      'Setup captured')));
  } catch {
    return;   // guard already reported it
  } finally {
    $('#capture-busy').classList.add('hidden');
    $('#capture-save').disabled = false;
    $('#capture-cancel').disabled = false;
  }

  $('#modal-capture').classList.add('hidden');
  await refresh();
  await select(id);
});

/* ------------------------------------------------------------ shortcuts */

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $$('.modal').forEach((m) => m.classList.add('hidden'));
  if (e.key === 'F5') { e.preventDefault(); refresh({ keepSelection: true }); }
  if (e.ctrlKey && e.key === 's' && $('[data-panel=json]').classList.contains('is-active')) {
    e.preventDefault();
    $('#btn-save-json').click();
  }
});

/* --------------------------------------------------------------- boot */

async function refresh({ keepSelection = false } = {}) {
  const payload = await window.api.list();
  state.setups = payload.setups;
  state.config = payload.config;
  state.root = payload.root;
  state.monitors = payload.displays || [];
  $('#root-path').textContent = payload.root;

  if (!keepSelection && state.selectedId && !state.setups.some((s) => s.id === state.selectedId)) {
    state.selectedId = null;
    state.current = null;
  }
  renderList();
  if (state.selectedId && state.current) renderDetail();
}

(async function boot() {
  // The first display read has to ask Windows about the monitor hardware, which
  // takes a couple of seconds; it is cached from then on.
  await withBusy('Reading displays…', async () => {
    await refresh();

    // Monitors Windows remembers but that are unplugged, so a docked setup can
    // be given its requirements while undocked.
    try {
      const known = await window.api.knownDisplays();
      state.knownDisplayKeys = known.map((d) => d.key);
      state.knownDisplayNames = Object.fromEntries(known.map((d) => [d.key, d.name]));
    } catch {
      state.knownDisplayKeys = [];
      state.knownDisplayNames = {};
    }
  });
})();
