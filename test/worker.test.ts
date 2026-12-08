import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { encode } from 'jpeg-js'
import worker from '../worker/index.ts'
import { jpegBytes } from '../worker/photo.ts'
import { stripJpegMetadata } from '../src/photo.ts'
import { sample } from '../src/sample.ts'

const jpeg = Buffer.from(encode({ width: 1, height: 1, data: Buffer.from([0, 0, 0, 255]) }, 80).data)
const exif = Buffer.concat([jpeg.subarray(0, 2), Buffer.from([255, 225, 0, 8, 69, 120, 105, 102, 0, 0]), jpeg.subarray(2)])

test('JPEG validation rejects metadata, trailing bytes, truncation and oversize input', async () => {
  const cleaned = await stripJpegMetadata(Uint8Array.from(exif)).arrayBuffer()
  assert.deepEqual(Buffer.from(cleaned), jpeg)
  assert.deepEqual(Buffer.from(jpegBytes(jpeg.toString('base64'))), jpeg)
  for (const invalid of [exif, Buffer.concat([jpeg, Buffer.from([0])]), jpeg.subarray(0, 50), Buffer.alloc(750_001)]) {
    assert.throws(() => jpegBytes(invalid.toString('base64')))
  }
})

test('owner-only Worker serves assets and atomically saves, retries, conflicts and deletes', async t => {
  const origin = 'https://journal.example.com'
  const issuer = 'https://test.cloudflareaccess.com'
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const key = { ...await exportJWK(publicKey), kid: 'test' }
  const token = (email: string, audience = 'audience', jwtIssuer = issuer, expiry = '5m') =>
    new SignJWT({ email }).setProtectedHeader({ alg: 'RS256', kid: 'test' }).setIssuer(jwtIssuer)
      .setAudience(audience).setSubject('synthetic-user').setIssuedAt().setExpirationTime(expiry).sign(privateKey)
  const ownerToken = await token('owner@example.com')
  const env = {
    APP_ORIGIN: origin, ACCESS_ISSUER: issuer, ACCESS_AUDIENCE: 'audience', OWNER_EMAIL: 'owner@example.com',
    CONTENT_REPO: 'example/private-test', GITHUB_TOKEN: 'synthetic-token',
    ASSETS: { fetch: async () => new Response('assets') },
  }
  const sha = (n: number) => n.toString(16).padStart(40, '0')
  let counter = 2
  let head = sha(1)
  const blobs = new Map<string, string>()
  const trees = new Map<string, Map<string, string>>([[sha(2), new Map()]])
  const commits = new Map([[sha(1), { parent: '', tree: sha(2) }]])
  let isPrivate = true
  let rejectRef = false
  let loseConfirmation = false
  let writes = 0
  t.mock.method(globalThis, 'fetch', async (url: string | URL, init?: RequestInit) => {
    const target = new URL(url)
    if (target.origin === issuer) return Response.json({ keys: [key] })
    assert.equal(target.origin, 'https://api.github.com')
    const path = target.pathname.replace('/repos/example/private-test', '')
    if (init?.method === 'GET') {
      if (!path) return Response.json({ private: isPrivate })
      if (path === '/git/ref/heads/main') return Response.json({ object: { sha: head } })
      if (path.startsWith('/git/commits/')) return Response.json({ tree: { sha: commits.get(path.split('/').at(-1)!)?.tree } })
      if (path.startsWith('/contents/')) {
        const commit = commits.get(target.searchParams.get('ref')!)!
        const blob = trees.get(commit.tree)?.get(path.slice('/contents/'.length))
        return blob ? Response.json({ encoding: 'base64', content: blobs.get(blob) }) : new Response(null, { status: 404 })
      }
    }
    const data = JSON.parse(String(init?.body))
    const id = sha(++counter)
    if (path === '/git/blobs') blobs.set(id, Buffer.from(data.content, data.encoding).toString('base64'))
    else if (path === '/git/trees') {
      const tree = new Map(trees.get(data.base_tree))
      for (const item of data.tree) {
        if (item.sha === null) tree.delete(item.path)
        else tree.set(item.path, item.sha)
      }
      trees.set(id, tree)
    } else if (path === '/git/commits') commits.set(id, { parent: data.parents[0], tree: data.tree })
    else if (path === '/git/refs/heads/main') {
      assert.equal(data.force, false)
      if (rejectRef || commits.get(data.sha)?.parent !== head) return new Response(null, { status: 422 })
      head = data.sha
      writes++
      if (loseConfirmation) throw new Error('Connection lost after commit')
      return Response.json({ object: { sha: head } })
    } else assert.fail(`Unexpected GitHub route ${path}`)
    return Response.json({ sha: id })
  })
  function request(path: string, bearer = ownerToken, body?: unknown, host = origin, requestOrigin = origin) {
    const headers = new Headers()
    if (bearer) headers.set('Cf-Access-Jwt-Assertion', bearer)
    if (body) {
      headers.set('Origin', requestOrigin)
      headers.set('Content-Type', 'application/json')
    }
    return worker.fetch(new Request(host + path, {
      headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    }), env)
  }
  for (const path of ['/', '/assets/main.js', '/api/journal', '/api/photos/' + sample.entries[0].id]) {
    assert.equal((await request(path, '')).status, 401)
    assert.equal((await request(path, await token('other@example.com'))).status, 403)
  }
  assert.equal((await request('/', await token('owner@example.com', 'other-audience'))).status, 401)
  assert.equal((await request('/', await token('owner@example.com', 'audience', 'https://other.cloudflareaccess.com'))).status, 401)
  assert.equal((await request('/', await token('owner@example.com', 'audience', issuer, '-1m'))).status, 401)
  assert.equal((await request('/', ownerToken, undefined, 'https://alternate.example.com')).status, 404)
  const assets = await request('/assets/main.js')
  assert.equal(await assets.text(), 'assets')
  assert.equal(assets.headers.get('Cache-Control'), 'private, no-store')
  isPrivate = false
  assert.equal((await request('/api/journal')).status, 503)
  isPrivate = true
  const initial = await (await request('/api/journal')).json()
  assert.deepEqual(initial.journal.entries, [])
  const entry = { ...sample.entries[0], photo: true }
  const change = {
    action: 'save', operation: crypto.randomUUID(), revision: initial.revision,
    entry, place: sample.places[0], photo: jpeg.toString('base64'),
  }
  assert.equal((await request('/api/journal', ownerToken, change, origin, 'https://elsewhere.example.com')).status, 403)
  assert.equal((await request('/api/journal', ownerToken, { ...change, photo: exif.toString('base64') })).status, 400)
  assert.equal((await request('/api/journal', ownerToken, { ...change, entry: { ...entry, id: '../outside' } })).status, 400)
  assert.equal((await request('/api/journal', ownerToken, { ...change, photo: 'A'.repeat(1_060_000) })).status, 413)
  rejectRef = true
  assert.equal((await request('/api/journal', ownerToken, change)).status, 409)
  assert.equal(head, initial.revision)
  rejectRef = false
  loseConfirmation = true
  assert.equal((await request('/api/journal', ownerToken, change)).status, 502)
  loseConfirmation = false
  const saved = await request('/api/journal', ownerToken, change)
  assert.equal(saved.status, 200)
  assert.equal(writes, 1)
  const { revision, journal } = await saved.json()
  assert.deepEqual(journal.entries, [entry])
  const photoPath = '/api/photos/' + entry.id
  assert.deepEqual(Buffer.from(await (await request(photoPath)).arrayBuffer()), jpeg)
  assert.equal((await request('/api/journal', ownerToken, { ...change, operation: crypto.randomUUID() })).status, 409)
  const editedEntry = { ...entry, title: 'Edited test entry', photo: false }
  const edited = await request('/api/journal', ownerToken, {
    ...change, operation: crypto.randomUUID(), revision, entry: editedEntry, photo: undefined,
  })
  assert.equal(edited.status, 200)
  assert.equal((await request(photoPath)).status, 404)
  const latest = await (await request('/api/journal')).json()
  assert.deepEqual(latest.journal.entries, [editedEntry])
  const removal = { action: 'delete', operation: crypto.randomUUID(), revision: latest.revision, id: entry.id }
  assert.equal((await request('/api/journal', ownerToken, removal)).status, 200)
  assert.equal((await request('/api/journal', ownerToken, removal)).status, 200)
  assert.equal(writes, 3)
  assert.deepEqual((await (await request('/api/journal')).json()).journal.entries, [])
})
