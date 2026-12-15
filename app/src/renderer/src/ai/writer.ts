// Post copy: instant hashtags/hook lines from the transcript, or a fuller write-up from the local model.
import { findHighlights } from '@shared/highlights'
import { timelineWords } from '@shared/timeline'
import { type PostCopy, hashtags, parseCopy, writerPrompt } from '@shared/writer'
import { useStore } from '../store'
import { callWorker } from './client'
import { LLM_MODEL } from './models'
import { LLM_FILES } from './assistant'
import { transcribeProject } from './transcribe'
import { runLocalJob } from '../localJobs'

const S = useStore.getState

async function words() {
  if (!timelineWords(S().project).length) await transcribeProject()
  const w = timelineWords(S().project)
  if (!w.length) throw new Error('No speech found to write from')
  return w
}

/** Instant: hashtags from what's said, hook lines from the strongest opening sentences. */
export async function quickCopy(): Promise<PostCopy> {
  const w = await words()
  const hl = findHighlights(w, { seconds: 8, max: 3 })
  return { hooks: hl.map((h) => h.title.replace(/…$/, '')), hashtags: hashtags(w) }
}

export async function modelCopy(): Promise<PostCopy> {
  const w = await words()
  const downloaded = await window.vanta.modelDownloaded(LLM_MODEL.repo, LLM_FILES)
  const raw = await runLocalJob('chat', downloaded ? 'Writing post copy…' : `Downloading language model (${(LLM_MODEL.sizeMB / 1000).toFixed(1)} GB, once)`, ({ progress }) =>
    callWorker<string>(
      { type: 'generate', messages: [{ role: 'system', content: 'You write short, punchy social media copy. Follow the format exactly.' }, { role: 'user', content: writerPrompt(w) }], maxTokens: 160 },
      progress
    )
  )
  const c = parseCopy(raw)
  // Fill anything the model skipped from the instant version.
  if (!c.hashtags.length) c.hashtags = hashtags(w)
  if (!c.hooks.length) c.hooks = (await quickCopy()).hooks
  return c
}
