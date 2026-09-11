'use strict';
/**
 * Thin binding over the Win32 APIs this app needs: enumerating top-level
 * windows, reading their geometry, and moving them.
 *
 * Everything here works in PHYSICAL pixels, so GetWindowRect and the monitor
 * work areas agree with each other; mixing in Electron's screen module (which
 * reports scaled DIPs) would silently break placement on a scaled display.
 * Under plain node the process is made per-monitor DPI aware on load — see
 * ensureDpiAware for why that is deliberately skipped inside Electron.
 */
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');
const dwmapi = koffi.load('dwmapi.dll');
const advapi32 = koffi.load('advapi32.dll');

/* ---------------------------------------------------------------- types */

const RECT = koffi.struct('RECT', {
  left: 'long', top: 'long', right: 'long', bottom: 'long',
});
const MONITORINFOEX = koffi.struct('MONITORINFOEX', {
  cbSize: 'uint32',
  rcMonitor: RECT,
  rcWork: RECT,
  dwFlags: 'uint32',
  szDevice: koffi.array('uint16', 32),
});
const DISPLAY_DEVICEW = koffi.struct('DISPLAY_DEVICEW', {
  cb: 'uint32',
  DeviceName: koffi.array('uint16', 32),
  DeviceString: koffi.array('uint16', 128),
  StateFlags: 'uint32',
  DeviceID: koffi.array('uint16', 128),
  DeviceKey: koffi.array('uint16', 128),
});

const WNDENUMPROC = koffi.proto('bool __stdcall WNDENUMPROC(void *hwnd, intptr_t lParam)');
const MONITORENUMPROC = koffi.proto(
  'bool __stdcall MONITORENUMPROC(void *hMonitor, void *hdc, void *lprc, intptr_t lParam)');

/* ------------------------------------------------------------ functions */

const EnumWindows = user32.func('bool __stdcall EnumWindows(WNDENUMPROC *lpEnumFunc, intptr_t lParam)');
const EnumDisplayMonitors = user32.func(
  'bool __stdcall EnumDisplayMonitors(void *hdc, void *lprcClip, MONITORENUMPROC *lpfn, intptr_t dwData)');
const GetMonitorInfoW = user32.func('bool __stdcall GetMonitorInfoW(void *hMonitor, _Inout_ MONITORINFOEX *lpmi)');
const MonitorFromWindow = user32.func('void * __stdcall MonitorFromWindow(void *hwnd, uint32_t dwFlags)');
const EnumDisplayDevicesW = user32.func(
  'bool __stdcall EnumDisplayDevicesW(str16 lpDevice, uint32_t iDevNum, _Inout_ DISPLAY_DEVICEW *lpDisplayDevice, uint32_t dwFlags)');

const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(void *hWnd)');
const IsWindow = user32.func('bool __stdcall IsWindow(void *hWnd)');
const IsIconic = user32.func('bool __stdcall IsIconic(void *hWnd)');
const IsZoomed = user32.func('bool __stdcall IsZoomed(void *hWnd)');
const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(void *hWnd, _Out_ uint16_t *lpString, int nMaxCount)');
const GetClassNameW = user32.func('int __stdcall GetClassNameW(void *hWnd, _Out_ uint16_t *lpClassName, int nMaxCount)');
const GetWindowRect = user32.func('bool __stdcall GetWindowRect(void *hWnd, _Out_ RECT *lpRect)');
const GetWindowThreadProcessId = user32.func(
  'uint32_t __stdcall GetWindowThreadProcessId(void *hWnd, _Out_ uint32_t *lpdwProcessId)');
const GetWindowLongPtrW = user32.func('intptr_t __stdcall GetWindowLongPtrW(void *hWnd, int nIndex)');
const GetWindow = user32.func('void * __stdcall GetWindow(void *hWnd, uint32_t uCmd)');
const SetWindowPos = user32.func(
  'bool __stdcall SetWindowPos(void *hWnd, intptr_t hWndInsertAfter, int X, int Y, int cx, int cy, uint32_t uFlags)');
const ShowWindow = user32.func('bool __stdcall ShowWindow(void *hWnd, int nCmdShow)');
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(void *hWnd)');
const BringWindowToTop = user32.func('bool __stdcall BringWindowToTop(void *hWnd)');
const PostMessageW = user32.func('bool __stdcall PostMessageW(void *hWnd, uint32_t Msg, uintptr_t wParam, intptr_t lParam)');

