import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { VantaApi } from '../shared/ipc'

const on = <A extends unknown[]>(channel: string, cb: (...a: A) => void): (() => void) => {
  const h = (_e: IpcRendererEvent, ...a: unknown[]): void => cb(...(a as A))
  ipcRenderer.on(channel, h)
  return () => ipcRenderer.removeListener(channel, h)
}

const api: VantaApi = {
  platform: process.platform,
  version: ipcRenderer.sendSync('app:version') as string,
  mediaUrl: (p) => `vanta-media://local${p.split('/').map(encodeURIComponent).join('/').replace(/^%2F/, '')}`,
  pathForFile: (f) => webUtils.getPathForFile(f),
  pickMedia: () => ipcRenderer.invoke('media:pick'),
  importMedia: (paths) => ipcRenderer.invoke('media:import', paths),
  prepareAsset: (asset) => ipcRenderer.send('media:prepare', asset),
  onAssetUpdate: (cb) => on('asset:update', cb),
  onJob: (cb) => on('job', cb),
  cancelJob: (id) => ipcRenderer.send('job:cancel', id),
  onMenu: (cb) => on('menu', cb),
  saveProject: (project, path, saveAs) => ipcRenderer.invoke('project:save', project, path, !!saveAs),
  openProject: (path) => ipcRenderer.invoke('project:open', path),
  recentProjects: () => ipcRenderer.invoke('project:recent'),
  onOpenPath: (cb) => on('open-path', cb),
  autosave: (project, path) => ipcRenderer.invoke('autosave:write', project, path),
  recoverable: () => ipcRenderer.invoke('autosave:recoverable'),
  clearAutosave: (id) => ipcRenderer.invoke('autosave:clear', id),
  pickExportPath: (name, ext) => ipcRenderer.invoke('export:pick', name, ext),
  exportProject: (project, opts) => ipcRenderer.invoke('export:start', project, opts),
  reveal: (p) => ipcRenderer.send('reveal', p),
  share: (p) => ipcRenderer.send('share', p),
  exists: (paths) => ipcRenderer.invoke('fs:exists', paths),
  relink: (missing) => ipcRenderer.invoke('media:relink', missing),
  saveText: (name, ext, content) => ipcRenderer.invoke('file:saveText', name, ext, content),
  pickLut: () => ipcRenderer.invoke('lut:pick'),
  readLut: (p) => ipcRenderer.invoke('lut:read', p),
  deriveMedia: (asset, kind, inPt, outPt) => ipcRenderer.invoke('media:derive', asset, kind, inPt, outPt),
  previewAudio: (asset, start, duration, fx) => ipcRenderer.invoke('audio:preview', asset, start, duration, fx),
  saveRecording: (data, ext) => ipcRenderer.invoke('recording:save', data, ext),
  micAccess: () => ipcRenderer.invoke('mic:access'),
  setWindowTitle: (title, edited) => ipcRenderer.send('window:title', title, edited),
  cacheGet: (assetId, name) => ipcRenderer.invoke('cache:get', assetId, name),
  cacheSet: (assetId, name, value) => ipcRenderer.invoke('cache:set', assetId, name, value),
  modelDownloaded: (repo, files) => ipcRenderer.invoke('models:downloaded', repo, files),
  pcm: (path, start, duration) => ipcRenderer.invoke('media:pcm', path, start, duration),
  detectSilence: (asset, opts) => ipcRenderer.invoke('ai:silence', asset, opts),
  grabFrames: (asset, times, width) => ipcRenderer.invoke('media:frames', asset, times, width),
  rawFrames: (asset, start, duration, fps, width, height) => ipcRenderer.invoke('media:raw', asset, start, duration, fps, width, height),
  matteBegin: (assetId, width, height, fps) => ipcRenderer.invoke('matte:begin', assetId, width, height, fps),
  matteWrite: (id, frames) => ipcRenderer.invoke('matte:write', id, frames),
  nestPath: () => ipcRenderer.invoke('nest:path'),
  matteEnd: (id, cancel) => ipcRenderer.invoke('matte:end', id, !!cancel),
}

contextBridge.exposeInMainWorld('vanta', api)
