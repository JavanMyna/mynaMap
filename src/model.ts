export const categories = ['Nature', 'Food', 'Architecture', 'Other'] as const
export type Category = typeof categories[number]
export type Place = {
  id: string
  geometry: { type: 'Point'; coordinates: [number, number] }
}
export type Entry = {
  id: string
  placeId: string
  title: string
  category: Category
  date: string
  notes: string
  photo: boolean
}
export type Journal = { version: 1; places: Place[]; entries: Entry[] }
export type Snapshot = { revision: string; journal: Journal }
export type Change =
  | { action: 'save'; revision: string; operation: string; entry: Entry; place: Place; photo?: string }
  | { action: 'delete'; revision: string; operation: string; id: string }

export const emptyJournal: Journal = { version: 1, places: [], entries: [] }
export const maxPhotoBytes = 750_000

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
}
export function validPlace(value: unknown): value is Place {
  if (!record(value) || !validId(value.id) || !record(value.geometry)) return false
  const { type, coordinates } = value.geometry
  if (type !== 'Point' || !Array.isArray(coordinates) || coordinates.length !== 2) return false
  const [longitude, latitude] = coordinates
  return Number.isFinite(longitude) && Math.abs(longitude) <= 180 &&
    Number.isFinite(latitude) && Math.abs(latitude) <= 90
}
export function validEntry(value: unknown): value is Entry {
  if (!record(value) || !validId(value.id) || !validId(value.placeId)) return false
  const { title, category, date, notes, photo } = value
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) return false
  const timestamp = Date.parse(date)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date &&
    typeof title === 'string' && title.trim().length > 0 && title.length <= 100 &&
    categories.some(option => option === category) &&
    typeof notes === 'string' && notes.length <= 4000 && typeof photo === 'boolean'
}
export function validJournal(value: unknown): value is Journal {
  if (!record(value) || value.version !== 1 || !Array.isArray(value.places) ||
      !Array.isArray(value.entries) || !value.places.every(validPlace) || !value.entries.every(validEntry)) return false
  const places = new Set(value.places.map(place => place.id))
  const entries = new Set(value.entries.map(entry => entry.id))
  return places.size === value.places.length && entries.size === value.entries.length &&
    value.entries.every(entry => places.has(entry.placeId))
}

export function applyChange(journal: Journal, change: Change): Journal {
  const entries = journal.entries.filter(entry => entry.id !== (change.action === 'save' ? change.entry.id : change.id))
  let places = journal.places
  if (change.action === 'save') {
    const { id, title, placeId, category, date, notes, photo } = change.entry
    const { coordinates } = change.place.geometry
    entries.push({ id, title, placeId, category, date, notes, photo })
    places = places.filter(place => place.id !== placeId)
    places.push({ id: placeId, geometry: { type: 'Point', coordinates: [...coordinates] } })
  }
  const used = new Set(entries.map(entry => entry.placeId))
  return { version: 1, entries, places: places.filter(place => used.has(place.id)) }
}