const OpenProcess = kernel32.func(
  'void * __stdcall OpenProcess(uint32_t dwDesiredAccess, bool bInheritHandle, uint32_t dwProcessId)');
const CloseHandle = kernel32.func('bool __stdcall CloseHandle(void *hObject)');
const QueryFullProcessImageNameW = kernel32.func(
  'bool __stdcall QueryFullProcessImageNameW(void *hProcess, uint32_t dwFlags, _Out_ uint16_t *lpExeName, _Inout_ uint32_t *lpdwSize)');
const GetCurrentProcess = kernel32.func('void * __stdcall GetCurrentProcess()');

const OpenProcessToken = advapi32.func(
  'bool __stdcall OpenProcessToken(void *ProcessHandle, uint32_t DesiredAccess, _Out_ void **TokenHandle)');
const GetTokenInformation = advapi32.func(
  'bool __stdcall GetTokenInformation(void *TokenHandle, int TokenInformationClass, _Out_ uint8_t *TokenInformation, uint32_t TokenInformationLength, _Out_ uint32_t *ReturnLength)');

// One binding taking a raw byte buffer: the attribute's shape depends on which
// attribute you ask for, so decoding happens on our side.
const DwmGetWindowAttribute = dwmapi.func(
  'int32_t __stdcall DwmGetWindowAttribute(void *hwnd, uint32_t dwAttribute, _Out_ uint8_t *pvAttribute, uint32_t cbAttribute)');

/* ------------------------------------------------------------ constants */

const SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010, SWP_FRAMECHANGED = 0x0020;
const SWP_SHOWWINDOW = 0x0040;
const SW_HIDE = 0, SW_MAXIMIZE = 3, SW_MINIMIZE = 6, SW_RESTORE = 9;
const GWL_STYLE = -16, GWL_EXSTYLE = -20;
const WS_EX_TOOLWINDOW = 0x00000080;
const WS_CHILD = 0x40000000;
const GW_OWNER = 4;
const MONITOR_DEFAULTTONEAREST = 2;
const DWMWA_EXTENDED_FRAME_BOUNDS = 9, DWMWA_CLOAKED = 14;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const WM_CLOSE = 0x0010;
const TOKEN_QUERY = 0x0008;
const TokenElevation = 20;

// Window classes that belong to the shell itself, never to a real app.
const SHELL_CLASSES = new Set([
  'Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd',
  'Windows.UI.Core.CoreWindow', 'ApplicationFrameWindow_Ghost',
  'MultitaskingViewFrame', 'ForegroundStaging', 'XamlExplorerHostIslandWindow',
  'TaskListThumbnailWnd', 'NarratorHelperWindow', 'EdgeUiInputTopWndClass',
]);

/* -------------------------------------------------------------- helpers */

/**
 * Ask for per-monitor v2 awareness — but only outside Electron.
 *
 * Plain node (tools/probe.js, the tests) needs it, or every coordinate comes
 * back pre-scaled and placement lands in the wrong spot. Electron already runs
 * per-monitor v2 aware, and this module is imported by the main process while
 * Chromium is still bringing up its compositor; re-asserting DPI awareness
 * underneath it is at best a no-op and at worst corrupts that compositor's
 * state, which shows up as full-screen rendering artefacts.
 */
function ensureDpiAware() {
  if (process.versions && process.versions.electron) return;
  try {
    const f = user32.func('bool __stdcall SetProcessDpiAwarenessContext(intptr_t value)');
    f(-4); // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
  } catch { /* older Windows, or already set by the host process */ }
}
ensureDpiAware();

function decodeW(buf, max) {
  let end = 0;
  while (end < max && buf[end] !== 0) end++;
  return Buffer.from(buf.buffer, buf.byteOffset, end * 2).toString('utf16le');
}

/** Same, for the plain JS arrays koffi hands back for fixed-size struct members. */
function decodeWArray(arr) {
  const codes = [];
  for (let i = 0; i < arr.length; i++) {
    if (!arr[i]) break;
    codes.push(arr[i]);
  }
  return String.fromCharCode(...codes);
}

function rectToBox(r) {
  return { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top };
}

