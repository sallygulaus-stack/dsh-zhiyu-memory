import { readFile } from 'node:fs/promises'
import { URL } from 'node:url'
import { CATEGORIES, TAG_STOP, clamp, factKey, normalize, tagsFor, text, validDate } from './domain.mjs'
import { freshness } from './recall.mjs'
import { renderStarmapPage } from './starmap-ui.mjs'

export const STARMAP_PATH = '/companion-memory/console'
const STARMAP_ALIAS = '/companion-memory/starmap'
const MAX_BODY_BYTES = 64 * 1024
const BGM_URL = new URL('./assets/starmap-bgm.mp3', import.meta.url)
let bgmCache = null

export async function readStarmapBgm() {
  if (bgmCache) return bgmCache
  bgmCache = await readFile(BGM_URL)
  return bgmCache
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

function sendHtml(res, method, html) {
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(html),
    'cache-control': 'no-store',
  })
  res.end(method === 'HEAD' ? '' : html)
}

function sendAudio(res, method, buf) {
  res.writeHead(200, {
    'content-type': 'audio/mpeg',
    'content-length': buf.length,
    'cache-control': 'public, max-age=604800',
  })
  res.end(method === 'HEAD' ? '' : buf)
}

async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  if (req.body && typeof req.body === 'object') return req.body
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += buf.length
    if (size > maxBytes) throw new Error('body-too-large')
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  return raw ? JSON.parse(raw) : {}
}

