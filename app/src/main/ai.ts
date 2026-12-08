// Local AI bridge (filled in by the AI phases).
import { BrowserWindow, ipcMain } from 'electron'
import type { JobManager } from './jobs'

export function registerAiIpc(_jobs: JobManager, _win: () => BrowserWindow | null): void {
  const notYet = async (): Promise<never> => {
    throw new Error('This AI feature is not installed yet.')
  }
  for (const ch of ['ai:models', 'ai:transcribe', 'ai:chat', 'ai:highlights', 'ai:clean', 'ai:scenes:index', 'ai:scenes:search']) ipcMain.handle(ch, notYet)
}