/** Address of an HWND as a stable string, so handles survive IPC to the renderer. */
function hwndId(hwnd) {
  return '0x' + koffi.address(hwnd).toString(16);
}

/* ------------------------------------------------------- window queries */

function getWindowTitle(hwnd) {
  const buf = new Uint16Array(512);
  const n = GetWindowTextW(hwnd, buf, buf.length);
  return n > 0 ? decodeW(buf, buf.length) : '';
}

function getClassName(hwnd) {
  const buf = new Uint16Array(256);
  GetClassNameW(hwnd, buf, buf.length);
  return decodeW(buf, buf.length);
}

function getProcessId(hwnd) {
  const out = new Uint32Array(1);
  GetWindowThreadProcessId(hwnd, out);
  return out[0];
}

function getProcessPath(pid) {
  if (!pid) return null;
  const h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
  if (!h) return null;
  try {
    const buf = new Uint16Array(1024);
    const size = new Uint32Array([buf.length]);
    if (!QueryFullProcessImageNameW(h, 0, buf, size)) return null;
    return decodeW(buf, size[0] || buf.length);
  } finally {
    CloseHandle(h);
  }
}

/**
 * Whether a process runs elevated ("as administrator").
 *
 * This matters because Windows refuses to let a normal process move, resize or
 * message an elevated one — see isElevationBlocked. A null means we could not
 * tell, usually a system process we may not open at all.
 */
function isProcessElevated(pid) {
  if (!pid) return null;
  const h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
  if (!h) return null;
  let token = null;
  try {
    const out = [null];
    if (!OpenProcessToken(h, TOKEN_QUERY, out) || !out[0]) return null;
    token = out[0];
    const buf = Buffer.alloc(4);
    const len = new Uint32Array(1);
    if (!GetTokenInformation(token, TokenElevation, buf, 4, len)) return null;
    return buf.readUInt32LE(0) !== 0;
  } catch {
    return null;
  } finally {
    if (token) CloseHandle(token);
    CloseHandle(h);
  }
}

let selfElevated = null;

/** Whether Setup Launcher itself is running elevated. */
function isSelfElevated() {
  if (selfElevated !== null) return selfElevated;
  try {
    const out = [null];
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, out) || !out[0]) {
      selfElevated = false;
      return selfElevated;
    }
    const buf = Buffer.alloc(4);
    const len = new Uint32Array(1);
    selfElevated = GetTokenInformation(out[0], TokenElevation, buf, 4, len)
      ? buf.readUInt32LE(0) !== 0
      : false;
    CloseHandle(out[0]);
  } catch {
    selfElevated = false;
  }
  return selfElevated;
}

/**
 * Whether Windows will refuse to let us touch this window.
 *
 * User Interface Privilege Isolation blocks a normal-integrity process from
 * manipulating a higher-integrity window at all — SetWindowPos simply fails and
 * reports nothing useful. Knowing this in advance turns a silent no-op into an
 * explanation the user can act on.
 */
function isElevationBlocked(hwnd) {
  if (isSelfElevated()) return false;   // elevated: nothing is above us
  const elevated = isProcessElevated(getProcessId(hwnd));
  return elevated === true;
}

function isCloaked(hwnd) {
  const buf = Buffer.alloc(4);
  if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, buf, 4) !== 0) return false;
  return buf.readUInt32LE(0) !== 0;
}

/**
 * The rect a user actually sees. GetWindowRect includes the invisible resize
 * border Windows adds (usually ~7px per side), so tiling with it leaves gaps.
 */
function getFrameBounds(hwnd) {
  const buf = Buffer.alloc(16);
  if (DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, buf, 16) === 0) {
    const r = {
      left: buf.readInt32LE(0), top: buf.readInt32LE(4),
      right: buf.readInt32LE(8), bottom: buf.readInt32LE(12),
    };
    if (r.right > r.left && r.bottom > r.top) return rectToBox(r);
  }
  const rr = {};
  if (!GetWindowRect(hwnd, rr)) return null;
  return rectToBox(rr);
}

function getWindowRect(hwnd) {
  const rr = {};
  if (!GetWindowRect(hwnd, rr)) return null;
  return rectToBox(rr);
}

/**
 * Difference between the true window rect and its visible frame, per edge.
 * Adding this to a target box makes the visible window land exactly there.
 */
