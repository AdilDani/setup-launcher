'use strict';
/**
 * Stable monitor identity.
 *
 * `\\.\DISPLAY1` and the monitor index are positional: Windows reassigns them
 * when you plug, unplug or reorder screens, so a setup that says "monitor 1"
 * can land on the wrong physical display. This module gives every attached
 * monitor a key derived from its PnP hardware id (vendor + product + connector
 * UID), which survives being unplugged and replugged.
 *
 * Setups reference monitors by that key, and can require specific monitors to
 * be attached before they will run at all.
 */
const { execFileSync, execFile } = require('child_process');
const { promisify } = require('util');
const win32 = require('./win32');

const execFileAsync = promisify(execFile);

/** PNP vendor ids worth spelling out; anything else falls back to the raw id. */
const VENDORS = {
  AAC: 'AcerView', ACI: 'Asus', ACR: 'Acer', AOC: 'AOC', APP: 'Apple',
  AUO: 'AU Optronics', BNQ: 'BenQ', BOE: 'BOE', CMN: 'Chi Mei Innolux',
  CSO: 'CSOT', DEL: 'Dell', ENC: 'Eizo', GSM: 'LG', HPN: 'HP', HWP: 'HP',
  IVM: 'Iiyama', LEN: 'Lenovo', LGD: 'LG Display', MSI: 'MSI', NEC: 'NEC',
  PHL: 'Philips', SAM: 'Samsung', SEC: 'Samsung', SHP: 'Sharp', SNY: 'Sony',
  VSC: 'ViewSonic',
};

/** Panel makers that only ever appear as built-in laptop screens. */
const PANEL_VENDORS = new Set(['CMN', 'AUO', 'BOE', 'LGD', 'SHP', 'CSO', 'IVO', 'NCP']);

/**
 * `\\?\DISPLAY#CMN1621#4&2f618693&0&UID8388688#{guid}`
 *   -> { hardwareId: 'CMN1621', uid: 'UID8388688', instanceId: 'DISPLAY\\CMN1621\\4&...' }
 */
function parseMonitorDeviceId(deviceId) {
  if (!deviceId) return null;
  const stripped = deviceId.replace(/^\\\\[?.]\\/, '');
  const parts = stripped.split('#');
  if (parts.length < 3) return null;
  const [prefix, hardwareId, instancePart] = parts;
  if (!/^display$/i.test(prefix)) return null;
  const uidMatch = /(UID\d+)/i.exec(instancePart);
  return {
    hardwareId: hardwareId.toUpperCase(),
    uid: uidMatch ? uidMatch[1].toUpperCase() : null,
    instanceId: `DISPLAY\\${hardwareId}\\${instancePart}`.toUpperCase(),
  };
}

function vendorOf(hardwareId) {
  const code = String(hardwareId || '').slice(0, 3).toUpperCase();
  return { code, name: VENDORS[code] || code };
}

/* ------------------------------------------------------------ enrichment */

let detailCache = null;

const PS_ARGS = ['-NoProfile', '-NonInteractive', '-Command'];
const PS_OPTS = { encoding: 'utf8', timeout: 25000, windowsHide: true };

/**
 * Friendly names and serials, keyed by PnP instance id. Windows exposes these
 * only through WMI/PnP, and the call costs ~2s — hence the cache, and hence
 * the async variant used by everything running inside Electron.
 */
// Note the `-gt 0` filters and the null guards: in PowerShell 5.1 piping a
// $null property still yields one iteration, which would otherwise decode
// into a lone NUL character and masquerade as a real name.
const DETAILS_SCRIPT = `
$out = @{}
function Decode($arr) {
  if (-not $arr) { return '' }
  return (-join ($arr | Where-Object { $_ -gt 0 } | ForEach-Object { [char]$_ })).Trim()
}
foreach ($d in (Get-PnpDevice -Class Monitor -ErrorAction SilentlyContinue)) {
  $out[$d.InstanceId.ToUpper()] = @{ friendly = $d.FriendlyName; present = ($d.Status -eq 'OK') }
}
foreach ($m in (Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorID -ErrorAction SilentlyContinue)) {
  $key = ($m.InstanceName -replace '_\\d+$','').ToUpper()
  if (-not $out.ContainsKey($key)) { $out[$key] = @{} }
  $name = Decode $m.UserFriendlyName
  $serial = Decode $m.SerialNumberID
  if ($name) { $out[$key].edidName = $name }
  if ($serial -and $serial -ne '0') { $out[$key].serial = $serial }
}
$out | ConvertTo-Json -Compress -Depth 4`;

function parseDetails(raw) {
  try {
    return JSON.parse(raw) || {};
  } catch {
    return {};   // names are cosmetic; identity still works without them
  }
}

