// The API the preload script exposes to the renderer as `window.vanta`.
import type { Asset, Project } from './model'
import type { OutputFormat } from './render'

export interface JobInfo {
  id: string
  kind: string
  title: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
  progress: number
  detail?: string
  error?: string
}

export type ExportQuality = 'high' | 'standard' | 'small'

export interface ExportOptions {
  output: string
  quality: ExportQuality
  format: OutputFormat
  range?: [number, number]
  /** PNG pictures the editor drew for text and shape clips. */
  overlays: Record<string, { png: Uint8Array; width: number; height: number }>
  /** Mask pictures (white = visible) per clip. */
  masks: Record<string, Uint8Array>
  gif?: { width: number; fps: number }
  /** Shown in the job list. */
  title?: string
}

export interface RecentProject {
  path: string
  name: string
  openedAt: number
}

export interface SilenceOptions {
  noiseDb: number
  minDuration: number
}

export interface VantaApi {
  platform: NodeJS.Platform
  version: string
  mediaUrl(path: string): string
  /** Absolute path of a file dropped from Finder. */
  pathForFile(file: File): string
  pickMedia(): Promise<string[]>
  importMedia(paths: string[]): Promise<Asset[]>
  /** Thumbnails, waveform and (if needed) a proxy, in the background. */
  prepareAsset(asset: Asset): void
  onAssetUpdate(cb: (id: string, patch: Partial<Asset>) => void): () => void
  onJob(cb: (job: JobInfo) => void): () => void
  cancelJob(id: string): void
  onMenu(cb: (command: string) => void): () => void

  saveProject(project: Project, path: string | null, saveAs?: boolean): Promise<string | null>
  /** Open a project: from a dialog, or the given path. */
  openProject(path?: string): Promise<{ project: Project; path: string } | null>
  recentProjects(): Promise<RecentProject[]>
  onOpenPath(cb: (path: string) => void): () => void
  autosave(project: Project, path: string | null): Promise<void>
  /** An autosaved project newer than its last save, from a session that did not close cleanly. */
  recoverable(): Promise<{ project: Project; savedAt: number; path: string | null } | null>
  clearAutosave(projectId: string): Promise<void>
  pickExportPath(defaultName: string, ext: string): Promise<string | null>
  exportProject(project: Project, opts: ExportOptions): Promise<string>
  reveal(path: string): void
  /** macOS share sheet for an exported file. */
  share(path: string): void
  exists(paths: string[]): Promise<boolean[]>
  /** Pick a replacement for a missing file; also finds other missing files by name in that folder. */
  relink(missing: { id: string; name: string }[]): Promise<Record<string, string>>
  saveText(defaultName: string, ext: string, content: string): Promise<string | null>
  pickLut(): Promise<{ path: string; name: string; text: string } | null>
  readLut(path: string): Promise<string | null>
  /** Reversed or stabilised copy of part of an asset, imported as a new asset. */
  deriveMedia(asset: Asset, kind: 'reverse' | 'stabilize', inPt: number, outPt: number): Promise<Asset | null>
  /** Render a few seconds of audio with effects; returns a playable file path. */
  previewAudio(asset: Asset, start: number, duration: number, fx: import('./model').AudioFx): Promise<string>
  saveRecording(data: Uint8Array, ext: string): Promise<string>
  micAccess(): Promise<boolean>
  setWindowTitle(title: string, edited: boolean): void

  // ---- local AI ----
  cacheGet<T>(assetId: string, name: string): Promise<T | null>
  cacheSet(assetId: string, name: string, value: unknown): Promise<void>
  /** Whether every listed file of a Hugging Face repo is already in the local model cache. */
  modelDownloaded(repo: string, files: string[]): Promise<boolean>
  detectSilence(asset: Asset, opts: SilenceOptions): Promise<[number, number][]>
  grabFrames(asset: Asset, times: number[], width: number): Promise<Uint8Array[]>
  /** Raw RGBA frames of a source range at `fps`, scaled to width x height. */
  rawFrames(asset: Asset, start: number, duration: number, fps: number, width: number, height: number): Promise<Uint8Array>
  /** Stream grey person masks into an encoded matte video; returns its path at the end. */
  matteBegin(assetId: string, width: number, height: number, fps: number): Promise<string>
  matteWrite(id: string, frames: Uint8Array): Promise<void>
  /** A fresh file path in the app cache for a rendered nest. */
  nestPath(): Promise<string>
  matteEnd(id: string, cancel?: boolean): Promise<string | null>
  /** 16 kHz mono PCM for a window of an asset's audio. */
  pcm(path: string, start: number, duration: number): Promise<Float32Array>
}

declare global {
  interface Window {
    vanta: VantaApi
  }
}
