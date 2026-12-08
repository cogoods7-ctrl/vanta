import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BrowserWindow, Menu, app, dialog, ipcMain, protocol, shell, type MenuItemConstructorOptions } from 'electron'
import type { Asset, Project } from '@shared/model'
import type { ExportOptions } from '@shared/ipc'
import { buildRenderPlan } from '@shared/render'
import { executeRenderPlan, grabFrames, pickVideoEncoder, detectSilence, pcm16k } from './ffmpeg'
import { JobManager } from './jobs'
import { handleMediaProtocol, importMedia, prepareAsset, mediaSchemePrivileges, cacheRoot } from './media'
import { APP_SCHEME, appSchemePrivileges, handleAppProtocol } from './appProtocol'
import { handleModelProtocol, hfDownloaded, modelSchemePrivileges } from './models'
import { setupAutoUpdate } from './updater'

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
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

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
    return target
  })
  ipcMain.handle('project:open', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'Vanta Project', extensions: ['vanta'] }] })
    if (r.canceled || !r.filePaths[0]) return null
    const project = JSON.parse(await fs.readFile(r.filePaths[0], 'utf8')) as Project
    return { project, path: r.filePaths[0] }
  })

  ipcMain.handle('export:pick', async (_e, name: string) => {
    const r = await dialog.showSaveDialog(win!, {
      defaultPath: path.join(app.getPath('videos'), `${name}.mp4`),
      filters: [{ name: 'MP4 video', extensions: ['mp4'] }]
    })
    return r.canceled ? null : r.filePath
  })
  ipcMain.handle('export:start', async (_e, project: Project, opts: ExportOptions) => {
    const encoder = await pickVideoEncoder()
    const bitrate = { high: 16, standard: 10, small: 5 }[opts.quality]
    const crf = { high: 18, standard: 21, small: 26 }[opts.quality]
    const workDir = path.join(os.tmpdir(), `vanta-export-${Date.now()}`)
    const plan = buildRenderPlan(
      project,
      { videoEncoder: encoder, bitrateMbps: bitrate, crf, audioBitrateK: 192 },
      { workDir, fontsDir: path.join(resourcesDir(), 'fonts'), output: opts.output }
    )
    const { id, promise } = jobs.add('export', `Exporting ${path.basename(opts.output)}`, async ({ signal, progress }) => {
      try {
        await executeRenderPlan(plan, workDir, { signal, onProgress: (p) => progress(p.progress, p.phase === 'finalize' ? 'Finishing…' : undefined) })
      } finally {
        await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined)
      }
    })
    promise.then(() => send('export:done', opts.output)).catch(() => undefined)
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