/** Blocking read — for the CLI tools and tests, never inside Electron. */
function readDisplayDetails() {
  if (detailCache) return detailCache;
  try {
    detailCache = parseDetails(execFileSync('powershell.exe', [...PS_ARGS, DETAILS_SCRIPT],
      { ...PS_OPTS, stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    detailCache = {};
  }
  return detailCache;
}

async function readDisplayDetailsAsync() {
  if (detailCache) return detailCache;
  try {
    const { stdout } = await execFileAsync('powershell.exe', [...PS_ARGS, DETAILS_SCRIPT], PS_OPTS);
    detailCache = parseDetails(stdout);
  } catch {
    detailCache = {};
  }
  return detailCache;
}

/**
 * Monitor geometry is a handful of cheap Win32 calls, so it is refreshed
 * freely. The names behind `detailCache` cost a PowerShell round trip and only
 * change when hardware does, so they are dropped only when explicitly asked.
 */
function invalidate({ details = false } = {}) {
  if (details) detailCache = null;
  win32.invalidateMonitors();
}

/* --------------------------------------------------------------- listing */

/** EDID strings arrive padded with NULs and control characters. */
function clean(s) {
  return String(s || '').replace(/[\u0000-\u001f]/g, '').trim();
}

function friendlyName(parsed, details, isInternal) {
  const d = (parsed && details[parsed.instanceId]) || {};
  const edid = clean(d.edidName);
  if (edid) return edid;
  // "Generic Monitor (LEN T23i-20)" carries the model in brackets.
  const friendly = clean(d.friendly);
  if (friendly) {
    const inner = /\(([^)]+)\)\s*$/.exec(friendly);
    if (inner) return inner[1].trim();
    if (!/^generic\b/i.test(friendly)) return friendly;
  }
  if (isInternal) return 'Built-in display';
  if (!parsed) return 'Unknown display';
  const v = vendorOf(parsed.hardwareId);
  return `${v.name} ${parsed.hardwareId.slice(3)}`.trim();
}

/**
 * Every attached monitor, with a stable `key`, geometry and a display name.
 * `nameOverrides` maps key -> user-chosen label (stored in config).
 */
function listDisplays({ refresh = false, refreshDetails = false, nameOverrides = {} } = {}) {
  if (refresh || refreshDetails) invalidate({ details: refreshDetails });
  return assembleDisplays(readDisplayDetails(), { refresh, nameOverrides });
}

/** Same as listDisplays, without blocking the process on PowerShell. */
async function listDisplaysAsync({ refresh = false, refreshDetails = false, nameOverrides = {} } = {}) {
  if (refresh || refreshDetails) invalidate({ details: refreshDetails });
  return assembleDisplays(await readDisplayDetailsAsync(), { refresh, nameOverrides });
}

function assembleDisplays(details, { refresh = false, nameOverrides = {} } = {}) {
  const monitors = win32.listMonitors({ refresh });
  const devices = win32.listDisplayDevices();

  const byDevice = new Map(devices.map((d) => [d.device.toUpperCase(), d]));

  const rows = monitors.map((m) => {
    const dev = byDevice.get(String(m.device).toUpperCase()) || null;
    const parsed = dev ? parseMonitorDeviceId(dev.monitorDeviceId) : null;
    const vendor = parsed ? vendorOf(parsed.hardwareId) : { code: null, name: null };
    const internal = !!(parsed && PANEL_VENDORS.has(vendor.code));
    const detail = (parsed && details[parsed.instanceId]) || {};

    return {
      index: m.index,
      device: m.device,
      primary: m.primary,
      bounds: m.bounds,
      workArea: m.workArea,
      hardwareId: parsed ? parsed.hardwareId : null,
      uid: parsed ? parsed.uid : null,
      instanceId: parsed ? parsed.instanceId : null,
      serial: detail.serial || null,
      vendor: vendor.name,
      internal,
      autoName: friendlyName(parsed, details, internal),
    };
  });

  // The key is the hardware id, which is readable and stable across replugs.
  // Two identical monitors would collide, so those get their connector UID
  // appended — enough to tell them apart while both are attached.
  const idCounts = new Map();
  for (const r of rows) {
    if (!r.hardwareId) continue;
    idCounts.set(r.hardwareId, (idCounts.get(r.hardwareId) || 0) + 1);
  }
  for (const r of rows) {
    if (!r.hardwareId) {
      r.key = `DISPLAY${r.index}`;         // no PnP data: fall back to position
      r.keyIsPositional = true;
    } else if (idCounts.get(r.hardwareId) > 1 && r.uid) {
      r.key = `${r.hardwareId}#${r.uid}`;
      r.keyIsPositional = false;
    } else {
      r.key = r.hardwareId;
      r.keyIsPositional = false;
    }
    r.name = nameOverrides[r.key] || r.autoName;
    r.label = `${r.name}${r.primary ? ' (primary)' : ''}`;
  }

  return rows;
}

/**
 * Every monitor Windows has a driver record for, attached or not, so a setup
 * can be given a requirement for a screen that is currently unplugged (the
 * usual case: writing the docked setup while undocked).
 */
async function listKnownDisplays({ nameOverrides = {} } = {}) {
  const attached = await listDisplaysAsync({ nameOverrides });
  const attachedByInstance = new Map(attached.map((d) => [d.instanceId, d]));
  const rows = attached.map((d) => ({ ...d, attached: true }));

  for (const [instanceId, detail] of Object.entries(readDisplayDetails())) {
    if (attachedByInstance.has(instanceId)) continue;
    const m = /^DISPLAY\\([^\\]+)\\(.+)$/i.exec(instanceId);
    if (!m) continue;
    const hardwareId = m[1].toUpperCase();
    const uidMatch = /(UID\d+)/i.exec(m[2]);
    const vendor = vendorOf(hardwareId);
    const internal = PANEL_VENDORS.has(vendor.code);
    const key = hardwareId;

    rows.push({
      index: null,
      device: null,
      primary: false,
      bounds: null,
      workArea: null,
      hardwareId,
      uid: uidMatch ? uidMatch[1].toUpperCase() : null,
      instanceId,
      serial: clean(detail.serial) || null,
      vendor: vendor.name,
      internal,
      autoName: friendlyName({ instanceId, hardwareId }, readDisplayDetails(), internal),
      key,
      keyIsPositional: false,
      attached: false,
      name: nameOverrides[key] || friendlyName({ instanceId, hardwareId }, readDisplayDetails(), internal),
      label: null,
    });
  }

  for (const r of rows) {
    if (!r.label) r.label = `${r.name}${r.primary ? ' (primary)' : ''}`;
  }
  return rows;
}

/* -------------------------------------------------------------- resolving */

/**
 * Find the display a `monitor` spec refers to.
 * Accepts a key ("CMN1621"), a name ("Built-in display"), or an index.
 * Returns null when the spec names something that is not attached.
 */
function resolveMonitorSpec(spec, displays) {
  if (!displays || !displays.length) return null;
  if (spec == null) return displays.find((d) => d.primary) || displays[0];

  if (typeof spec === 'number') {
    return displays[spec] || null;
  }

  const want = String(spec).trim().toLowerCase();
  if (/^\d+$/.test(want)) return displays[Number(want)] || null;

  return displays.find((d) => String(d.key).toLowerCase() === want)
      || displays.find((d) => String(d.hardwareId).toLowerCase() === want)
      || displays.find((d) => String(d.name).toLowerCase() === want)
      || displays.find((d) => String(d.instanceId).toLowerCase() === want)
      || null;
}

/* ----------------------------------------------------------- requirements */

/**
 * Check a setup's `requires` block against what is attached right now.
 *
 * @param {object} requires  { monitors?: string[], monitorCount?: number,
 *                             monitorCountMode?: 'exact'|'atLeast' }
 * @returns {{ok:boolean, problems:string[], missing:string[], satisfied:object[]}}
 */
function checkRequirements(requires, displays) {
  const result = { ok: true, problems: [], missing: [], satisfied: [] };
  if (!requires) return result;

  const list = displays || listDisplays();

  if (Array.isArray(requires.monitors) && requires.monitors.length) {
    for (const want of requires.monitors) {
      const hit = resolveMonitorSpec(want, list);
      if (hit) result.satisfied.push({ required: want, display: hit });
      else result.missing.push(want);
    }
    if (result.missing.length) {
      result.ok = false;
      const names = result.missing.map((m) => monitorLabel(m, requires)).join(', ');
      result.problems.push(
        `${result.missing.length === 1 ? 'Monitor' : 'Monitors'} not connected: ${names}`);
    }
  }

  if (requires.monitorCount != null) {
    const want = Number(requires.monitorCount);
    const have = list.length;
    const atLeast = requires.monitorCountMode === 'atLeast';
    const bad = atLeast ? have < want : have !== want;
    if (bad) {
      result.ok = false;
      result.problems.push(
        `Needs ${atLeast ? 'at least ' : ''}${want} monitor${want === 1 ? '' : 's'}, ${have} connected`);
    }
  }

  return result;
}

/** Prefer the human label recorded at capture time over a raw hardware id. */
function monitorLabel(key, requires) {
  const names = (requires && requires.monitorNames) || {};
  return names[key] ? `${names[key]} (${key})` : key;
}

/** One-line summary of a requires block, for the UI. */
function describeRequirements(requires) {
  if (!requires) return '';
  const bits = [];
  if (requires.monitorCount != null) {
    bits.push(`${requires.monitorCountMode === 'atLeast' ? '≥' : ''}${requires.monitorCount} monitors`);
  }
  if (Array.isArray(requires.monitors) && requires.monitors.length) {
    bits.push(requires.monitors.map((k) => monitorLabel(k, requires)).join(' + '));
  }
  return bits.join(' · ');
}

module.exports = {
  listDisplays, listDisplaysAsync, listKnownDisplays, resolveMonitorSpec, checkRequirements, describeRequirements,
  parseMonitorDeviceId, invalidate, monitorLabel, VENDORS,
};
