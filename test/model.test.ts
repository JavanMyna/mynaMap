import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyChange, validEntry, validJournal, validPlace } from '../src/model.ts'
import { sample } from '../src/sample.ts'

test('synthetic journal validates and allows multiple entries at one place', () => {
  assert.ok(validJournal(sample))
  const [entry, other] = sample.entries
  const shared = { ...sample, entries: [entry, { ...other, placeId: entry.placeId }] }
  assert.ok(validJournal(shared))
  const next = applyChange(shared, { action: 'delete', id: entry.id, revision: 'test', operation: 'test' })
  assert.deepEqual(next.places, [sample.places[0]])
  assert.equal(next.entries.length, 1)
})

test('invalid IDs, dates, coordinates and place references are rejected', () => {
  const [place] = sample.places
  const [entry] = sample.entries
  assert.equal(validPlace({ ...place, id: '../../example' }), false)
  assert.equal(validPlace({ ...place, geometry: { type: 'Point', coordinates: [180, 91] } }), false)
  assert.equal(validPlace({ ...place, geometry: { type: 'Point', coordinates: [0, Infinity] } }), false)
  assert.equal(validEntry({ ...entry, date: '2026-02-30' }), false)
  assert.equal(validEntry({ ...entry, category: 'unknown' }), false)
  assert.equal(validJournal({ ...sample, places: [] }), false)
  assert.equal(validJournal({ ...sample, entries: [entry, entry] }), false)
  assert.equal(validJournal({ ...sample, version: 2 }), false)
})
