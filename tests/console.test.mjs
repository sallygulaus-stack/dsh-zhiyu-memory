import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { MemoryEngine } from '../plugin/lib/index.js'
import { registerMemoryConsoleRoutes } from '../plugin/lib/console.js'

function responseRecorder() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.status = status
      this.headers = headers
    },
    end(body = '') {
      this.body = String(body)
    },
  }
}

function contextFor(routes, { auth = true, rejection } = {}) {
  const ctx = {
    get(name) {
      if (name === 'connection' && auth) return {
        requestRejection: () => rejection,
        authorizeIndex(req, res) {
          if (req.browserSession !== false) return true
          res.writeHead(401, {})
          res.end()
          return false
        },
      }
      return name === 'webServer' ? {
        register(route) {
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        },
      } : undefined
    },
  }
  return ctx
}

test('记忆观察面板注册网页和只读数据路由', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-console-'))
  const engine = await new MemoryEngine(root, 6).init()
  await engine.ingest({
    sessionId: 'session-1',
    speaker: 'user',
    text: '我喜欢先看结论。',
    sourceKey: 'console-turn-1',
    occurredAt: '2026-11-22T10:00:00.000Z',
  })
  await engine.ingest({
    sessionId: 'session-1',
    speaker: 'assistant',
    text: '<script>你喜欢先看结论</script>',
    sourceKey: 'console-context-turn',
    sourceKind: 'qq-outbound-message',
    occurredAt: '2026-11-22T10:00:05.000Z',
  })
  const routes = new Map()
  const dispose = registerMemoryConsoleRoutes({ ctx: contextFor(routes), engine })
  assert.ok(routes.has('/companion-memory/console'))
  assert.ok(routes.has('/companion-memory/console/data'))

  const pageResponse = responseRecorder()
  await routes.get('/companion-memory/console').handler({ method: 'GET', url: '/' }, pageResponse)
  assert.equal(pageResponse.status, 200)
  assert.match(pageResponse.headers['content-type'], /text\/html/)
  assert.match(pageResponse.body, /小鱼记忆观察/u)
  assert.match(pageResponse.body, /来源与状态/u)
  assert.match(pageResponse.body, /自动注入命中/u)
  assert.match(pageResponse.body, /分类概览|事实|偏好/u)
  assert.match(pageResponse.body, /<option value="daily">日常记忆<\/option>/u)
  assert.match(pageResponse.body, /日常/u)

  const dataResponse = responseRecorder()
  await routes.get('/companion-memory/console/data').handler({ method: 'GET', url: '/' }, dataResponse)
  assert.equal(dataResponse.status, 200)
  const data = JSON.parse(dataResponse.body)
  assert.equal(data.memories.length, 1)
  assert.equal(data.memories[0].evidence, '我喜欢先看结论。')
  assert.equal(data.memories[0].context.at(-1).text, '<script>你喜欢先看结论</script>')
  assert.equal(data.memories[0].subcategory, 'response-format')
  assert.equal(data.memories[0].occurredAt, '2026-11-22T10:00:00.000Z')
  assert.equal(data.stats.categoryCounts.preference, 1)
  assert.equal(data.stats.subcategoryCounts['preference:response-format'], 1)
  assert.equal(data.stats.autoInjectHitCount, 0)
  assert.ok(data.stats.storageBytes >= 0)
  dispose()
  assert.equal(routes.size, 0)
})

