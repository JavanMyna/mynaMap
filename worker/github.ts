import { applyChange, emptyJournal, record, validId, validJournal } from '../src/model.ts'
import type { Change, Journal } from '../src/model.ts'

export type GitConfig = { CONTENT_REPO: string; CONTENT_BRANCH?: string; GITHUB_TOKEN: string }
export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
type Receipt = { operation: string; digest: string }
type Stored = { journal: Journal; receipts: Receipt[] }
type Head = Stored & { revision: string; tree: string }
type TreeItem = { path: string; mode: '100644'; type: 'blob'; sha: string | null }

const indexPath = 'journal.json'
const photoPath = (id: string) => `photos/${id}.jpg`
export const validRevision = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value)

export async function openStore(env: GitConfig) {
  const branch = env.CONTENT_BRANCH || 'main'
  if (!env.GITHUB_TOKEN || !/^[\w-]+\/[\w.-]+$/.test(env.CONTENT_REPO || '') ||
      !/^[\w-]+$/.test(branch)) throw new ApiError(503, 'Private storage is not configured.')
  const repo = `https://api.github.com/repos/${env.CONTENT_REPO}`
  const ref = `heads/${branch}`
  async function git<T>(path: string, method = 'GET', payload?: object, missing = false): Promise<T | null> {
    const response = await fetch(repo + path, {
      method, redirect: 'error', cache: 'no-store',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'mynaMap',
        'Content-Type': 'application/json',
      },
      body: payload ? JSON.stringify(payload) : undefined,
    })
    if (response.status === 404 && missing) return null
    if (method === 'PATCH' && [409, 422].includes(response.status)) {
      throw new ApiError(409, 'Another save changed the journal. Refresh and review your draft.')
    }
    if (!response.ok) throw new ApiError(502, 'GitHub storage is currently unavailable.')
    return await response.json() as T
  }
  const metadata = await git<{ private: boolean }>('')
  if (metadata?.private !== true) throw new ApiError(503, 'GitHub storage must be private.')

  async function head(): Promise<Head> {
    const reference = await git<{ object: { sha: string } }>(`/git/ref/${ref}`)
    const revision = reference?.object.sha
    if (!validRevision(revision)) throw new ApiError(502, 'Journal branch is unavailable.')
    const commit = await git<{ tree: { sha: string } }>(`/git/commits/${revision}`)
    const tree = commit?.tree.sha
    if (!validRevision(tree)) throw new ApiError(502, 'Journal tree is unavailable.')
    const file = await git<{ encoding: string; content: string }>(`/contents/${indexPath}?ref=${revision}`, 'GET', undefined, true)
    let stored: unknown
    try {
      if (!file) stored = { journal: emptyJournal, receipts: [] }
      else {
        if (file.encoding !== 'base64') throw new Error()
        const bytes = Uint8Array.from(atob(file.content), char => char.charCodeAt(0))
        stored = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      }
    } catch {
      throw new ApiError(502, 'The stored journal cannot be read.')
    }
    if (!record(stored) || !validJournal(stored.journal) || !Array.isArray(stored.receipts) ||
        !stored.receipts.every(receipt => record(receipt) && validId(receipt.operation) &&
          typeof receipt.digest === 'string' && /^[a-f0-9]{64}$/.test(receipt.digest))) {
      throw new ApiError(502, 'The stored journal does not match the supported format.')
    }
    return { revision, tree, journal: stored.journal, receipts: stored.receipts }
  }

  async function photo(id: string, revision: string) {
    return git<{ encoding: string; content: string }>(`/contents/${photoPath(id)}?ref=${revision}`, 'GET', undefined, true)
  }

  async function commit(current: Head, change: Change, digest: string) {
    const previous = current.journal.entries.find(entry => entry.id === (change.action === 'save' ? change.entry.id : change.id))
    if (change.action === 'delete' && !previous) throw new ApiError(404, 'Entry no longer exists.')
    if (change.action === 'save') {
      if (previous && previous.placeId !== change.entry.placeId) throw new ApiError(400, 'An entry must keep its place ID.')
      const shared = current.journal.entries.some(entry => entry.id !== change.entry.id && entry.placeId === change.place.id)
      const existingPlace = current.journal.places.find(place => place.id === change.place.id)
      if (shared && existingPlace?.geometry.coordinates.some((value, index) => value !== change.place.geometry.coordinates[index])) {
        throw new ApiError(409, 'This entry shares a place. Keep its existing coordinates.')
      }
      if (change.entry.photo && !change.photo && !previous?.photo) throw new ApiError(400, 'A photo file is required.')
    }
    const journal = applyChange(current.journal, change)
    const stored: Stored = {
      journal,
      receipts: [...current.receipts.slice(-99), { operation: change.operation, digest }],
    }
    const data = JSON.stringify(stored)
    if (new TextEncoder().encode(data).length >= 1_000_000) throw new ApiError(413, 'This journal has reached its storage limit.')
    const journalBlob = await git<{ sha: string }>('/git/blobs', 'POST', { content: data, encoding: 'utf-8' })
    if (!validRevision(journalBlob?.sha)) throw new ApiError(502, 'GitHub did not confirm the journal upload.')
    const items: TreeItem[] = [{ path: indexPath, mode: '100644', type: 'blob', sha: journalBlob.sha }]
    if (change.action === 'save' && change.photo) {
      const blob = await git<{ sha: string }>('/git/blobs', 'POST', { content: change.photo, encoding: 'base64' })
      if (!validRevision(blob?.sha)) throw new ApiError(502, 'GitHub did not confirm the photo upload.')
      items.push({ path: photoPath(change.entry.id), mode: '100644', type: 'blob', sha: blob.sha })
    } else if (previous?.photo && (change.action === 'delete' || !change.entry.photo)) {
      items.push({ path: photoPath(previous.id), mode: '100644', type: 'blob', sha: null })
    }
    const tree = await git<{ sha: string }>('/git/trees', 'POST', { base_tree: current.tree, tree: items })
    if (!validRevision(tree?.sha)) throw new ApiError(502, 'GitHub did not confirm the journal tree.')
    const next = await git<{ sha: string }>('/git/commits', 'POST', {
      message: 'Update private journal', tree: tree.sha, parents: [current.revision],
    })
    if (!validRevision(next?.sha)) throw new ApiError(502, 'GitHub did not confirm the journal commit.')
    const updated = await git<{ object: { sha: string } }>(`/git/refs/${ref}`, 'PATCH', { sha: next.sha, force: false })
    if (updated?.object.sha !== next.sha) throw new ApiError(502, 'GitHub did not confirm the journal update.')
    return { revision: next.sha, journal }
  }

  return { head, photo, commit }
}
