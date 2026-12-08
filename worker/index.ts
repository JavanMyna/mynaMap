import { createRemoteJWKSet, jwtVerify } from 'jose'
import { record, validEntry, validId, validPlace } from '../src/model.ts'
import type { Change } from '../src/model.ts'
import { ApiError, openStore, validRevision } from './github.ts'
import type { GitConfig } from './github.ts'
import { jpegBytes } from './photo.ts'

type Env = GitConfig & {
  APP_ORIGIN: string
  ACCESS_ISSUER: string
  ACCESS_AUDIENCE: string
  OWNER_EMAIL: string
  ASSETS: { fetch(request: Request): Promise<Response> }
}

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>()
async function authorize(request: Request, env: Env) {
  const url = new URL(request.url)
  if (url.origin !== env.APP_ORIGIN || url.protocol !== 'https:') throw new ApiError(404, 'Route unavailable.')
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_ISSUER || '') ||
      !env.ACCESS_AUDIENCE || !env.OWNER_EMAIL) throw new ApiError(503, 'Owner access is not configured.')
  const token = request.headers.get('Cf-Access-Jwt-Assertion')
  if (!token) throw new ApiError(401, 'Sign in through Cloudflare Access.')
  let keys = keySets.get(env.ACCESS_ISSUER)
  if (!keys) {
    keys = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', env.ACCESS_ISSUER))
    keySets.set(env.ACCESS_ISSUER, keys)
  }
  let email: unknown
  try {
    const { payload } = await jwtVerify(token, keys, {
      algorithms: ['RS256'], issuer: env.ACCESS_ISSUER, audience: env.ACCESS_AUDIENCE,
      requiredClaims: ['exp', 'iat', 'sub'],
    })
    email = payload.email
  } catch {
    throw new ApiError(401, 'Access session is invalid or expired.')
  }
  if (typeof email !== 'string' || email.toLowerCase() !== env.OWNER_EMAIL.toLowerCase()) {
    throw new ApiError(403, 'This journal is restricted to its owner.')
  }
}

async function readChange(request: Request): Promise<{ change: Change; digest: string }> {
  const reader = request.body?.getReader()
  if (!reader) throw new ApiError(400, 'A JSON request body is required.')
  const maxBytes = 1_050_000
  const bytes = new Uint8Array(maxBytes)
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    if (size + value.length > maxBytes) {
      await reader.cancel()
      throw new ApiError(413, 'Request is too large.')
    }
    bytes.set(value, size)
    size += value.length
  }
  const body = bytes.subarray(0, size)
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
  } catch {
    throw new ApiError(400, 'Invalid JSON.')
  }
  if (!record(raw) || !validId(raw.operation) || !validRevision(raw.revision)) {
    throw new ApiError(400, 'Invalid operation or revision.')
  }
  const { revision, operation } = raw
  let change: Change
  if (raw.action === 'delete' && validId(raw.id)) {
    change = { action: 'delete', revision, operation, id: raw.id }
  } else if (raw.action === 'save' && validEntry(raw.entry) && validPlace(raw.place) && raw.entry.placeId === raw.place.id) {
    const photo = raw.photo
    if (photo !== undefined) {
      if (typeof photo !== 'string' || !raw.entry.photo) throw new ApiError(400, 'Invalid photo.')
      try { jpegBytes(photo) } catch { throw new ApiError(400, 'Choose a valid, processed JPEG under 750 KB.') }
    }
    change = { action: 'save', revision, operation, entry: raw.entry, place: raw.place, photo }
  } else {
    throw new ApiError(400, 'Invalid entry, place or action.')
  }
  const hash = await crypto.subtle.digest('SHA-256', body)
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  return { change, digest }
}

async function route(request: Request, env: Env) {
  await authorize(request, env)
  const { pathname } = new URL(request.url)
  if (pathname === '/api/journal' && request.method === 'GET') {
    const store = await openStore(env)
    const { revision, journal } = await store.head()
    return Response.json({ revision, journal })
  }
  if (pathname === '/api/journal' && request.method === 'POST') {
    if (request.headers.get('Origin') !== env.APP_ORIGIN ||
        request.headers.get('Sec-Fetch-Site') === 'cross-site') throw new ApiError(403, 'Write origin rejected.')
    if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') {
      throw new ApiError(415, 'Use application/json.')
    }
    const { change, digest } = await readChange(request)
    const store = await openStore(env)
    const current = await store.head()
    const receipt = current.receipts.find(item => item.operation === change.operation)
    if (receipt?.digest === digest) return Response.json({ revision: current.revision, journal: current.journal })
    if (receipt || current.revision !== change.revision) {
      throw new ApiError(409, 'The journal has changed. Refresh and review your draft.')
    }
    return Response.json(await store.commit(current, change, digest))
  }
  if (pathname.startsWith('/api/photos/') && request.method === 'GET') {
    const id = pathname.slice('/api/photos/'.length)
    if (!validId(id)) throw new ApiError(404, 'Photo not found.')
    const store = await openStore(env)
    const { revision, journal } = await store.head()
    if (!journal.entries.some(entry => entry.id === id && entry.photo)) throw new ApiError(404, 'Photo not found.')
    const file = await store.photo(id, revision)
    if (!file || file.encoding !== 'base64') throw new ApiError(404, 'Photo not found.')
    return new Response(jpegBytes(file.content.replace(/\n/g, '')), { headers: { 'Content-Type': 'image/jpeg' } })
  }
  if (pathname.startsWith('/api/')) throw new ApiError(404, 'API route not found.')
  if (!['GET', 'HEAD'].includes(request.method)) throw new ApiError(405, 'Method not allowed.')
  return env.ASSETS.fetch(request)
}

export default {
  async fetch(request: Request, env: Env) {
    let result: Response
    try {
      result = await route(request, env)
    } catch (error) {
      result = error instanceof ApiError
        ? Response.json({ error: error.message }, { status: error.status })
        : Response.json({ error: 'Journal service is temporarily unavailable.' }, { status: 502 })
    }
    const headers = new Headers(result.headers)
    headers.set('Cache-Control', 'private, no-store')
    headers.set('X-Content-Type-Options', 'nosniff')
    headers.set('Referrer-Policy', 'strict-origin')
    headers.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'")
    return new Response(result.body, { status: result.status, headers })
  },
}
