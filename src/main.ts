import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import iconUrl from 'leaflet/dist/images/marker-icon.png'
import iconRetinaUrl from 'leaflet/dist/images/marker-icon-2x.png'
import shadowUrl from 'leaflet/dist/images/marker-shadow.png'
import './style.css'
import { categories, record, validEntry, validId, validPlace } from './model.ts'
import type { Change, Entry, Place, Snapshot } from './model.ts'
import { localJournalMode, photoUrl, readJournal, RequestError, writeJournal } from './api.ts'
import { preparePhoto } from './photo.ts'

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T
}

const editor = element<HTMLFormElement>('editor')
const filter = element<HTMLSelectElement>('filter')
const photoInput = element<HTMLInputElement>('photo')
const preview = element<HTMLImageElement>('preview')
const pinButton = element<HTMLButtonElement>('pin')
const rebaseButton = element<HTMLButtonElement>('rebase')
const status = element('status')
const list = element('entries')
const detail = element('detail')
const fields = ['title', 'category', 'date', 'notes', 'latitude', 'longitude'] as const
type Values = Record<typeof fields[number], string>
type Draft = {
  id: string
  placeId: string
  revision: string
  values: Values
  photo: boolean
  photoData?: string
  pending?: string
}
const draftKey = localJournalMode ? 'mynamap-local-draft-v1' : import.meta.env.DEV ? 'mynamap-demo-draft' : 'mynamap-draft-v1'
const input = (name: typeof fields[number]) => editor.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
for (const category of categories) {
  filter.add(new Option(category))
  const select = input('category') as HTMLSelectElement
  select.add(new Option(category))
}

const map = L.map('map').setView([5.357, 100.302], 16)
const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map)
tiles.on('tileerror', () => { element('tiles').hidden = false })
tiles.on('tileloadstart', () => { element('tiles').hidden = true })
const markers = L.layerGroup().addTo(map)
const markerIcon = L.icon({
  iconUrl, iconRetinaUrl, shadowUrl, iconSize: [25, 41], iconAnchor: [12, 41],
  popupAnchor: [1, -34], shadowSize: [41, 41],
})
let draftPin: L.CircleMarker | undefined
let snapshot: Snapshot | undefined
let selected: string | undefined
let draft: Draft | undefined
let picking = false
let busy = false
const demoPrefix = localJournalMode ? 'Saved on this browser only. ' : import.meta.env.DEV ? 'Synthetic local demo. ' : ''

function announce(message: string) {
  status.textContent = demoPrefix + message
}
function errorMessage(error: unknown) {
  return error instanceof TypeError ? 'Could not reach the journal. Check your connection and retry.'
    : error instanceof Error ? error.message : 'Something went wrong.'
}
function action(label: string, callback: () => void) {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = label
  button.addEventListener('click', callback)
  return button
}

