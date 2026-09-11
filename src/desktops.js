'use strict';
/**
 * Virtual desktop support, built only on documented or observable state.
 *
 * Windows exposes two ways to touch virtual desktops. IVirtualDesktopManager is
 * public and stable but deliberately narrow: it can say which desktop a window
 * is on, and little else — MoveWindowToDesktop returns E_ACCESSDENIED for any
 * window this process does not own. Everything richer (enumerate, create,
 * switch) lives on IVirtualDesktopManagerInternal, which is undocumented and
 * whose interface id changes between Windows builds, so binding to it means
 * re-fixing the app every few months.
 *
 * This module avoids it entirely, using three sources instead:
 *
 *   per-window queries  IVirtualDesktopManager, the public COM interface
 *   the desktop list    HKCU\...\Explorer\VirtualDesktops, which holds the
 *                       ordered guids and the one currently showing
 *   switching/creating  the shell's own hotkeys, Win+Ctrl+Left/Right/D/F4
 *
 * The one thing nothing here can do is move an already-open window to another
 * desktop. Rather than emulate it, the runner sidesteps it: a window opens on
 * whichever desktop is active, so it switches first and launches second.
 */
const koffi = require('koffi');
const { execFileSync } = require('child_process');

const ole32 = koffi.load('ole32.dll');
const user32 = koffi.load('user32.dll');

const CoInitializeEx = ole32.func('int __stdcall CoInitializeEx(void *reserved, uint32_t flags)');
const CoCreateInstance = ole32.func(
  'int __stdcall CoCreateInstance(const uint8_t *rclsid, void *outer, uint32_t ctx, const uint8_t *riid, _Out_ void **ppv)');
const keybd_event = user32.func(
  'void __stdcall keybd_event(uint8_t bVk, uint8_t bScan, uint32_t dwFlags, uintptr_t dwExtraInfo)');

/* ------------------------------------------------------------------ guids */

function guidBuf(s) {
  const h = s.replace(/[{}-]/g, '');
  const b = Buffer.alloc(16);
  b.writeUInt32LE(parseInt(h.slice(0, 8), 16), 0);
  b.writeUInt16LE(parseInt(h.slice(8, 12), 16), 4);
  b.writeUInt16LE(parseInt(h.slice(12, 16), 16), 6);
  for (let i = 0; i < 8; i++) b[8 + i] = parseInt(h.slice(16 + i * 2, 18 + i * 2), 16);
  return b;
}

function guidStr(b) {
  const hex = (buf) => Buffer.from(buf).toString('hex');
  return [
    b.readUInt32LE(0).toString(16).padStart(8, '0'),
    b.readUInt16LE(4).toString(16).padStart(4, '0'),
    b.readUInt16LE(6).toString(16).padStart(4, '0'),
    hex(b.subarray(8, 10)),
    hex(b.subarray(10, 16)),
  ].join('-');
}

const NULL_GUID = '00000000-0000-0000-0000-000000000000';

const CLSID_VirtualDesktopManager = guidBuf('AA509086-5CA9-4C25-8F95-589D3C07B48A');
const IID_IVirtualDesktopManager = guidBuf('A5CD92FF-29BE-454C-8D04-D82879FB3F1B');

/* ---------------------------------------------------- per-window, via com */

// IVirtualDesktopManager vtable, after the three IUnknown slots.
const SLOT_IS_ON_CURRENT = 3;
const SLOT_GET_DESKTOP_ID = 4;

const ProtoIsOnCurrent = koffi.proto(
  'int __stdcall VdmIsWindowOnCurrentVirtualDesktop(void *self, void *hwnd, _Out_ int32_t *out)');
const ProtoGetDesktopId = koffi.proto(
  'int __stdcall VdmGetWindowDesktopId(void *self, void *hwnd, _Out_ uint8_t *guid)');

let manager = null;
let comFailed = false;

/**
 * The COM object, created on first use. Null means virtual desktops are
 * unavailable; every caller degrades to "one desktop" rather than throwing.
 */
function mgr() {
  if (manager || comFailed) return manager;
  try {
    CoInitializeEx(null, 2 /* COINIT_APARTMENTTHREADED */);
    const out = [null];
    const hr = CoCreateInstance(CLSID_VirtualDesktopManager, null, 1 /* CLSCTX_INPROC_SERVER */,
      IID_IVirtualDesktopManager, out);
    if (hr !== 0 || !out[0]) throw new Error(`CoCreateInstance: 0x${(hr >>> 0).toString(16)}`);
    manager = { iface: out[0], vtbl: koffi.decode(out[0], 'void *') };
  } catch {
    comFailed = true;
  }
  return manager;
}

function slot(m, index) {
  return koffi.decode(m.vtbl, index * koffi.sizeof('void *'), 'void *');
}

/** The desktop a window lives on, or null if it is not on one. */
function windowDesktopId(hwnd) {
  const m = mgr();
  if (!m) return null;
  const g = Buffer.alloc(16);
  const hr = koffi.call(slot(m, SLOT_GET_DESKTOP_ID), ProtoGetDesktopId, m.iface, hwnd, g);
  if (hr !== 0) return null;
  const id = guidStr(g);
  // Shell surfaces and suspended windows report the null guid; they are on no
  // desktop at all and must not be mistaken for one.
  return id === NULL_GUID ? null : id;
}

function isWindowOnCurrentDesktop(hwnd) {
  const m = mgr();
  if (!m) return true;
  const out = [0];
  const hr = koffi.call(slot(m, SLOT_IS_ON_CURRENT), ProtoIsOnCurrent, m.iface, hwnd, out);
  return hr === 0 ? !!out[0] : true;
}

