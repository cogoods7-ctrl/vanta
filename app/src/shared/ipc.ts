// The API the preload script exposes to the renderer as `window.vanta`.
import type { Asset, Project } from './model'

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
  openProject(): Promise<{ project: Project; path: string } | null>
  pickExportPath(defaultName: string): Promise<string | null>
  exportProject(project: Project, opts: ExportOptions): Promise<string>
  reveal(path: string): void

  // ---- local AI ----
  cacheGet<T>(assetId: string, name: string): Promise<T | null>
  cacheSet(assetId: string, name: string, value: unknown): Promise<void>
  /** Whether every listed file of a Hugging Face repo is already in the local model cache. */
  modelDownloaded(repo: string, files: string[]): Promise<boolean>
  detectSilence(asset: Asset, opts: SilenceOptions): Promise<[number, number][]>
  grabFrames(asset: Asset, times: number[], width: number): Promise<Uint8Array[]>
  /** 16 kHz mono PCM for a window of an asset's audio. */
  pcm(path: string, start: number, duration: number): Promise<Float32Array>
}

declare global {
  interface Window {
    vanta: VantaApi
  }
}
