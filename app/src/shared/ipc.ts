// The API the preload script exposes to the renderer as `window.vanta`.
import type { Asset, Project } from './model'
import type { EditOp } from './ops'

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

export interface ModelInfo {
  id: string
  label: string
  sizeMB: number
  downloaded: boolean
}

export interface AiModels {
  whisper: ModelInfo
  llm: ModelInfo
  clip: ModelInfo
}

export interface ChatTurn {
  role: 'user' | 'assistant'
  text: string
}

export interface ChatRequest {
  message: string
  history: ChatTurn[]
  /** Compact text description of the project for the model. */
  context: string
}

export interface ChatResponse {
  reply: string
  ops: EditOp[]
}

export interface Highlight {
  start: number
  end: number
  title: string
  score: number
}

export interface SceneHit {
  assetId: string
  t: number
  score: number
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
  aiModels(): Promise<AiModels>
  detectSilence(asset: Asset, opts: SilenceOptions): Promise<[number, number][]>
  grabFrames(asset: Asset, times: number[], width: number): Promise<Uint8Array[]>
  /** 16 kHz mono PCM for a window of an asset's audio. */
  pcm(path: string, start: number, duration: number): Promise<Float32Array>
  chat(req: ChatRequest): Promise<ChatResponse>
  findHighlights(transcriptText: string, targetSeconds: number): Promise<Highlight[]>
  cleanCaptions(lines: string[]): Promise<string[]>
  indexScenes(asset: Asset): Promise<Asset['scenes']>
  searchScenes(query: string, assets: Asset[]): Promise<SceneHit[]>
}

declare global {
  interface Window {
    vanta: VantaApi
  }
}
