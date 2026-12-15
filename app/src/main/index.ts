import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BrowserWindow, Menu, ShareMenu, app, dialog, ipcMain, protocol, shell, systemPreferences, type MenuItemConstructorOptions } from 'electron'
import { type Asset, type AudioFx, type Project, migrateProject } from '@shared/model'
import type { ExportOptions, RecentProject } from '@shared/ipc'
import { FORMAT_INFO, buildRenderPlan, escPath } from '@shared/render'
import { audioFxFilters } from '@shared/grade'
import { availableEncoders, executeRenderPlan, grabFrames, pickVideoEncoder, detectSilence, pcm16k, previewAudioFx, reverseMedia, stabilizeMedia } from './ffmpeg'
import { JobManager } from './jobs'
import { handleMediaProtocol, importMedia, prepareAsset, mediaSchemePrivileges, cacheRoot } from './media'
import { APP_SCHEME, appSchemePrivileges, handleAppProtocol } from './appProtocol'
import { handleModelProtocol, hfDownloaded, modelSchemePrivileges } from './models'
import { setupAutoUpdate } from './updater'
import { beginMatte, endMatte, rawFrames, writeMatte } from './matte'

const here = path.dirname(fileURLToPath(import.meta.url))
protocol.registerSchemesAsPrivileged([appSchemePrivileges(), mediaSchemePrivileges(), modelSchemePrivileges()])
// Multi-threaded WebAssembly for the on-device AI models (Whisper, CLIP) needs SharedArrayBuffer.
app.commandLine.appendSwitch('enable-features', 'SharedArrayBuffer')

let win: BrowserWindow | null = null
const jobs = new JobManager()

export const resourcesDir = (): string =>
  app.isPackaged ? path.join(process.resourcesPath, 'resources') : path.join(here, '../../resources')

function send(channel: string, ...args: unknown[]): void {
  win?.webContents.send(channel, ...args)
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 680,
    backgroundColor: '#07080b',
    title: 'Vanta',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 14 },
    show: false,
    webPreferences: {
      preload: path.join(here, '../preload/index.cjs'),
      sandbox: false,
      contextIsolation: true,
      backgroundThrottling: false
    }
  })
  win.once('ready-to-show', () => win?.show())
  win.webContents.once('did-finish-load', () => {
    if (pendingOpen) send('open-path', pendingOpen)
    pendingOpen = null
  })
  // The renderer blocks unload when there are unsaved changes; ask the user here.
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win!, {
      type: 'question',
      buttons: ['Discard changes', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: 'You have unsaved changes',
      detail: 'Close Vanta without saving?'
    })
    if (choice === 0) e.preventDefault()
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadURL(`${APP_SCHEME}://app/index.html`)
  win.on('closed', () => (win = null))
}

