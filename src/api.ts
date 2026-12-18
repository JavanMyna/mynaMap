import { applyChange, emptyJournal, record, validJournal } from './model.ts'
import type { Change, Snapshot } from './model.ts'

export class RequestError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type Demo = Snapshot & { photos: Record<string, string>; operation?: string }
export const localJournalMode = import.meta.env.MODE === 'local-journal'
const browserMode = localJournalMode || import.meta.env.DEV
const demoKey = localJournalMode ? 'mynamap-local-journal-v1' : 'mynamap-synthetic-demo'
let demo: Demo | undefined

async function demoState(): Promise<Demo> {
  let stored: string | null
  try { stored = localStorage.getItem(demoKey) }
  catch { throw new Error('Browser storage is unavailable. Enable site storage and reload.') }
  if (stored !== null) {
    let value: unknown
    try { value = JSON.parse(stored) } catch { throw new Error('Saved journal is unreadable. Existing data has not been overwritten.') }
    if (!record(value) || typeof value.revision !== 'string' || !validJournal(value.journal) ||
        !record(value.photos) || !Object.values(value.photos).every(photo => typeof photo === 'string') ||
        (value.operation !== undefined && typeof value.operation !== 'string')) {
      throw new Error('Saved journal is invalid. Existing data has not been overwritten.')
    }
    return value as Demo
  }
  if (localJournalMode) return { revision: 'local-initial', journal: emptyJournal, photos: {} }
  const { sample } = await import('./sample.ts')
  return { revision: 'demo', journal: sample, photos: {} }
}

async function journalRequest(change?: Change): Promise<Snapshot> {
  if (browserMode) {
    const current = await demoState()
    if (!change || current.operation === change.operation) return (demo = current)
    if (current.revision !== change.revision) throw new RequestError(409, 'The journal changed. Refresh and review your draft.')
    const photos = { ...current.photos }
    if (change.action === 'delete') delete photos[change.id]
    else if (change.photo) photos[change.entry.id] = change.photo
    else if (!change.entry.photo) delete photos[change.entry.id]
    const next = { journal: applyChange(current.journal, change), revision: crypto.randomUUID(), photos, operation: change.operation }
    try { localStorage.setItem(demoKey, JSON.stringify(next)) }
    catch { throw new Error('Browser storage is full or unavailable. The previous journal is unchanged; try a smaller photo or free storage.') }
    return (demo = next)
  }
  const response = await fetch('/api/journal', {
    method: change ? 'POST' : 'GET',
    headers: change ? { 'Content-Type': 'application/json' } : undefined,
    body: change ? JSON.stringify(change) : undefined,
    cache: 'no-store',
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new RequestError(response.status, data?.error || 'Journal request failed. Sign in again if your session expired.')
  if (!data || typeof data.revision !== 'string' || !validJournal(data.journal)) {
    throw new Error('Unexpected journal response. Reload if your Access session expired.')
  }
  return data as Snapshot
}

export const readJournal = () => journalRequest()
export const writeJournal = (change: Change) => journalRequest(change)
export function photoUrl(id: string) {
  if (!browserMode) return `/api/photos/${id}`
  return demo?.photos[id] ? `data:image/jpeg;base64,${demo.photos[id]}` : ''
}