function getFrameInsets(hwnd) {
  const outer = getWindowRect(hwnd);
  const visible = getFrameBounds(hwnd);
  if (!outer || !visible) return { left: 0, top: 0, right: 0, bottom: 0 };
  return {
    left: visible.x - outer.x,
    top: visible.y - outer.y,
    right: (outer.x + outer.w) - (visible.x + visible.w),
    bottom: (outer.y + outer.h) - (visible.y + visible.h),
  };
}

/**
 * @param {object} opts
 *   otherDesktops  keep windows sitting on another virtual desktop, which are
 *                  cloaked and so excluded by default
 */
function isManageableWindow(hwnd, { otherDesktops = false } = {}) {
  if (!IsWindowVisible(hwnd)) return false;
  const ex = Number(GetWindowLongPtrW(hwnd, GWL_EXSTYLE));
  const style = Number(GetWindowLongPtrW(hwnd, GWL_STYLE));
  if (style & WS_CHILD) return false;
  if (ex & WS_EX_TOOLWINDOW) return false;
  if (GetWindow(hwnd, GW_OWNER)) return false;   // dialogs, popups
  if (isCloaked(hwnd)) {
    // Windows on another virtual desktop are cloaked exactly like suspended UWP
    // apps and shell surfaces. What separates them is desktop membership: a
    // real window belongs to some desktop, while the others belong to none and
    // report the null guid.
    if (!otherDesktops) return false;
    if (!require('./desktops').windowDesktopId(hwnd)) return false;
  }
  if (SHELL_CLASSES.has(getClassName(hwnd))) return false;
  if (!getWindowTitle(hwnd).trim()) return false;
  const b = getFrameBounds(hwnd);
  return !!b && b.w > 40 && b.h > 40;
}

/** Every real, user-facing top-level window, front-most first. */
function listWindows({ all = false, otherDesktops = false } = {}) {
  const found = [];
  const cb = koffi.register((hwnd) => {
    try {
      if (all || isManageableWindow(hwnd, { otherDesktops })) found.push(describeWindow(hwnd));
    } catch { /* window died mid-enumeration */ }
    return true;
  }, koffi.pointer(WNDENUMPROC));
  try {
    EnumWindows(cb, 0);
  } finally {
    koffi.unregister(cb);
  }
  return found;
}

function describeWindow(hwnd) {
  const pid = getProcessId(hwnd);
  const exePath = getProcessPath(pid);
  return {
    id: hwndId(hwnd),
    handle: hwnd,
    title: getWindowTitle(hwnd),
    className: getClassName(hwnd),
    pid,
    exePath,
    process: exePath ? exePath.split('\\').pop() : null,
    bounds: getFrameBounds(hwnd),
    outerBounds: getWindowRect(hwnd),
    cloaked: isCloaked(hwnd),
    maximized: !!IsZoomed(hwnd),
    minimized: !!IsIconic(hwnd),
    monitorIndex: monitorIndexForWindow(hwnd),
  };
}

/* ------------------------------------------------------------- monitors */

let monitorCache = null;

function listMonitors({ refresh = false } = {}) {
  if (monitorCache && !refresh) return monitorCache;

  const handles = [];
  const cb = koffi.register((hMonitor) => {
    handles.push(hMonitor);
    return true;
  }, koffi.pointer(MONITORENUMPROC));
  try {
    EnumDisplayMonitors(null, null, cb, 0);
  } finally {
    koffi.unregister(cb);
  }

  const monitors = handles.map((h) => {
    const mi = { cbSize: koffi.sizeof(MONITORINFOEX) };
    GetMonitorInfoW(h, mi);
    return {
      device: decodeW(mi.szDevice, 32),
      primary: (mi.dwFlags & 1) === 1,
      bounds: rectToBox(mi.rcMonitor),
      workArea: rectToBox(mi.rcWork), // excludes the taskbar
    };
  });
  // Primary first, then left-to-right: gives setups a stable monitor index.
  monitors.sort((a, b) => (Number(b.primary) - Number(a.primary)) || (a.bounds.x - b.bounds.x));
  monitors.forEach((m, i) => { m.index = i; });
  monitorCache = monitors;
  return monitors;
}

function invalidateMonitors() {
  monitorCache = null;
}

const DISPLAY_DEVICE_ATTACHED_TO_DESKTOP = 0x00000001;
const EDD_GET_DEVICE_INTERFACE_NAME = 0x00000001;