function buildMenu(): void {
  const cmd = (command: string) => () => send('menu', command)
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: cmd('new') },
        { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: cmd('open') },
        ...(process.platform === 'darwin' ? [{ label: 'Open Recent', role: 'recentDocuments' as const, submenu: [{ label: 'Clear Menu', role: 'clearRecentDocuments' as const }] }] : []),
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: cmd('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: cmd('saveAs') },
        { type: 'separator' },
        { label: 'Import Media…', accelerator: 'CmdOrCtrl+I', click: cmd('import') },
        { label: 'Export Video…', accelerator: 'CmdOrCtrl+E', click: cmd('export') },
        { type: 'separator' },
        { role: process.platform === 'darwin' ? 'close' : 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: cmd('undo') },
        { label: 'Redo', accelerator: 'CmdOrCtrl+Shift+Z', click: cmd('redo') },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { label: 'Full-screen Preview', accelerator: 'CmdOrCtrl+Shift+F', click: cmd('fullscreenPreview') },
        { label: 'Safe Zones', accelerator: 'CmdOrCtrl+Shift+G', click: cmd('safeZones') },
        { label: 'Keyboard Shortcuts…', accelerator: 'CmdOrCtrl+/', click: cmd('shortcuts') },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

const rnnModel = (): string | null => path.join(resourcesDir(), 'rnnoise', 'speech.rnnn')
const autosaveFile = (projectId: string): string => path.join(app.getPath('userData'), 'autosave', `${projectId.replace(/\W/g, '')}.json`)
const recentFile = (): string => path.join(app.getPath('userData'), 'recent.json')

async function readRecent(): Promise<RecentProject[]> {
  const list = JSON.parse(await fs.readFile(recentFile(), 'utf8').catch(() => '[]')) as RecentProject[]
  const alive = await Promise.all(list.map((r) => fs.stat(r.path).then(() => true, () => false)))
  return list.filter((_, i) => alive[i])
}

async function addRecent(file: string, name: string): Promise<void> {
  const list = (await readRecent()).filter((r) => r.path !== file)
  list.unshift({ path: file, name, openedAt: Date.now() })
  await fs.writeFile(recentFile(), JSON.stringify(list.slice(0, 12)))
  app.addRecentDocument(file)
}

// Projects opened from Finder or the Dock's recent list.
let pendingOpen: string | null = null
app.on('open-file', (e, file) => {
  e.preventDefault()
  if (win) send('open-path', file)
  else pendingOpen = file
})

function registerIpc(): void {
  const update = (id: string, patch: Partial<Asset>): void => send('asset:update', id, patch)
  jobs.on('update', (j) => send('job', j))

  ipcMain.handle('media:pick', async () => {
    const r = await dialog.showOpenDialog(win!, {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Media', extensions: ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'mp3', 'm4a', 'wav', 'aac', 'flac', 'ogg', 'png', 'jpg', 'jpeg', 'webp', 'gif'] }]
    })
    return r.canceled ? [] : r.filePaths
  })
  ipcMain.handle('media:import', (_e, paths: string[]) => importMedia(paths))
  ipcMain.on('media:prepare', (_e, asset: Asset) => prepareAsset(asset, jobs, update))
  ipcMain.on('job:cancel', (_e, id: string) => jobs.cancel(id))
  ipcMain.on('app:version', (e) => (e.returnValue = app.getVersion()))
  ipcMain.on('reveal', (_e, p: string) => shell.showItemInFolder(p))

  ipcMain.handle('project:save', async (_e, project: Project, file: string | null, saveAs: boolean) => {
    let target = file
    if (!target || saveAs) {
      const r = await dialog.showSaveDialog(win!, { defaultPath: `${project.name}.vanta`, filters: [{ name: 'Vanta Project', extensions: ['vanta'] }] })
      if (r.canceled || !r.filePath) return null
      target = r.filePath
    }
    // Analysis results (waveforms, scene embeddings) are cached separately; keep project files small.
    const slim: Project = { ...project, assets: project.assets.map((a) => ({ ...a, waveform: undefined, scenes: undefined })) }
    await fs.writeFile(target, JSON.stringify(slim))
    await addRecent(target, project.name)
    await fs.rm(autosaveFile(project.id), { force: true }).catch(() => undefined)
    return target
  })
  ipcMain.handle('project:open', async (_e, given?: string) => {
    let file = given
    if (!file) {
      const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'Vanta Project', extensions: ['vanta'] }] })
      if (r.canceled || !r.filePaths[0]) return null
      file = r.filePaths[0]
    }
    try {
      const project = migrateProject(JSON.parse(await fs.readFile(file, 'utf8')) as Project)
      await addRecent(file, project.name)
      return { project, path: file }
    } catch {
      await dialog.showMessageBox(win!, { type: 'error', message: 'Could not open that project', detail: file })
      return null
    }
  })
  ipcMain.handle('project:recent', () => readRecent())

  // Autosave: a copy of the open project every few seconds while it has unsaved changes.
  ipcMain.handle('autosave:write', async (_e, project: Project, projectPath: string | null) => {
    await fs.mkdir(path.dirname(autosaveFile(project.id)), { recursive: true })
    const slim: Project = { ...project, assets: project.assets.map((a) => ({ ...a, waveform: undefined, scenes: undefined })) }
    await fs.writeFile(autosaveFile(project.id), JSON.stringify({ savedAt: Date.now(), path: projectPath, project: slim }))
  })
  ipcMain.handle('autosave:recoverable', async () => {
    const dir = path.join(app.getPath('userData'), 'autosave')
    const files = await fs.readdir(dir).catch(() => [] as string[])
    let best: { project: Project; savedAt: number; path: string | null } | null = null
    for (const f of files) {
      try {
        const j = JSON.parse(await fs.readFile(path.join(dir, f), 'utf8'))
        if (!best || j.savedAt > best.savedAt) best = { project: migrateProject(j.project), savedAt: j.savedAt, path: j.path ?? null }
      } catch {
        /* ignore broken files */
      }
    }
    return best
  })
  ipcMain.handle('autosave:clear', (_e, projectId: string) => fs.rm(autosaveFile(projectId), { force: true }).catch(() => undefined))

  ipcMain.handle('fs:exists', (_e, paths: string[]) => Promise.all(paths.map((p) => fs.stat(p).then(() => true, () => false))))
  ipcMain.handle('media:relink', async (_e, missing: { id: string; name: string }[]) => {
    const first = missing[0]
    if (!first) return {}
    const r = await dialog.showOpenDialog(win!, { title: `Locate “${first.name}”`, properties: ['openFile'], message: `Find “${first.name}”. Other missing files in the same folder are found automatically.` })
    if (r.canceled || !r.filePaths[0]) return {}
    const out: Record<string, string> = { [first.id]: r.filePaths[0] }
    const dir = path.dirname(r.filePaths[0])
    const names = new Set(await fs.readdir(dir).catch(() => [] as string[]))
    for (const m of missing.slice(1)) if (names.has(m.name)) out[m.id] = path.join(dir, m.name)
    return out
  })
  ipcMain.handle('file:saveText', async (_e, name: string, ext: string, content: string) => {
    const r = await dialog.showSaveDialog(win!, { defaultPath: path.join(app.getPath('documents'), `${name}.${ext}`), filters: [{ name: ext.toUpperCase(), extensions: [ext] }] })
    if (r.canceled || !r.filePath) return null
    await fs.writeFile(r.filePath, content)
    return r.filePath
  })
  ipcMain.handle('lut:pick', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: '3D LUT', extensions: ['cube'] }] })
    if (r.canceled || !r.filePaths[0]) return null
    const text = await fs.readFile(r.filePaths[0], 'utf8')
    return { path: r.filePaths[0], name: path.basename(r.filePaths[0], '.cube'), text }
  })
  ipcMain.handle('lut:read', (_e, p: string) => (p.toLowerCase().endsWith('.cube') ? fs.readFile(p, 'utf8').catch(() => null) : null))

  ipcMain.handle('media:derive', async (_e, asset: Asset, kind: 'reverse' | 'stabilize', inPt: number, outPt: number) => {
    const dir = path.join(cacheRoot(), 'derived')
    await fs.mkdir(dir, { recursive: true })
    const base = path.basename(asset.path).replace(/\.[^.]+$/, '')
    const out = path.join(dir, `${base}-${kind === 'reverse' ? 'reversed' : 'stabilised'}-${Math.round(inPt * 10)}-${Math.round(outPt * 10)}.mp4`)
    const title = `${kind === 'reverse' ? 'Reversing' : 'Stabilising'} · ${asset.name}`
    const { promise } = jobs.add(kind, title, async ({ signal, progress }) => {
      const exists = await fs.stat(out).then((st) => st.size > 0).catch(() => false)
      if (!exists) {
        const work = path.join(os.tmpdir(), `vanta-${kind}-${Date.now()}`)
        const onProgress = (s: number): void => progress(Math.min(0.99, s / Math.max(0.1, outPt - inPt)))
        if (kind === 'reverse') await reverseMedia(asset, inPt, outPt, out, work, { signal, onProgress })
        else await stabilizeMedia(asset, inPt, outPt, out, work, { signal, onProgress })
      }
      const [a] = await importMedia([out])
      if (!a) throw new Error('Could not read the result')
      return { ...a, name: `${asset.name} (${kind === 'reverse' ? 'reversed' : 'stabilised'})`, derivedFrom: { assetId: asset.id, kind, in: inPt, out: outPt } }
    })
    return promise.catch(() => null)
  })
  ipcMain.handle('audio:preview', async (_e, asset: Asset, start: number, duration: number, fx: AudioFx) => {
    const out = path.join(os.tmpdir(), `vanta-listen-${Date.now()}.m4a`)
    await previewAudioFx(asset.path, start, duration, audioFxFilters(fx, rnnModel(), escPath), out)
    return out
  })
  ipcMain.handle('recording:save', async (_e, data: Uint8Array, ext: string) => {
    const dir = path.join(app.getPath('documents'), 'Vanta Recordings')
    await fs.mkdir(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
    const file = path.join(dir, `Voiceover ${stamp}.${ext.replace(/\W/g, '') || 'webm'}`)
    await fs.writeFile(file, Buffer.from(data))
    return file
  })
  ipcMain.handle('mic:access', async () => {
    if (process.platform !== 'darwin') return true
    if (systemPreferences.getMediaAccessStatus('microphone') === 'granted') return true
    return systemPreferences.askForMediaAccess('microphone')
  })
  ipcMain.on('share', (_e, file: string) => {
    if (process.platform !== 'darwin' || !win) {
      shell.showItemInFolder(file)
      return
    }
    new ShareMenu({ filePaths: [file] }).popup({ window: win })
  })
  ipcMain.on('window:title', (_e, title: string, edited: boolean) => {
    if (!win) return
    win.setTitle(title)
    if (process.platform === 'darwin') win.setDocumentEdited(edited)
  })

  ipcMain.handle('export:pick', async (_e, name: string, ext = 'mp4') => {
    const r = await dialog.showSaveDialog(win!, {
      defaultPath: path.join(app.getPath(ext === 'm4a' || ext === 'wav' ? 'music' : ext === 'png' || ext === 'gif' ? 'pictures' : 'videos'), `${name}.${ext}`),
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }]
    })
    return r.canceled ? null : r.filePath
  })
  ipcMain.handle('export:start', async (_e, project: Project, opts: ExportOptions) => {
    const encoder = await pickVideoEncoder()
    const encoders = await availableEncoders()
    const hevc = process.platform === 'darwin' && encoders.includes('hevc_videotoolbox') ? 'hevc_videotoolbox' : 'libx265'
    const bitrate = { high: 16, standard: 10, small: 5 }[opts.quality] * (project.settings.width * project.settings.height > 2.5e6 ? 2.5 : 1) * (project.settings.fps > 30 ? 1.5 : 1)
    const crf = { high: 18, standard: 21, small: 26 }[opts.quality]
    const workDir = path.join(os.tmpdir(), `vanta-export-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`)
    await fs.mkdir(workDir, { recursive: true })
    // Pictures the editor drew (text, shapes, masks) go next to the render files.
    const overlays: Record<string, { path: string; width: number; height: number }> = {}
    for (const [id, o] of Object.entries(opts.overlays)) {
      const file = path.join(workDir, `ov_${id.replace(/\W/g, '')}.png`)
      await fs.writeFile(file, Buffer.from(o.png))
      overlays[id] = { path: file, width: o.width, height: o.height }
    }
    const masks: Record<string, string> = {}
    for (const [id, png] of Object.entries(opts.masks)) {
      const file = path.join(workDir, `mask_${id.replace(/\W/g, '')}.png`)
      await fs.writeFile(file, Buffer.from(png))
      masks[id] = file
    }
    const plan = buildRenderPlan(
      project,
      { videoEncoder: encoder, hevcEncoder: hevc, bitrateMbps: Math.round(bitrate), crf, audioBitrateK: 192 },
      { format: opts.format, range: opts.range, overlays, masks, rnnModel: rnnModel(), loudness: project.audio?.loudness ?? null, gif: opts.gif },
      { workDir, fontsDir: path.join(resourcesDir(), 'fonts'), output: opts.output }
    )
    const label = opts.title ?? `Exporting ${path.basename(opts.output)}`
    const { id, promise } = jobs.add('export', label, async ({ signal, progress }) => {
      try {
        await executeRenderPlan(plan, { signal, onProgress: (p) => progress(p.progress, p.phase === 'finalize' ? 'Finishing…' : undefined) })
      } finally {
        await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined)
      }
    })
    promise.then(() => send('export:done', opts.output, FORMAT_INFO[opts.format].ext)).catch(() => undefined)
    return id
  })

  ipcMain.handle('ai:silence', (_e, asset: Asset, o: { noiseDb: number; minDuration: number }) => {
    const { promise } = jobs.add<[number, number][]>('silence', `Finding silences · ${asset.name}`, ({ signal }) =>
      detectSilence(asset.path, o.noiseDb, o.minDuration, signal)
    )
    return promise
  })
  // Audio window for speech recognition: 16 kHz mono float32, [start, start+duration) in source time.
  ipcMain.handle('media:pcm', (_e, file: string, start: number, duration: number) => pcm16k(file, undefined, start, duration))
  ipcMain.handle('media:frames', (_e, asset: Asset, times: number[], width: number) => grabFrames(asset.proxyPath ?? asset.path, times, width))
  ipcMain.handle('media:raw', (_e, asset: Asset, start: number, duration: number, fps: number, width: number, height: number) =>
    rawFrames(asset.proxyPath && asset.proxyStatus === 'ready' ? asset.proxyPath : asset.path, start, duration, fps, width, height)
  )
  ipcMain.handle('matte:begin', (_e, assetId: string, width: number, height: number, fps: number) =>
    /^[\w-]+$/.test(assetId) ? beginMatte(path.join(cacheRoot(), assetId), width, height, fps) : Promise.reject(new Error('Bad asset id'))
  )
  ipcMain.handle('nest:path', async () => {
    const dir = path.join(cacheRoot(), 'nests')
    await fs.mkdir(dir, { recursive: true })
    return path.join(dir, `nest-${Date.now().toString(36)}.mp4`)
  })
  ipcMain.handle('matte:write', (_e, id: string, frames: Uint8Array) => writeMatte(id, frames))
  ipcMain.handle('matte:end', (_e, id: string, cancel: boolean) => endMatte(id, cancel))

  // Small per-asset JSON caches (scene embeddings) that are too big to keep in the project file.
  const cacheFile = (assetId: string, name: string): string | null =>
    /^[\w-]+$/.test(assetId) && /^[\w-]+$/.test(name) ? path.join(cacheRoot(), assetId, `${name}.json`) : null
  ipcMain.handle('cache:get', async (_e, assetId: string, name: string) => {
    const f = cacheFile(assetId, name)
    return f ? JSON.parse(await fs.readFile(f, 'utf8').catch(() => 'null')) : null
  })
  ipcMain.handle('cache:set', async (_e, assetId: string, name: string, value: unknown) => {
    const f = cacheFile(assetId, name)
    if (!f) return
    await fs.mkdir(path.dirname(f), { recursive: true })
    await fs.writeFile(f, JSON.stringify(value))
  })
  ipcMain.handle('models:downloaded', (_e, repo: string, files: string[]) => hfDownloaded(repo, files))
}

app.whenReady().then(async () => {
  await fs.mkdir(cacheRoot(), { recursive: true })
  handleAppProtocol(path.join(here, '../renderer'))
  handleMediaProtocol()
  handleModelProtocol()
  registerIpc()
  buildMenu()
  createWindow()
  setupAutoUpdate()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