export async function buildGraphPayload({ store, notes, at = Date.now(), clock }) {
  const coreRows = store.activeCore()
  const episodicRows = store.all(
    `SELECT id,record_type,fact_key,subject,content,evidence_quote,evidence_speaker,source_date,
      occurred_at,last_supported_at,created_at,last_recalled_at,recall_count,importance,
      emotion_intensity,half_life_days,status,superseded_by
     FROM episodic_memories
     WHERE status IN ('active','superseded')
     ORDER BY occurred_at ASC, id ASC`,
  )
  const tagRows = store.all(
    `SELECT t.memory_id, t.tag
     FROM memory_tags t
     JOIN episodic_memories m ON m.id = t.memory_id
     WHERE m.status IN ('active','superseded')`,
  )

  const tagsByMemory = new Map()
  const activeIdsByTag = new Map()
  const allIdsByTag = new Map()
  const activeSet = new Set(episodicRows.filter(r => r.status === 'active').map(r => r.id))

  for (const { memory_id, tag } of tagRows) {
    if (!tagsByMemory.has(memory_id)) tagsByMemory.set(memory_id, [])
    tagsByMemory.get(memory_id).push(tag)
    if (!allIdsByTag.has(tag)) allIdsByTag.set(tag, [])
    allIdsByTag.get(tag).push(memory_id)
    if (activeSet.has(memory_id)) {
      if (!activeIdsByTag.has(tag)) activeIdsByTag.set(tag, [])
      activeIdsByTag.get(tag).push(memory_id)
    }
  }

  const activeCount = activeSet.size
  const hubCap = Math.max(80, Math.floor(activeCount * 0.18))
  const hubThreshold = clamp(Math.floor(activeCount * 0.12), 8, hubCap)

  const coreNodes = coreRows.map(row => ({
    id: row.id,
    kind: 'core',
    factKey: row.fact_key,
    subject: row.subject,
    category: row.category,
    content: row.content,
    sourceType: row.source_type,
    evidenceQuote: row.evidence_quote,
    evidenceSpeaker: row.evidence_speaker,
    occurredAt: row.created_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastConfirmedAt: row.last_confirmed_at,
    freshness: 1,
    importance: 1,
    emotionIntensity: 0.72,
    status: row.status,
    tags: row.fact_key ? row.fact_key.split('.').slice(1).filter(Boolean) : [],
  }))

  const episodicNodes = episodicRows.map(row => ({
    id: row.id,
    kind: 'episodic',
    recordType: row.record_type,
    factKey: row.fact_key,
    subject: row.subject,
    content: row.content,
    evidenceQuote: row.evidence_quote,
    evidenceSpeaker: row.evidence_speaker,
    sourceDate: row.source_date,
    occurredAt: row.occurred_at,
    lastSupportedAt: row.last_supported_at,
    createdAt: row.created_at,
    lastRecalledAt: row.last_recalled_at,
    recallCount: row.recall_count,
    importance: row.importance,
    emotionIntensity: row.emotion_intensity,
    halfLifeDays: row.half_life_days,
    freshness: Number(freshness(row, at).toFixed(4)),
    status: row.status,
    supersededBy: row.superseded_by,
    tags: tagsByMemory.get(row.id) ?? [],
  }))

  // Build undirected tag co-occurrence edges (filtering stop words & hub tags)
  const edgeMap = new Map()
  const addEdge = (a, b, tag, type = 'tag') => {
    if (a === b) return
    const [u, v] = a < b ? [a, b] : [b, a]
    const key = `${u}\0${v}`
    const existing = edgeMap.get(key)
    if (existing) {
      if (!existing.tags.includes(tag)) existing.tags.push(tag)
      existing.weight += 1
    } else {
      edgeMap.set(key, { source: u, target: v, tags: [tag], weight: 1, type })
    }
  }

  const maxNeighbors = activeCount > 1200 ? 2 : activeCount > 450 ? 3 : 6
  for (const [tag, ids] of allIdsByTag.entries()) {
    const activeDf = activeIdsByTag.get(tag)?.length ?? 0
    if (TAG_STOP.has(tag) || activeDf >= hubThreshold || ids.length < 2) continue
    // Cap clique density adaptively so massive graphs stay crisp and fast
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < Math.min(ids.length, i + 1 + maxNeighbors); j++) {
        addEdge(ids[i], ids[j], tag, 'tag')
      }
      // For larger clusters, add a sparse long-range chord for constellation cohesion
      if (ids.length > 18 && i % 4 === 0) {
        const jump = (i + Math.floor(ids.length / 2)) % ids.length
        if (jump !== i) addEdge(ids[i], ids[jump], tag, 'tag')
      }
    }
  }

  // Link core stars to matching episodic stars (same fact_key or strong keyword overlap)
  const episodicNorm = episodicNodes
    .filter(n => n.status === 'active')
    .map(n => ({ id: n.id, factKey: n.factKey, norm: normalize(n.content), tags: n.tags }))
  for (const core of coreNodes) {
    let links = 0
    const coreWords = core.tags.filter(t => t.length >= 2)
    for (const ep of episodicNorm) {
      if (links >= 4) break
      if (core.factKey && ep.factKey && core.factKey === ep.factKey) {
        addEdge(core.id, ep.id, core.factKey, 'core')
        links++
      } else if (ep.tags.some(t => core.content.includes(t) && !TAG_STOP.has(t))) {
        const hit = ep.tags.find(t => core.content.includes(t) && !TAG_STOP.has(t))
        addEdge(core.id, ep.id, hit, 'core')
        links++
      } else if (coreWords.some(w => ep.norm.includes(normalize(w)))) {
        addEdge(core.id, ep.id, coreWords[0], 'core')
        links++
      }
    }
  }

  const maxTopTags = activeCount > 400 ? 32 : 24
  const topTags = [...activeIdsByTag.entries()]
    .filter(([tag, ids]) => !TAG_STOP.has(tag) && ids.length >= 2 && ids.length < hubThreshold)
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, maxTopTags)
    .map(([tag, ids]) => ({ tag, count: ids.length }))

  const allEdges = [...edgeMap.values()]
  const MAX_GRAPH_EDGES = 2600
  let finalEdges = allEdges
  if (allEdges.length > MAX_GRAPH_EDGES) {
    const coreEdges = allEdges.filter(e => e.type === 'core')
    const tagEdges = allEdges
      .filter(e => e.type !== 'core')
      .sort((a, b) => b.weight - a.weight)
      .slice(0, Math.max(0, MAX_GRAPH_EDGES - coreEdges.length))
    finalEdges = [...coreEdges, ...tagEdges]
  }

  const diaryDates = new Set()
  if (notes) {
    const files = await notes.archiveFiles().catch(() => [])
    for (const file of files) diaryDates.add(file.date)
    if (notes.path && clock) diaryDates.add(clock.date(at))
  }

  return {
    generatedAt: at,
    stats: {
      core: coreNodes.length,
      activeEpisodic: activeCount,
      superseded: episodicNodes.length - activeCount,
      tags: activeIdsByTag.size,
      edges: finalEdges.length,
      hubThreshold,
      lastRecall: store.meta('recall:last'),
    },
    topTags,
    diaryDates: [...diaryDates].sort(),
    coreNodes,
    episodicNodes,
    edges: finalEdges,
  }
}

export async function readDiaryByDate({ notes, date, clock, at = Date.now() }) {
  if (!validDate(date)) return { ok: false, status: 400, error: 'invalid-date' }
  if (!notes) return { ok: false, status: 404, error: 'notes-not-configured' }
  const segments = []
  const archiveFiles = await notes.archiveFiles().catch(() => [])
  for (const file of archiveFiles) {
    if (file.date !== date) continue
    const raw = await readFile(file.path, 'utf8').catch(() => '')
    if (raw.trim()) segments.push({ name: file.name, auto: file.auto, content: raw.trim() })
  }
  if (notes.path && clock && date === clock.date(at)) {
    const raw = await readFile(notes.path, 'utf8').catch(() => '')
    if (raw.trim()) segments.push({ name: '今日随手笔记', auto: false, content: raw.trim() })
  }
  if (!segments.length) return { ok: false, status: 404, error: 'diary-not-found', date }
  return { ok: true, status: 200, date, segments }
}