test('记忆观察面板显示日常保留层与自动晋升信息', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-console-daily-'))
  const engine = await new MemoryEngine(root, 6).init()
  await engine.ingest({
    sessionId: 'daily-console-1',
    speaker: 'user',
    text: '今晚一起看神舟发射吧。',
    sourceKey: 'daily-console-1',
    occurredAt: '2026-11-22T10:00:00.000Z',
  })
  await engine.ingest({
    sessionId: 'daily-console-2',
    speaker: 'user',
    text: '今晚一起看神舟发射吧。',
    sourceKey: 'daily-console-2',
    occurredAt: '2026-11-23T10:00:00.000Z',
  })
  const routes = new Map()
  registerMemoryConsoleRoutes({ ctx: contextFor(routes), engine })
  const pageResponse = responseRecorder()
  await routes.get('/companion-memory/console').handler({ method: 'GET', url: '/' }, pageResponse)
  assert.match(pageResponse.body, /日常记忆/u)
  assert.match(pageResponse.body, /已自动晋升/u)
  assert.match(pageResponse.body, /日常到期/u)
  const dataResponse = responseRecorder()
  await routes.get('/companion-memory/console/data').handler({ method: 'GET', url: '/' }, dataResponse)
  const data = JSON.parse(dataResponse.body)
  assert.equal(data.stats.dailyMemories, 0)
  assert.equal(data.stats.promotedMemories, 1)
  assert.equal(data.memories[0].promotionState, 'promoted')
})

test('记忆观察面板分类卡片的数字、子类和点击结果不混入日常层', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-console-layers-'))
  const engine = await new MemoryEngine(root, 6).init()
  await engine.ingest({ sessionId: 's1', speaker: 'user', text: '我住在上海市。', forcedKind: 'fact' })
  const daily = await engine.ingest({
    sessionId: 's1', speaker: 'user', text: '我正在测试宽带。', writeMode: 'auto',
    historicalTimeBasis: 'snapshot-captured-at',
  })
  await engine.ingest({
    sessionId: 's1',
    speaker: 'assistant',
    text: '<script>宽带测试结果在这里</script>',
    sourceKey: 'daily-context',
    sourceKind: 'qq-outbound-message',
  })
  await engine.correct(daily.memory.id, { subcategory: 'daily-only' })
  await engine.ingest({ sessionId: 's1', speaker: 'user', text: '我们一起练过钢琴。', forcedKind: 'relationship' })
  await engine.ingest({
    sessionId: 's1',
    speaker: 'user',
    text: '我们一起学着调音。',
    writeMode: 'auto',
  })
  const routes = new Map()
  registerMemoryConsoleRoutes({ ctx: contextFor(routes), engine })
  const page = responseRecorder()
  const data = responseRecorder()
  await routes.get('/companion-memory/console').handler({ method: 'GET', url: '/' }, page)
  await routes.get('/companion-memory/console/data').handler({ method: 'GET', url: '/' }, data)
  const payload = JSON.parse(data.body)
  assert.equal(payload.stats.categoryCounts.fact, 2)
  assert.equal(payload.stats.durableCategoryCounts.fact, 1)
  assert.equal(payload.stats.durableCategoryCounts.relationship, 1)
  assert.equal(payload.stats.durableSubcategoryCounts['fact:daily-only'], undefined)
  assert.match(page.body, /来源对话片段 · 上下文旁证/u)

  const ids = ['search', 'kind', 'retention', 'categories', 'stats', 'list', 'detail', 'count', 'status', 'events', 'refresh', 'auto']
  const elements = Object.fromEntries(ids.map((id) => [id, { value: '', innerHTML: '', querySelectorAll: () => [] }]))
  let buttons, rows
  elements.categories.querySelectorAll = () => buttons = Array.from(
    elements.categories.innerHTML.matchAll(/data-retention="([^"]+)" data-kind="([^"]*)"/gu),
    ([, retention, kind]) => ({ dataset: { retention, kind } }),
  )
  elements.list.querySelectorAll = () => rows = Array.from(
    elements.list.innerHTML.matchAll(/data-id="([^"]+)"/gu),
    ([, id]) => ({ dataset: { id } }),
  )
  await runInNewContext(page.body.match(/<script>([\s\S]*)<\/script>/u)[1], {
    URLSearchParams,
    location: { search: '' },
    document: { getElementById: (id) => elements[id] },
    fetch: async () => ({ ok: true, json: async () => payload }),
  })
  assert.match(elements.categories.innerHTML, /事实<\/span><\/div><strong>1<\/strong>/u)
  assert.match(elements.categories.innerHTML, /关系<\/span><\/div><strong>1<\/strong>/u)
  assert.match(elements.categories.innerHTML, /日常<\/span><\/div><strong>2<\/strong>/u)
  assert.doesNotMatch(elements.categories.innerHTML, /daily-only/u)
  buttons.find((button) => button.dataset.retention === 'daily').onclick()
  assert.equal(rows.length, 2)
  assert.doesNotMatch(elements.list.innerHTML, /上海市|练过钢琴/u)
  rows.find((row) => row.dataset.id === daily.memory.id).onclick()
  assert.match(elements.detail.innerHTML, /测试宽带/u)
  assert.match(elements.detail.innerHTML, /上下文旁证，不是记忆事实/u)
  assert.match(elements.detail.innerHTML, /记忆原话 · 用户/u)
  assert.match(elements.detail.innerHTML, /&lt;script&gt;宽带测试结果在这里&lt;\/script&gt;/u)
  assert.doesNotMatch(elements.detail.innerHTML, /<script>宽带测试结果在这里<\/script>/u)
  assert.match(elements.detail.innerHTML, /收录时间/u)
  buttons.find((button) => button.dataset.kind === 'fact').onclick()
  assert.equal(elements.retention.value, 'durable')
  assert.equal(rows.length, 1)
  assert.match(elements.list.innerHTML, /上海市/u)
  assert.doesNotMatch(elements.detail.innerHTML, /测试宽带/u)
  buttons.find((button) => button.dataset.kind === 'relationship').onclick()
  assert.match(elements.list.innerHTML, /练过钢琴/u)
  assert.doesNotMatch(elements.list.innerHTML, /学着调音/u)
  elements.retention.value = ''
  elements.retention.onchange()
  assert.equal(rows.length, 2)
})

