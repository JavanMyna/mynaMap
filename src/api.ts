import { validJournal } from './model.ts'
import type { Change, Snapshot } from './model.ts'

export class RequestError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type Demo = Snapshot & { photos: Record<string, string>; operation?: string }
const demoKey = 'mynamap-synthetic-demo'
let demo: Demo | undefined

async function demoState(): Promise<Demo> {
  if (demo) return demo
  const stored = localStorage.getItem(demoKey)
  if (stored) return JSON.parse(stored) as Demo
  const { sample } = await import('./sample.ts')
  return { revision: 'demo', journal: sample, photos: {} }
}

async function journalRequest(change?: Change): Promise<Snapshot> {
  if (import.meta.env.DEV) {
    const current = await demoState()
    if (!change || current.operation === change.operation) return (demo = current)
    if (current.revision !== change.revision) throw new RequestError(409, 'The journal changed. Refresh and review your draft.')
    const { applyChange } = await import("./model.ts")
    const photos = { ...current.photos }
    if (change.action === 'delete') delete photos[change.id]
    else if (change.photo) photos[change.entry.id] = change.photo
    else if (!change.entry.photo) delete photos[change.entry.id]
    const next = { journal: applyChange(current.journal, change), revision: crypto.randomUUID(), photos, operation: change.operation }
    localStorage.setItem(demoKey, JSON.stringify(next))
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
  if (!import.meta.env.DEV) return `/api/photos/${id}`
  return demo?.photos[id] ? `data:image/jpeg;base64,${demo.photos[id]}` : ''
}