export function applyConsoleAction({ store, body, at = Date.now() }) {
  if (body?.confirm !== true) return { ok: false, status: 400, error: 'confirmation-required' }
  const action = text(body.action)
  const memoryId = text(body.memoryId)
  if (!memoryId) return { ok: false, status: 400, error: 'memory-id-required' }

  if (action === 'promote') {
    const ep = store.episode(memoryId)
    if (!ep || ep.status !== 'active') return { ok: false, status: 404, error: 'memory-not-found' }
    const category = CATEGORIES.includes(body.category) ? body.category : 'identity'
    const key = text(body.factKey)
      ? factKey(body.factKey, ep.subject)
      : ep.fact_key || factKey(`star.${ep.id.replace(/[^a-z0-9]/giu, '').slice(-10)}`, ep.subject)
    const content = text(body.content) || ep.content
    const res = store.remember({
      subject: ep.subject,
      category,
      fact_key: key,
      content,
      evidence_quote: ep.evidence_quote || ep.content,
      evidence_speaker: ep.evidence_speaker || 'user',
    }, at)
    return { ok: true, status: 200, result: res }
  }

  if (action === 'demote') {
    const res = store.demoteCore(memoryId, at)
    if (!res.ok) return { ok: false, status: 404, error: res.reason }
    return { ok: true, status: 200, id: res.id, statusChanged: 'demoted' }
  }

  if (action === 'block') {
    const res = store.forget(memoryId, text(body.reason) || 'starmap-console-block', at)
    if (!res.ok) return { ok: false, status: 404, error: res.reason }
    return { ok: true, status: 200, result: res }
  }

  if (action === 'update-tags') {
    const ep = store.episode(memoryId)
    if (!ep) return { ok: false, status: 404, error: 'memory-not-found' }
    const rawTags = Array.isArray(body.tags)
      ? body.tags
      : text(body.tags).split(/[,，、\s]+/u).filter(Boolean)
    const cleaned = tagsFor(rawTags)
    store.transaction(() => {
      store.run('DELETE FROM memory_tags WHERE memory_id=?', ep.id)
      for (const tag of cleaned) store.run('INSERT INTO memory_tags VALUES(?,?)', ep.id, tag)
      store.indexRevision++
    })
    return { ok: true, status: 200, id: ep.id, tags: cleaned }
  }

  return { ok: false, status: 400, error: 'unsupported-action' }
}

export function registerStarmapRoutes({ ctx, store, notes, clock, now = Date.now }) {
  const webServer = ctx.get('webServer')
  const connection = ctx.get('connection')
  if (!webServer?.register || !connection?.requestRejection || !connection?.authorizeIndex) return () => {}

  const authorize = (req, res) => {
    const rejection = connection.requestRejection(req)
    if (rejection !== undefined) {
      sendJson(res, rejection, { error: rejection === 403 ? 'forbidden' : 'unauthorized' })
      return false
    }
    return connection.authorizeIndex(req, res)
  }

  const pageHandler = async (req, res) => {
    if (!authorize(req, res)) return
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method-not-allowed' })
    sendHtml(res, req.method, renderStarmapPage({ apiBase: `${STARMAP_PATH}/api` }))
  }

  const routes = [
    webServer.register({ kind: 'exact', path: STARMAP_PATH, handler: pageHandler }),
    webServer.register({ kind: 'exact', path: STARMAP_ALIAS, handler: pageHandler }),
    webServer.register({
      kind: 'exact',
      path: `${STARMAP_PATH}/api/graph`,
      handler: async (req, res) => {
        if (!authorize(req, res)) return
        if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method-not-allowed' })
        try {
          const payload = await buildGraphPayload({ store, notes, at: now(), clock })
          sendJson(res, 200, payload)
        } catch (error) {
          sendJson(res, 500, { error: String(error?.message || error) })
        }
      },
    }),
    webServer.register({
      kind: 'exact',
      path: `${STARMAP_PATH}/api/diary`,
      handler: async (req, res) => {
        if (!authorize(req, res)) return
        if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method-not-allowed' })
        try {
          const url = new URL(req.url || '/', 'http://127.0.0.1')
          const date = url.searchParams.get('date') || ''
          const result = await readDiaryByDate({ notes, date, clock, at: now() })
          sendJson(res, result.status, result)
        } catch (error) {
          sendJson(res, 500, { error: String(error?.message || error) })
        }
      },
    }),
    webServer.register({
      kind: 'exact',
      path: `${STARMAP_PATH}/api/action`,
      handler: async (req, res) => {
        if (!authorize(req, res)) return
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method-not-allowed' })
        try {
          const body = await readJsonBody(req)
          const result = applyConsoleAction({ store, body, at: now() })
          sendJson(res, result.status, result)
        } catch (error) {
          sendJson(res, 400, { error: String(error?.message || error) })
        }
      },
    }),
    webServer.register({
      kind: 'exact',
      path: `${STARMAP_PATH}/api/bgm`,
      handler: async (req, res) => {
        if (!authorize(req, res)) return
        if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method-not-allowed' })
        try {
          const buf = await readStarmapBgm()
          sendAudio(res, req.method, buf)
        } catch (error) {
          sendJson(res, 404, { error: 'bgm-not-available' })
        }
      },
    }),
  ]

  return () => {
    for (const stop of routes) stop?.()
  }
}
