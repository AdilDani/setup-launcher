'use strict';
const { contextBridge, ipcRenderer, clipboard } = require('electron');

/** Unwraps the {ok,data,error} envelope so the renderer can just await values. */
async function call(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res || !res.ok) throw new Error((res && res.error) || 'Unknown error');
  return res.data;
}

contextBridge.exposeInMainWorld('api', {
  list: () => call('setups:list'),
  read: (id) => call('setups:read', id),
  readRaw: (id) => call('setups:readRaw', id),
  saveRaw: (id, text) => call('setups:saveRaw', id, text),
  create: (doc) => call('setups:create', doc),
  createDraft: (name, prompt) => call('setups:createDraft', name, prompt),
  applyReply: (id, text, dryRun) => call('setups:applyReply', id, text, dryRun),
  schema: () => call('system:schema'),
  remove: (id) => call('setups:delete', id),
  rename: (id, name) => call('setups:rename', id, name),
  setStepEnabled: (id, index, enabled) => call('setups:setStepEnabled', id, index, enabled),
  validate: (id) => call('setups:validate', id),
  run: (id) => call('setups:run', id),
  cancelRun: () => call('setups:cancel'),

  revert: (id) => call('setups:revert', id),
  backupInfo: (id) => call('setups:backupInfo', id),

  setHotkey: (id, accelerator) => call('setups:setHotkey', id, accelerator),
  hotkeyStatus: () => call('system:hotkeyStatus'),

  captureWindows: () => call('capture:windows'),
  captureCreate: (opts) => call('capture:create', opts),

  displays: () => call('displays:list'),
  knownDisplays: () => call('displays:known'),
  renameDisplay: (key, name) => call('displays:rename', key, name),
  setRequires: (id, requires) => call('setups:setRequires', id, requires),

  monitors: () => call('system:monitors'),
  presets: () => call('system:presets'),
  knownApps: () => call('system:knownApps'),
  resolveApp: (name) => call('system:resolveApp', name),

  getConfig: () => call('config:get'),
  setConfig: (patch) => call('config:set', patch),
  setStartup: (id, delay) => call('startup:set', id, delay),

  createDesktopShortcut: (id, name) => call('shortcut:createDesktop', id, name),
  removeDesktopShortcut: (name) => call('shortcut:removeDesktop', name),
  hasDesktopShortcut: (name) => call('shortcut:existsDesktop', name),

  openFolder: () => call('shell:openFolder'),
  openFile: (id) => call('shell:openFile', id),
  openExternal: (url) => call('shell:openExternal', url),

  copy: (text) => clipboard.writeText(text),
  paste: () => clipboard.readText(),

  onRunEvent: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('run:event', listener);
    return () => ipcRenderer.removeListener('run:event', listener);
  },
});