function render() {
  markers.clearLayers()
  list.replaceChildren()
  detail.replaceChildren()
  detail.hidden = true
  element<HTMLButtonElement>('add').disabled = !snapshot || !!draft || busy
  if (!snapshot) return
  const { entries, places } = snapshot.journal
  const byId = new Map(places.map(place => [place.id, place]))
  const visible = entries.filter(entry => !filter.value || entry.category === filter.value)
    .sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title))
  const markersByPlace = new Map<string, Entry[]>()
  for (const entry of visible) {
    const group = markersByPlace.get(entry.placeId) ?? []
    group.push(entry)
    markersByPlace.set(entry.placeId, group)
    const row = document.createElement('li')
    row.append(action(entry.title, () => selectEntry(entry.id, true)))
    list.append(row)
  }
  for (const [id, entriesAtPlace] of markersByPlace) {
    const [lng, lat] = byId.get(id)!.geometry.coordinates
    const marker = L.marker([lat, lng], { icon: markerIcon, title: entriesAtPlace.map(entry => entry.title).join(', ') }).addTo(markers)
    const popup = document.createElement('div')
    for (const entry of entriesAtPlace) popup.append(action(entry.title, () => selectEntry(entry.id, false)))
    marker.bindPopup(popup)
  }

  if (!visible.length) {
    const row = document.createElement('li')
    row.textContent = filter.value ? 'No entries in this category.' : 'No entries yet.'
    list.append(row)
  }
  const entry = visible.find(item => item.id === selected)
  if (!entry || draft) return
  detail.hidden = false
  const title = document.createElement('h2')
  title.textContent = entry.title
  title.tabIndex = -1
  const meta = document.createElement('p')
  meta.textContent = `${entry.category} · ${entry.date}`
  const notes = document.createElement('p')
  notes.className = 'notes'
  notes.textContent = entry.notes
  detail.append(title, meta, notes)
  if (entry.photo) {
    const image = document.createElement('img')
    image.src = photoUrl(entry.id)
    image.alt = `Photo for ${entry.title}`
    image.addEventListener('error', () => {
      const message = document.createElement('p')
      message.textContent = 'Photo unavailable. Refresh the journal to try again.'
      image.replaceWith(message)
    })
    detail.append(image)
  }
  const controls = document.createElement('div')
  controls.className = 'actions'
  const edit = action('Edit entry', () => startDraft(entry, byId.get(entry.placeId)))
  const remove = action('Delete entry', () => void deleteEntry(entry))
  edit.disabled = remove.disabled = busy
  controls.append(edit, remove)
  detail.append(controls)
}

function selectEntry(id: string, pan: boolean) {
  selected = id
  if (pan && !draft && snapshot) {
    const entry = snapshot.journal.entries.find(item => item.id === id)
    const place = snapshot.journal.places.find(item => item.id === entry?.placeId)
    if (place) {
      const [lng, lat] = place.geometry.coordinates
      map.panTo([lat, lng])
    }
  }
  render()
  const heading = detail.querySelector('h2')
  heading?.focus({ preventScroll: true })
  if (heading && matchMedia('(max-width: 720px)').matches) detail.scrollIntoView({ block: 'nearest' })
}

function setPicking(value: boolean) {
  picking = value
  pinButton.setAttribute('aria-pressed', String(value))
  pinButton.textContent = value ? 'Cancel pin picking' : 'Pick pin on map'
}

function localDate() {
  const now = new Date()
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
}

function startDraft(entry?: Entry, place?: Place) {
  if (!snapshot || draft || busy) return
  const [longitude, latitude] = place?.geometry.coordinates ?? ['', '']
  draft = {
    id: entry?.id ?? crypto.randomUUID(), placeId: entry?.placeId ?? crypto.randomUUID(),
    revision: snapshot.revision, photo: entry?.photo ?? false,
    values: {
      title: entry?.title ?? '', category: entry?.category ?? categories[0], date: entry?.date ?? localDate(),
      notes: entry?.notes ?? '', latitude: String(latitude), longitude: String(longitude),
    },
  }
  announce('Editing a draft.')
  showDraft()
  persistDraft()
  input('title').focus()
}

function persistDraft() {
  if (!draft) return
  try { localStorage.setItem(draftKey, JSON.stringify(draft)) }
  catch { announce('Draft is open in this tab. Browser storage is full or unavailable.') }
}
function clearDraft() {
  try { localStorage.removeItem(draftKey) } catch { /* Browser storage unavailable. */ }
  draft = undefined
  setPicking(false)
  showDraft()
}

function drawDraftPin() {
  draftPin?.remove()
  draftPin = undefined
  if (!draft?.values.latitude || !draft.values.longitude) return
  const lat = Number(draft.values.latitude)
  const lng = Number(draft.values.longitude)
  if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
    draftPin = L.circleMarker([lat, lng], { radius: 9, color: '#22684f', fillOpacity: 0.85, interactive: false }).addTo(map)
  }
}