function newDisplayDevice() {
  return { cb: koffi.sizeof(DISPLAY_DEVICEW) };
}

/**
 * Walks adapters (`\\.\DISPLAY1`) and the physical monitor attached to each.
 *
 * The monitor's DeviceID, requested with EDD_GET_DEVICE_INTERFACE_NAME, looks
 * like `\\?\DISPLAY#CMN1621#4&2f618693&0&UID8388688#{guid}`. That middle part
 * is the PnP hardware id plus connector UID, which is what gives a monitor an
 * identity that survives being unplugged — unlike `\\.\DISPLAYn`, which
 * Windows reassigns by position.
 */
function listDisplayDevices() {
  const out = [];
  for (let i = 0; ; i++) {
    const adapter = newDisplayDevice();
    if (!EnumDisplayDevicesW(null, i, adapter, 0)) break;

    const deviceName = decodeWArray(adapter.DeviceName);      // \\.\DISPLAY1
    const attached = (adapter.StateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) !== 0;
    if (!attached) continue;

    const mon = newDisplayDevice();
    const hasMonitor = EnumDisplayDevicesW(deviceName, 0, mon, EDD_GET_DEVICE_INTERFACE_NAME);

    out.push({
      device: deviceName,
      adapterString: decodeWArray(adapter.DeviceString),
      monitorString: hasMonitor ? decodeWArray(mon.DeviceString) : null,
      monitorDeviceId: hasMonitor ? decodeWArray(mon.DeviceID) : null,
    });
  }
  return out;
}

function monitorIndexForWindow(hwnd) {
  const h = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
  if (!h) return 0;
  const mi = { cbSize: koffi.sizeof(MONITORINFOEX) };
  if (!GetMonitorInfoW(h, mi)) return 0;
  const box = rectToBox(mi.rcMonitor);
  const hit = listMonitors().findIndex((m) => m.bounds.x === box.x && m.bounds.y === box.y);
  return hit < 0 ? 0 : hit;
}

/* --------------------------------------------------------- manipulation */

function restore(hwnd) {
  if (IsIconic(hwnd) || IsZoomed(hwnd)) ShowWindow(hwnd, SW_RESTORE);
}

/**
 * Move/resize so the visible frame occupies `box` (physical pixels).
 * Un-maximizes first: SetWindowPos on a maximized window is ignored.
 */
function moveWindow(hwnd, box, { activate = false } = {}) {
  if (!IsWindow(hwnd)) return false;
  restore(hwnd);
  const ins = getFrameInsets(hwnd);
  const x = Math.round(box.x - ins.left);
  const y = Math.round(box.y - ins.top);
  const w = Math.round(box.w + ins.left + ins.right);
  const h = Math.round(box.h + ins.top + ins.bottom);
  let flags = SWP_NOZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW;
  if (!activate) flags |= SWP_NOACTIVATE;
  return !!SetWindowPos(hwnd, 0, x, y, w, h, flags);
}

function setWindowState(hwnd, state) {
  if (!IsWindow(hwnd)) return false;
  switch (state) {
    case 'maximized': return !!ShowWindow(hwnd, SW_MAXIMIZE);
    case 'minimized': return !!ShowWindow(hwnd, SW_MINIMIZE);
    case 'hidden':    return !!ShowWindow(hwnd, SW_HIDE);
    default:          return !!ShowWindow(hwnd, SW_RESTORE);
  }
}

function focusWindow(hwnd) {
  if (!IsWindow(hwnd)) return false;
  restore(hwnd);
  BringWindowToTop(hwnd);
  return !!SetForegroundWindow(hwnd);
}

function closeWindow(hwnd) {
  return !!PostMessageW(hwnd, WM_CLOSE, 0, 0);
}

function windowStillExists(hwnd) {
  return !!IsWindow(hwnd);
}

module.exports = {
  listWindows, listMonitors, invalidateMonitors, listDisplayDevices, describeWindow, hwndId,
  moveWindow, setWindowState, focusWindow, closeWindow, restore,
  getFrameBounds, getWindowRect, getWindowTitle, getClassName,
  getProcessId, getProcessPath, monitorIndexForWindow, isCloaked,
  windowStillExists, isManageableWindow,
  isProcessElevated, isSelfElevated, isElevationBlocked,
};
