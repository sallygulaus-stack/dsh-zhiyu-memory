import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { clock, unitVector } from '../lib/domain.mjs'
import { DailyNotes } from '../lib/notes.mjs'
import { applyConsoleAction, buildGraphPayload, readDiaryByDate, readStarmapBgm, registerStarmapRoutes, STARMAP_PATH } from '../lib/starmap.mjs'
import { renderStarmapPage } from '../lib/starmap-ui.mjs'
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
  let headers = {}
  let endedBody = null
  const res = {
    writeHead(code, h = {}) { status = code; headers = h },
    end(chunk) { endedBody = chunk },
  }
  await registered.get(`${STARMAP_PATH}/api/graph`)({ method: 'GET', authorized: false }, res)
  assert.equal(status, 401)

  await registered.get(`${STARMAP_PATH}/api/graph`)({ method: 'GET', authorized: true }, res)
  assert.equal(status, 200)

  assert.ok(registered.has(`${STARMAP_PATH}/api/bgm`))
  await registered.get(`${STARMAP_PATH}/api/bgm`)({ method: 'GET', authorized: false }, res)
  assert.equal(status, 401)

  await registered.get(`${STARMAP_PATH}/api/bgm`)({ method: 'GET', authorized: true }, res)
  assert.equal(status, 200)
  assert.equal(headers['content-type'], 'audio/mpeg')
  assert.ok(Buffer.isBuffer(endedBody) && endedBody.length > 100_000)

  dispose()
  store.close()
})

test('starmap UI inline script parses cleanly and includes immersive mode & BGM controls', async () => {
  const bgm = await readStarmapBgm()
  assert.ok(Buffer.isBuffer(bgm) && bgm.length > 100_000)

  const html = renderStarmapPage({ apiBase: '/__starmap/api' })
  assert.match(html, /id="btnImmersive"/)
  assert.match(html, /id="immersiveBar"/)
  assert.match(html, /Dreams Become Real/)
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
  assert.ok(scriptMatch, 'inline script block must exist')
  // Syntax-check the emitted browser script
  assert.doesNotThrow(() => new Function(scriptMatch[1]))
})

test('starmap graph caps edge density smoothly on large memory datasets', async () => {
  const store = new MemoryStore(':memory:')
  const localClock = clock('Asia/Shanghai')
  const at = Date.parse('2026-12-09T12:00:00+08:00')
  const themes = [
    '星海', '画画', '散步', '唱歌', '猫咪', '咖啡', '电影', '夜聊',
    '做饭', '游戏', '旅行', '代码', '钢琴', '拍照', '手账', '鲜花',
    '晚风', '烘焙', '读书', '海边', '雨夜', '露营', '耳机', '星空',
  ]
  for (let i = 0; i < 600; i++) {
    const t1 = themes[i % themes.length]
    const t2 = themes[(i + 5) % themes.length]
    const tags = i % 3 === 0 ? [t1, t2, '泛词日常'] : [t1, t2]
    store.insertEpisode({
      id: `ep-bulk-${i}`, record_type: 'episode', subject: i % 3 === 0 ? 'shared' : 'user',
      content: `第 ${i} 条星海记忆关于 ${t1} 和 ${t2}`,
      occurred_at: at - i * 3600_000, source_date: '2026-12-01',
      importance: 0.3 + (i % 7) * 0.1, emotion_intensity: 0.2 + (i % 5) * 0.15,
      tags,
    }, { at })
  }
  const payload = await buildGraphPayload({ store, notes: null, at, clock: localClock })
  assert.equal(payload.episodicNodes.length, 600)
  assert.ok(payload.edges.length > 0 && payload.edges.length <= 2600)
  assert.ok(payload.topTags.length >= 10)
  assert.ok(!payload.topTags.some(t => t.tag === '泛词日常'))
  store.close()
})