test('记忆观察面板未经 DSH 浏览器鉴权不读取记忆数据', async () => {
  const routes = new Map()
  registerMemoryConsoleRoutes({ ctx: contextFor(routes, { auth: false }), engine: null })
  assert.equal(routes.size, 0)
  for (const [options, expected] of [[{}, 401], [{ rejection: 401 }, 401], [{ rejection: 403 }, 403]]) {
    registerMemoryConsoleRoutes({ ctx: contextFor(routes, options), engine: null })
    for (const route of routes.values()) {
      const res = responseRecorder()
      await route.handler({ method: 'GET', browserSession: false }, res)
      assert.equal(res.status, expected)
    }
  }
})

test('记忆观察面板拒绝写请求，不提供未确认的修改入口', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-console-readonly-'))
  const engine = await new MemoryEngine(root, 6).init()
  const routes = new Map()
  registerMemoryConsoleRoutes({ ctx: contextFor(routes), engine })
  const response = responseRecorder()
  await routes.get('/companion-memory/console/data').handler({ method: 'POST', url: '/' }, response)
  assert.equal(response.status, 405)
  assert.deepEqual(JSON.parse(response.body), { error: 'method-not-allowed' })
})

test('记忆观察面板将软删除条目隔离到已删除分区，不堆积在默认活跃列表', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-console-deleted-'))
  const engine = await new MemoryEngine(root, 6).init()
  await engine.ingest({ sessionId: 's1', speaker: 'user', text: '这条会保留在活跃列表。', forcedKind: 'fact' })
  const doomed = await engine.ingest({ sessionId: 's1', speaker: 'user', text: '这条会被移入已删除分区。', forcedKind: 'fact' })
  await engine.forget(doomed.memory.id, false, 'soft-delete')

  const routes = new Map()
  registerMemoryConsoleRoutes({ ctx: contextFor(routes), engine })
  const page = responseRecorder()
  const data = responseRecorder()
  await routes.get('/companion-memory/console').handler({ method: 'GET', url: '/' }, page)
  await routes.get('/companion-memory/console/data').handler({ method: 'GET', url: '/' }, data)
  const payload = JSON.parse(data.body)

  const ids = ['search', 'kind', 'retention', 'categories', 'stats', 'list', 'detail', 'count', 'status', 'events', 'refresh', 'auto']
  const elements = Object.fromEntries(ids.map((id) => [id, { value: '', innerHTML: '', querySelectorAll: () => [] }]))
  let buttons = []
  elements.categories.querySelectorAll = () => buttons = Array.from(
    elements.categories.innerHTML.matchAll(/data-retention="([^"]+)" data-kind="([^"]*)"/gu),
    ([, retention, kind]) => ({ dataset: { retention, kind } }),
  )
  await runInNewContext(page.body.match(/<script>([\s\S]*)<\/script>/u)[1], {
    URLSearchParams,
    location: { search: '' },
    document: { getElementById: (id) => elements[id] },
    fetch: async () => ({ ok: true, json: async () => payload }),
  })
  assert.match(elements.list.innerHTML, /保留在活跃列表/u)
  assert.doesNotMatch(elements.list.innerHTML, /移入已删除分区/u)
  assert.match(elements.categories.innerHTML, /已删除<\/span><\/div><strong>1<\/strong>/u)
  buttons.find((button) => button.dataset.retention === 'deleted').onclick()
  assert.match(elements.list.innerHTML, /移入已删除分区/u)
  assert.doesNotMatch(elements.list.innerHTML, /保留在活跃列表/u)
})

