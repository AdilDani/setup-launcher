'use strict';
/**
 * Preload for the run-progress window only.
 *
 * Kept separate from preload.js because that one exposes the whole management
 * API — reading, writing and deleting setups. The progress window is a status
 * display with one button, so it gets exactly three channels and nothing else.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('progress', {
  onInit: (cb) => ipcRenderer.on('progress:init', (_e, info) => cb(info)),
  onEvent: (cb) => ipcRenderer.on('progress:event', (_e, payload) => cb(payload)),
  cancel: () => ipcRenderer.send('progress:cancel'),
  close: () => ipcRenderer.send('progress:close'),
});
