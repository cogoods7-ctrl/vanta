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
  openProject: () => ipcRenderer.invoke('project:open'),
  pickExportPath: (name) => ipcRenderer.invoke('export:pick', name),
  exportProject: (project, opts) => ipcRenderer.invoke('export:start', project, opts),
  reveal: (p) => ipcRenderer.send('reveal', p),
  aiModels: () => ipcRenderer.invoke('ai:models'),
  pcm: (path, start, duration) => ipcRenderer.invoke('media:pcm', path, start, duration),
  detectSilence: (asset, opts) => ipcRenderer.invoke('ai:silence', asset, opts),
  grabFrames: (asset, times, width) => ipcRenderer.invoke('media:frames', asset, times, width),
  chat: (req) => ipcRenderer.invoke('ai:chat', req),
  findHighlights: (text, seconds) => ipcRenderer.invoke('ai:highlights', text, seconds),
  cleanCaptions: (lines) => ipcRenderer.invoke('ai:clean', lines),
  indexScenes: (asset) => ipcRenderer.invoke('ai:scenes:index', asset),
  searchScenes: (query, assets) => ipcRenderer.invoke('ai:scenes:search', query, assets)
}

contextBridge.exposeInMainWorld('vanta', api)