/* ------------------------------------------------- the list, via registry */

const VD_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VirtualDesktops';

/**
 * Explorer keeps the desktop list here, and updates it within a few hundred
 * milliseconds of any change. Reading it is instant, works on an empty desktop
 * — which the COM interface cannot help with, having no window to ask about —
 * and needs no undocumented interface.
 */
function readRegBinary(valueName) {
  try {
    const out = execFileSync('reg.exe', ['query', VD_KEY, '/v', valueName],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    const m = new RegExp(`${valueName}\\s+REG_BINARY\\s+([0-9A-Fa-f]+)`).exec(out);
    return m ? Buffer.from(m[1], 'hex') : null;
  } catch {
    return null;
  }
}

function splitGuids(buf) {
  if (!buf || buf.length < 16) return [];
  const out = [];
  for (let i = 0; i + 16 <= buf.length; i += 16) out.push(guidStr(buf.subarray(i, i + 16)));
  return out;
}

/** Every virtual desktop, left to right. */
function listDesktops() {
  return splitGuids(readRegBinary('VirtualDesktopIDs'));
}

/** The desktop currently showing. */
function currentDesktopId() {
  return splitGuids(readRegBinary('CurrentVirtualDesktop'))[0] || null;
}

function currentDesktopIndex() {
  const cur = currentDesktopId();
  return cur ? listDesktops().indexOf(cur) : -1;
}

function isAvailable() {
  return listDesktops().length > 0;
}

/* ------------------------------------------------------------- navigation */

const VK_LWIN = 0x5B, VK_CONTROL = 0x11, VK_LEFT = 0x25, VK_RIGHT = 0x27, VK_D = 0x44, VK_F4 = 0x73;
const KEYEVENTF_KEYUP = 0x0002;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function chord(vk) {
  keybd_event(VK_LWIN, 0, 0, 0);
  keybd_event(VK_CONTROL, 0, 0, 0);
  keybd_event(vk, 0, 0, 0);
  keybd_event(vk, 0, KEYEVENTF_KEYUP, 0);
  keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, 0);
  keybd_event(VK_LWIN, 0, KEYEVENTF_KEYUP, 0);
}

/** Poll until `pred` holds, or give up. */
async function waitFor(pred, timeoutMs = 2500, pollMs = 60) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try { if (pred()) return true; } catch { /* transient registry read */ }
    if (Date.now() >= deadline) return false;
    await sleep(pollMs);
  }
}

/**
 * How long to leave between chords when several are needed.
 *
 * The switch animation runs around a third of a second and the shell drops
 * hotkeys pressed while it is mid-flight, so pacing them matters more than
 * reacting quickly. Detecting each step by watching for the registry to change
 * was tried and abandoned: the write lands anywhere from 50ms to well over a
 * second later, so a step that had in fact worked routinely read as failed.
 * Each iteration re-reads the real index instead, which makes a dropped chord
 * self-correcting rather than fatal.
 */
const STEP_MS = 450;

/** Win+Ctrl+D creates a desktop and switches to it. */
async function createDesktop() {
  const before = listDesktops().length;
  chord(VK_D);
  return waitFor(() => listDesktops().length > before, 3000);
}

/**
 * Close the desktop currently showing. Windows on it are not closed — the shell
 * moves them to the neighbour — so this is safe to offer as a teardown step.
 * The caller is responsible for being on the desktop it means to remove.
 */
async function removeCurrentDesktop() {
  const before = listDesktops().length;
  if (before <= 1) return false;      // Windows keeps the last desktop
  chord(VK_F4);
  return waitFor(() => listDesktops().length < before, 3000);
}

/**
 * Make desktop number `index` (0-based) the active one, creating desktops if
 * the machine does not have that many.
 *
 * Navigation is by delta from the current index rather than by walking to an
 * edge, so a setup that targets desktop 2 costs at most a couple of switches.
 *
 * @returns {{ok:boolean, id:string|null, index:number, created:number, count:number}}
 */
async function ensureDesktop(index) {
  let order = listDesktops();
  if (!order.length) return { ok: false, id: null, index: -1, created: 0, count: 0 };

  let created = 0;
  while (order.length <= index) {
    const before = order.length;
    if (!(await createDesktop())) break;      // shell refused; stop rather than spin
    order = listDesktops();
    if (order.length <= before) break;
    created++;
  }
  if (order.length <= index) {
    return { ok: false, id: null, index: currentDesktopIndex(), created, count: order.length };
  }

  // Re-read the index every iteration rather than trusting a step to have
  // landed, and bound the loop by the desktop count so a dropped chord costs
  // one extra press instead of spinning.
  for (let guard = 0; guard < order.length * 2 + 4; guard++) {
    const cur = currentDesktopIndex();
    if (cur === index) break;
    if (cur < 0) { await sleep(STEP_MS); continue; }
    chord(cur < index ? VK_RIGHT : VK_LEFT);
    await sleep(STEP_MS);
  }

  // The registry can trail the animation, so confirm rather than assume.
  const ok = await waitFor(() => currentDesktopIndex() === index, 2000);
  return { ok, id: currentDesktopId(), index: currentDesktopIndex(), created, count: listDesktops().length };
}

module.exports = {
  isAvailable,
  windowDesktopId,
  isWindowOnCurrentDesktop,
  listDesktops,
  currentDesktopId,
  currentDesktopIndex,
  ensureDesktop,
  createDesktop,
  removeCurrentDesktop,
  NULL_GUID,
};
