import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { clock, unitVector } from '../lib/domain.mjs'
import { DailyNotes } from '../lib/notes.mjs'
import { applyConsoleAction, buildGraphPayload, readDiaryByDate, registerStarmapRoutes, STARMAP_PATH } from '../lib/starmap.mjs'
import { MemoryStore } from '../lib/store.mjs'

test('starmap graph excludes embedding blobs, computes edges and lists diary dates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'starmap-test-'))
  try {
    const store = new MemoryStore(':memory:')
    const localClock = clock('Asia/Shanghai')
    const archiveDir = join(dir, 'archive')
    const notes = new DailyNotes({ archive: archiveDir, root: dir, clock: localClock, autoArchive: false })
    const at = Date.parse('2026-12-04T12:00:00+08:00')
    store.remember({ subject: 'zhiyu', category: 'identity', fact_key: 'zhiyu.name', content: '全名沈知鱼', evidence_quote: '全名沈知鱼', evidence_speaker: 'user' }, at)
    const vec = unitVector([1, 0, 0, 0])
    store.insertEpisode({
      id: 'ep1', record_type: 'episode', subject: 'user', content: 'NAI 画了蓝发旗袍立绘',
      occurred_at: at - 3 * 86_400_000, source_date: '2026-12-01', importance: 0.8, emotion_intensity: 0.7,
      tags: ['NAI', '旗袍'], vector: vec, embedding_model: 'test',
    }, { at })
    store.insertEpisode({
      id: 'ep2', record_type: 'episode', subject: 'user', content: 'NAI 调了薄纱光影参数',
      occurred_at: at - 2 * 86_400_000, source_date: '2026-12-02', importance: 0.7, emotion_intensity: 0.5,
      tags: ['NAI', '薄纱'], vector: vec, embedding_model: 'test',
    }, { at })

    const payload = await buildGraphPayload({ store, notes, at, clock: localClock })
    assert.equal(payload.coreNodes.length, 1)
    assert.equal(payload.episodicNodes.length, 2)
    assert.equal('embedding' in payload.episodicNodes[0], false)
    assert.ok(payload.edges.some(e => e.tags.includes('nai')))
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('diary endpoint validates date strictly and blocks traversal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'starmap-diary-'))
  try {
    const localClock = clock('Asia/Shanghai')
    writeFileSync(join(dir, '2026-12-01.md'), '# 2026-12-01\n\n今天很开心。', 'utf8')
    const notes = new DailyNotes({ archive: dir, root: dir, clock: localClock, autoArchive: false })

    const bad = await readDiaryByDate({ notes, date: '../etc/passwd', clock: localClock })
    assert.equal(bad.ok, false)
    assert.equal(bad.status, 400)

    const ok = await readDiaryByDate({ notes, date: '2026-12-01', clock: localClock })
    assert.equal(ok.ok, true)
    assert.equal(ok.segments.length, 1)
    assert.match(ok.segments[0].content, /今天很开心/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('console actions require confirmation and support promote, demote, update-tags and block', () => {
  const store = new MemoryStore(':memory:')
  const at = Date.parse('2026-12-04T12:00:00+08:00')
  store.insertEpisode({
    id: 'ep-a', record_type: 'episode', subject: 'user', content: '家里有两只公猫',
    occurred_at: at, importance: 0.8, tags: ['猫咪'],
  }, { at })

  assert.equal(applyConsoleAction({ store, body: { action: 'promote', memoryId: 'ep-a' }, at }).status, 400)

  const tagRes = applyConsoleAction({ store, body: { action: 'update-tags', memoryId: 'ep-a', tags: '英短, 奶牛猫', confirm: true }, at })
  assert.equal(tagRes.ok, true)
  assert.deepEqual(tagRes.tags, ['英短', '奶牛猫'])

  const proRes = applyConsoleAction({ store, body: { action: 'promote', memoryId: 'ep-a', factKey: 'user.cats', confirm: true }, at })
  assert.equal(proRes.ok, true)
  assert.equal(store.activeCore().length, 1)
  assert.match(store.coreBlock(), /家里有两只公猫/)

  const demRes = applyConsoleAction({ store, body: { action: 'demote', memoryId: proRes.result.id, confirm: true }, at })
  assert.equal(demRes.ok, true)
  assert.equal(store.activeCore().length, 0)
  assert.equal(store.coreBlock(), '')

  const blkRes = applyConsoleAction({ store, body: { action: 'block', memoryId: 'ep-a', confirm: true }, at })
  assert.equal(blkRes.ok, true)
  store.close()
})

test('starmap routes enforce DSH connection authorization', async () => {
  const store = new MemoryStore(':memory:')
  const registered = new Map()
  const ctx = {
    get(key) {
      if (key === 'webServer') return { register: r => { registered.set(r.path, r.handler); return () => registered.delete(r.path) } }
      if (key === 'connection') return { requestRejection: req => (req.authorized ? undefined : 401), authorizeIndex: () => true }
      return null
    },
  }
  const dispose = registerStarmapRoutes({ ctx, store, notes: null, clock: clock('Asia/Shanghai') })
  assert.ok(registered.has(STARMAP_PATH))
  assert.ok(registered.has(`${STARMAP_PATH}/api/graph`))

  let status = 0
  const res = { writeHead(code) { status = code }, end() {} }
  await registered.get(`${STARMAP_PATH}/api/graph`)({ method: 'GET', authorized: false }, res)
  assert.equal(status, 401)

  await registered.get(`${STARMAP_PATH}/api/graph`)({ method: 'GET', authorized: true }, res)
  assert.equal(status, 200)

  dispose()
  store.close()
})