function showDraft() {
  editor.hidden = !draft
  const stale = !!draft && !!snapshot && draft.revision !== snapshot.revision
  rebaseButton.hidden = !stale
  element('latest').hidden = !stale
  if (stale && snapshot) {
    const latest = snapshot.journal.entries.find(entry => entry.id === draft?.id)
    const coords = snapshot.journal.places.find(place => place.id === latest?.placeId)?.geometry.coordinates
    element('latest-text').textContent = latest && coords
      ? `${latest.title} · ${latest.category} · ${latest.date}\n${coords[1]}, ${coords[0]}${latest.photo ? ' · Photo attached' : ''}\n${latest.notes}`
      : 'There is no saved entry for this draft.'
  }
  photoInput.value = ''
  if (draft) {
    for (const name of fields) input(name).value = draft.values[name]
    const existing = draft.photo && snapshot?.journal.entries.some(entry => entry.id === draft?.id && entry.photo)
    const url = draft.photoData ? `data:image/jpeg;base64,${draft.photoData}` : existing ? photoUrl(draft.id) : ''
    preview.hidden = !url
    if (url) preview.src = url
    else preview.removeAttribute('src')
    element('remove').hidden = !draft.photo
  } else {
    preview.removeAttribute('src')
  }
  drawDraftPin()
  render()
}

function updatePosition(lat: number, lng: number) {
  if (!draft || busy) return
  input('latitude').value = String(Number(lat.toFixed(6)))
  input('longitude').value = String(Number(lng.toFixed(6)))
  updateValues()
  setPicking(false)
  map.panTo([lat, lng])
  announce('Draft pin set.')
  input('latitude').focus()
}
function updateValues() {
  if (!draft) return
  for (const name of fields) draft.values[name] = input(name).value
  delete draft.pending
  persistDraft()
  drawDraftPin()
}
editor.addEventListener('input', event => {
  if (fields.some(name => input(name) === event.target)) updateValues()
})
pinButton.addEventListener('click', () => {
  setPicking(!picking)
  if (picking) {
    announce('Tap the map to place the draft pin, or enter coordinates.')
    map.getContainer().scrollIntoView({ block: 'nearest' })
  }
})
map.on('click', ({ latlng }: L.LeafletMouseEvent) => {
  if (picking) updatePosition(latlng.lat, L.Util.wrapNum(latlng.lng, [-180, 180], true))
})
element('gps').addEventListener('click', () => {
  if (!draft) return
  const active = draft
  if (!navigator.geolocation) {
    announce('Location is unavailable. Pick a pin or enter coordinates.')
    return
  }
  announce('Waiting for your location…')
  navigator.geolocation.getCurrentPosition(position => {
    if (draft === active) updatePosition(position.coords.latitude, position.coords.longitude)
  }, () => {
    if (draft === active) announce('Location unavailable or denied. Pick a pin or enter coordinates.')
  }, { timeout: 10_000, maximumAge: 0 })
})

function setBusy(value: boolean) {
  busy = value
  element<HTMLButtonElement>('refresh').disabled = value
  editor.inert = value
  render()
}

photoInput.addEventListener('change', async () => {
  const file = photoInput.files?.[0]
  if (!draft || !file) return
  setBusy(true)
  try {
    draft.photoData = await preparePhoto(file)
    draft.photo = true
    delete draft.pending
    announce('Photo ready in draft.')
    persistDraft()
    showDraft()
  } catch {
    announce('Could not process this photo. Choose a supported image under 25 MB.')
  } finally {
    setBusy(false)
  }
})
element('remove').addEventListener('click', () => {
  if (!draft) return
  draft.photo = false
  delete draft.photoData
  delete draft.pending
  announce('Photo removed from draft.')
  persistDraft()
  showDraft()
})
element('discard').addEventListener('click', () => {
  if (confirm('Discard this local draft?')) {
    clearDraft()
    announce('Draft discarded.')
  }
})
rebaseButton.addEventListener('click', () => {
  if (!draft || !snapshot) return
  const current = snapshot.journal.entries.find(entry => entry.id === draft?.id)
  const message = current
    ? `Keep your draft over the latest saved entry “${current.title}” (${current.date})? This can overwrite changes from another device.`
    : 'Use the latest journal version for this draft? This may recreate an entry deleted on another device.'
  if (!confirm(message)) return
  if (!draft.photoData && !current?.photo) draft.photo = false
  draft.revision = snapshot.revision
  delete draft.pending
  persistDraft()
  showDraft()
  announce('Draft is based on the latest journal. Review it before saving.')
})