test('记忆观察面板支持带确认的软删除/恢复与自定义整理模型配置（密钥脱敏）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-console-actions-'))
  const engine = await new MemoryEngine(root, 6).init()
  const saved = await engine.ingest({ sessionId: 's1', speaker: 'user', text: '测试可删除可恢复记忆。', forcedKind: 'fact' })
  const routes = new Map()
  registerMemoryConsoleRoutes({ ctx: contextFor(routes), engine })

  const unconfirmed = responseRecorder()
  await routes.get('/companion-memory/console/action').handler({
    method: 'POST',
    body: { action: 'soft-delete', memoryId: saved.memory.id },
  }, unconfirmed)
  assert.equal(unconfirmed.status, 400)

  const delRes = responseRecorder()
  await routes.get('/companion-memory/console/action').handler({
    method: 'POST',
    body: { action: 'soft-delete', memoryId: saved.memory.id, confirm: true },
  }, delRes)
  assert.equal(delRes.status, 200)
  assert.equal(engine.memories.get(saved.memory.id).status, 'deleted')

  const restoreRes = responseRecorder()
  await routes.get('/companion-memory/console/action').handler({
    method: 'POST',
    body: { action: 'restore', memoryId: saved.memory.id, confirm: true },
  }, restoreRes)
  assert.equal(restoreRes.status, 200)
  assert.equal(engine.memories.get(saved.memory.id).status, 'active')

  const saveCfg = responseRecorder()
  await routes.get('/companion-memory/console/llm-config').handler({
    method: 'POST',
    body: {
      action: 'save',
      mode: 'custom',
      baseUrl: 'https://example.invalid/v1',
      model: 'test-model',
      apiKey: 'sk-secret-1234567890',
    },
  }, saveCfg)
  assert.equal(saveCfg.status, 200)
  const cfgPayload = JSON.parse(saveCfg.body)
  assert.equal(cfgPayload.llmConfig.mode, 'custom')
  assert.equal(cfgPayload.llmConfig.hasApiKey, true)
  assert.doesNotMatch(saveCfg.body, /sk-secret-1234567890/)

  const restarted = await new MemoryEngine(root, 6).init()
  assert.equal(restarted.llmConfig.mode, 'custom')
  assert.equal(restarted.llmConfig.model, 'test-model')
  assert.equal(restarted.llmConfig.apiKey, 'sk-secret-1234567890')
})