editor.addEventListener('submit', async event => {
  event.preventDefault()
  if (!draft || busy || !snapshot) return
  const { title, category, date, notes, latitude, longitude } = draft.values
  const entry = { id: draft.id, placeId: draft.placeId, title: title.trim(), category, date, notes, photo: draft.photo }
  const place = { id: draft.placeId, geometry: { type: 'Point', coordinates: [Number(longitude), Number(latitude)] } }
  if (!latitude || !longitude || !validEntry(entry) || !validPlace(place)) {
    announce('Enter a title, valid date and valid coordinates.')
    return
  }
  draft.pending ??= crypto.randomUUID()
  persistDraft()
  const change: Change = {
    action: 'save', revision: draft.revision, operation: draft.pending,
    entry, place, photo: draft.photoData,
  }
  setBusy(true)
  announce('Saving entry…')
  try {
    snapshot = await writeJournal(change)
    selected = entry.id
    filter.value = ''
    clearDraft()
    selectEntry(entry.id, false)
    announce('Entry saved.')
  } catch (error) {
    announce(`${errorMessage(error)} Your draft is still open.`)
    if (error instanceof RequestError && error.status === 409) {
      try { snapshot = await readJournal(); showDraft() } catch { /* Keep the original draft and save error. */ }
    }
  } finally {
    setBusy(false)
  }
})

let pendingDelete: Extract<Change, { action: 'delete' }> | undefined
async function deleteEntry(entry: Entry) {
  if (!snapshot || busy || !confirm(localJournalMode ? `Delete “${entry.title}” from this browser?` : `Delete “${entry.title}”? Git history can still retain the entry and its photo.`)) return
  if (pendingDelete?.id !== entry.id || pendingDelete.revision !== snapshot.revision) {
    pendingDelete = { action: 'delete', id: entry.id, revision: snapshot.revision, operation: crypto.randomUUID() }
  }
  setBusy(true)
  try {
    snapshot = await writeJournal(pendingDelete)
    pendingDelete = undefined
    selected = undefined
    announce('Entry deleted.')
  } catch (error) {
    announce(errorMessage(error))
  } finally {
    setBusy(false)
  }
}

async function refresh() {
  if (busy) return
  setBusy(true)
  announce('Loading journal…')
  try {
    snapshot = await readJournal()
    showDraft()
    announce(draft
      ? draft.revision === snapshot.revision ? 'Local draft restored.' : 'Journal changed since this draft started. Review the latest version before replacing it.'
      : '')
  } catch (error) {
    announce(errorMessage(error))
  } finally {
    setBusy(false)
  }
}
element('add').addEventListener('click', () => startDraft())
element('refresh').addEventListener('click', () => void refresh())
filter.addEventListener('change', render)
try {
  const stored = localStorage.getItem(draftKey)
  const parsed: unknown = stored ? JSON.parse(stored) : null
  if (record(parsed) && validId(parsed.id) && validId(parsed.placeId) && typeof parsed.revision === 'string' &&
      typeof parsed.photo === 'boolean' && (parsed.photoData === undefined || typeof parsed.photoData === 'string') &&
      (parsed.pending === undefined || validId(parsed.pending))) {
    const values = parsed.values
    if (record(values) && fields.every(name => typeof values[name] === 'string')) draft = parsed as Draft
  }
} catch { /* Browser storage unavailable. */ }
showDraft()
void refresh()
