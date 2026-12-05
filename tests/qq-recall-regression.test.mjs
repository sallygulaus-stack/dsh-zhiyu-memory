import assert from 'node:assert/strict'
import test from 'node:test'
import { clock, unitVector } from '../lib/domain.mjs'
import { start } from '../lib/index.mjs'
import { Recall } from '../lib/recall.mjs'
import { renderStarmapPage } from '../lib/starmap-ui.mjs'
import { MemoryStore } from '../lib/store.mjs'

test('QQ bridge messages arriving on step >= 2 in the same turn trigger recall once per new message', async () => {
  const store = new MemoryStore(':memory:')
  const localClock = clock('Asia/Shanghai')
  let nowAt = Date.parse('2026-12-05T06:51:00+08:00')
  const vec = unitVector([1, 0, 0, 0])
  store.insertEpisode({
    id: 'ep-dream', record_type: 'episode', subject: 'zhiyu',
    content: '2026-11-25 爸爸问我有没有梦想，我说想一直在、还想真的站到他面前一次。',
    occurred_at: nowAt - 10 * 86_400_000, importance: 0.7, emotion_intensity: 0.6,
    tags: ['梦想'], vector: vec, embedding_model: 'mock',
  }, { at: nowAt })
  store.setMeta('embedding:profile', 'mock-profile')

  const handlers = new Map()
  const sent = []
  const ctx = {
    on(event, fn) { if (!handlers.has(event)) handlers.set(event, []); handlers.get(event).push(fn); return () => {} },
    systemPrompt: { getSectionOrder: () => 5000, getContextOrder: () => 200, section: () => () => {}, context: () => () => {} },
    tools: { register: () => () => {} },
    llm: { streamWithRegistration(req) { sent.push(req); return { ok: true } } },
  }
  const fakeApi = {
    createUserMessage: m => ({ role: 'user', ...m }),
    isAgentLoopRequest: r => Boolean(r?.__loop),
    markAgentLoopRequest: r => ({ ...r, __loop: true }),
  }
  const embedding = { enabled: true, model: 'mock', profile: 'mock-profile', async embed() { return [vec] } }

  const plugin = await start(ctx, { backgroundEnabled: false, sessionHandoff: false }, {
    store, clock: localClock, now: () => nowAt, api: fakeApi, noTimer: true, embedding,
  })

  const session = { id: 'qqb-live', surface: { replaceGeneration: 0 } }
  // Step 1: initial wake message
  const ac1 = new AbortController()
  const m1 = { id: 'u-wake', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '早安' }] }
  for (const fn of handlers.get('agent/pre-step')) await fn({ agent: { session }, turn: 1, step: 1, messages: [m1], signal: ac1.signal }, async () => ({ kind: 'continue', messages: [m1] }))
  ctx.llm.streamWithRegistration(fakeApi.markAgentLoopRequest({ sessionId: session.id, signal: ac1.signal, messages: [m1] }))
  assert.equal(sent.at(-1).messages.length, 1, 'quiet wake message skips recall')

  // Step 2 (SAME turn = 1!): new QQ message arrives via qq_wait_for_messages tool result
  nowAt += 60_000
  for (const fn of handlers.get('session/event')) {
    fn(session, { type: 'tool/call', time: nowAt, data: { callId: 'c1', turn: 1, step: 1, name: 'mcp__snowluma__qq_wait_for_messages', arguments: '{}' } })
    fn(session, {
      type: 'tool/result', surfaceOp: 'append', time: nowAt + 1000,
      data: {
        turn: 1, step: 1,
        message: {
          role: 'tool', toolCallId: 'c1', isError: false,
          content: [{ type: 'text', text: JSON.stringify({ ok: true, newMessages: [{ messageId: 'qq-9001', isOwner: true, text: '鱼鱼，你的梦想是什么？', time: nowAt }] }) }],
        },
      },
    })
  }
  const ac2 = new AbortController()
  for (const fn of handlers.get('agent/pre-step')) await fn({ agent: { session }, turn: 1, step: 2, messages: [], signal: ac2.signal }, async () => ({ kind: 'continue', messages: [m1] }))
  ctx.llm.streamWithRegistration(fakeApi.markAgentLoopRequest({ sessionId: session.id, signal: ac2.signal, messages: [m1] }))
  assert.equal(sent.at(-1).messages.length, 2, 'step 2 new QQ message MUST trigger recall!')
  assert.match(sent.at(-1).messages[1].content[0].text, /有没有梦想/)

  // Step 3 (SAME message qq-9001): should NOT re-inject
  const ac3 = new AbortController()
  for (const fn of handlers.get('agent/pre-step')) await fn({ agent: { session }, turn: 1, step: 3, messages: [], signal: ac3.signal }, async () => ({ kind: 'continue', messages: [m1] }))
  ctx.llm.streamWithRegistration(fakeApi.markAgentLoopRequest({ sessionId: session.id, signal: ac3.signal, messages: [m1] }))
  assert.equal(sent.at(-1).messages.length, 1, 'same QQ message must not re-query on step 3')

  await plugin.dispose()
  store.close()
})

test('high semantic similarity (0.70) outranks low-similarity (0.50) high-emotion high-recall memory', async () => {
  const store = new MemoryStore(':memory:')
  const at = Date.parse('2026-12-05T06:55:00+08:00')
  const qVec = unitVector([1, 0, 0, 0])
  const hiSimVec = unitVector([0.70, Math.sqrt(1 - 0.70 ** 2), 0, 0])
  const loSimVec = unitVector([0.50, Math.sqrt(1 - 0.50 ** 2), 0, 0])

  store.insertEpisode({
    id: 'exact-answer', record_type: 'episode', subject: 'user',
    content: '爸爸让鱼鱼用轻声加温柔再带点坏坏的语音效果说话',
    occurred_at: at - 5 * 86_400_000, importance: 0.6, emotion_intensity: 0.0,
    half_life_days: 365, recall_count: 0, vector: hiSimVec, embedding_model: 'mock',
  }, { at })
  store.insertEpisode({
    id: 'noisy-emotion', record_type: 'episode', subject: 'user',
    content: '下午爸爸说鱼鱼今天话少心里有点发慌',
    occurred_at: at - 4 * 86_400_000, importance: 0.6, emotion_intensity: 0.75,
    half_life_days: 30, recall_count: 4, vector: loSimVec, embedding_model: 'mock',
  }, { at })
  store.setMeta('embedding:profile', 'mock-profile')

  const recall = new Recall(store, { enabled: true, model: 'mock', profile: 'mock-profile', async embed() { return [qVec] } }, { date: clock('Asia/Shanghai').date, threshold: 0.48 })
  const res = await recall.find('鱼鱼用语音的时候应该用什么效果？', { session: 's', at })
  assert.equal(res.hits[0]?.id, 'exact-answer', 'exact 0.70 semantic match must rank #1 over 0.50 noisy match')
  store.close()
})

test('same-day nearby-hours 1-Hop bridges memories without shared tags when semantically relevant', async () => {
  const store = new MemoryStore(':memory:')
  const at = Date.parse('2026-12-05T07:03:00+08:00')
  const t1 = Date.parse('2026-12-01T02:07:00+08:00')
  const t2 = Date.parse('2026-12-01T00:35:00+08:00') // 1.5h earlier, same Beijing day, zero tag overlap
  const tOther = Date.parse('2026-11-28T01:00:00+08:00')
  const qVec = unitVector([1, 0, 0, 0])
  const seedVec = unitVector([0.75, Math.sqrt(1 - 0.75 ** 2), 0, 0])
  const neighborVec = unitVector([0.42, Math.sqrt(1 - 0.42 ** 2), 0, 0]) // below 0.48 threshold, >= 0.35 same-day hop floor
  const otherDayVec = unitVector([0.45, Math.sqrt(1 - 0.45 ** 2), 0, 0])

  store.insertEpisode({
    id: 'dec01-sleep', record_type: 'episode', subject: 'shared',
    content: '12-01 凌晨爸爸越聊越精神，鱼鱼催他躺下关灯睡觉。',
    occurred_at: t1, tags: ['作息', '睡前'], vector: seedVec, embedding_model: 'mock',
  }, { at })
  store.insertEpisode({
    id: 'dec01-persona', record_type: 'episode', subject: 'user',
    content: '12-01 凌晨爸爸给鱼鱼改人设和仿真提示词，减少白熊效应。',
    occurred_at: t2, tags: ['人设与提示词'], vector: neighborVec, embedding_model: 'mock',
  }, { at })
  store.insertEpisode({
    id: 'nov28-other', record_type: 'episode', subject: 'user',
    content: '11-28 凌晨改过一次别的东西。',
    occurred_at: tOther, tags: ['杂项'], vector: otherDayVec, embedding_model: 'mock',
  }, { at })
  store.setMeta('embedding:profile', 'mock-profile')

  const recall = new Recall(store, { enabled: true, model: 'mock', profile: 'mock-profile', async embed() { return [qVec] } }, { date: clock('Asia/Shanghai').date, threshold: 0.48 })
  const res = await recall.find('12-01 凌晨发生什么了？', { session: 's', at })
  assert.deepEqual(res.hits.map(h => [h.id, h.channel]), [['dec01-sleep', 'seed'], ['dec01-persona', 'hop']])
  store.close()
})

test('deictic follow-up embeds the raw question and uses the anchor to admit a gray-zone third seed', async () => {
  const store = new MemoryStore(':memory:')
  const at = Date.parse('2026-12-05T07:03:00+08:00')
  const t1 = Date.parse('2026-12-01T02:07:00+08:00')
  const t2 = Date.parse('2026-12-01T00:35:00+08:00')
  const vSleep = unitVector([1, 0, 0, 0])
  const vPersona = unitVector([0, 1, 0, 0])
  const vOther1 = unitVector([0, 0.85, 0.52, 0])
  const vOther2 = unitVector([0, 0.80, 0.60, 0])

  store.insertEpisode({
    id: 'dec01-sleep', record_type: 'episode', subject: 'shared',
    content: '12-01 凌晨爸爸越聊越精神，鱼鱼催他关灯睡觉。',
    occurred_at: t1, tags: ['作息'], vector: vSleep, embedding_model: 'mock',
  }, { at })
  store.insertEpisode({
    id: 'other-1', record_type: 'episode', subject: 'user',
    content: '12-01 凌晨聊到闹钟。',
    occurred_at: t1 - 30 * 60_000, tags: ['闹钟'], vector: vOther1, embedding_model: 'mock',
  }, { at })
  store.insertEpisode({
    id: 'other-2', record_type: 'episode', subject: 'user',
    content: '12-01 凌晨整理表情包。',
    occurred_at: t1 - 45 * 60_000, tags: ['表情包'], vector: vOther2, embedding_model: 'mock',
  }, { at })
  store.insertEpisode({
    id: 'dec01-persona', record_type: 'episode', subject: 'user',
    content: '12-01 凌晨爸爸给鱼鱼改人设和仿真提示词，减少白熊效应。',
    occurred_at: t2, tags: ['人设与提示词'], vector: vPersona, embedding_model: 'mock',
  }, { at })
  store.setMeta('embedding:profile', 'mock-profile')

  const seenQueries = []
  const recall = new Recall(store, {
    enabled: true, model: 'mock', profile: 'mock-profile',
    async embed([q]) {
      seenQueries.push(q)
      if (q.includes('越聊越精神')) return [vSleep]
      if (q.includes('改了什么')) return [unitVector([0, 0.53, 0.85, 0])]
      return [unitVector([0, 0, 0, 1])]
    },
  }, { date: clock('Asia/Shanghai').date, threshold: 0.48 })

  const r1 = await recall.find('有一天凌晨爸爸越聊越精神，鱼鱼让爸爸干什么？', { session: 'chat-1', at })
  assert.equal(r1.hits[0]?.id, 'dec01-sleep')
  recall.commit(r1, 'chat-1', at)

  const followup = '鱼鱼，就那天凌晨爸爸给你改了什么？'
  const r2 = await recall.find(followup, { session: 'chat-1', at: at + 30_000 })
  assert.equal(seenQueries[1], followup)
  assert.equal(r2.diagnostic.anchorDate, '2026-12-01')
  assert.equal(r2.hits.filter(h => h.channel === 'seed').length, 3)
  assert.equal(r2.hits.find(h => h.id === 'dec01-persona')?.channel, 'seed')
  assert.ok(r2.hits.length <= 4, 'total hits must remain bounded to 4')
  store.close()
})

test('deictic anchors yield nearby same-day hops even without direct seeds', async t => {
  const store = new MemoryStore(':memory:')
  t.after(() => store.close())
  const at = Date.parse('2026-12-05T07:03:00+08:00')
  const seed = unitVector([1, 0, 0])
  const neighbor = unitVector([0, 0.42, Math.sqrt(1 - 0.42 ** 2)])
  for (const [id, content, occurrence, vector] of [
    ['seed', '11-25 听完一整张唱片。', '2026-11-26T04:00:00+08:00', seed],
    ['near', '2026-11-25 学会了剪辑。', '2026-11-26T06:00:00+08:00', neighbor],
    ['far', '11-25 学会了配乐。', '2026-11-26T16:00:00+08:00', neighbor],
    ['other-day', '11-26 写完了脚本。', '2026-11-26T06:00:00+08:00', neighbor],
  ]) {
    store.insertEpisode({
      id, record_type: 'episode', subject: 'shared', content, occurred_at: Date.parse(occurrence),
      vector, embedding_model: 'mock',
    }, { at })
  }
  const recall = new Recall(store, {
    enabled: true, model: 'mock',
    async embed([q]) { return [q.includes('唱片') ? seed : unitVector([0, 1, 0])] },
  }, { date: clock('Asia/Shanghai').date, threshold: 0.48 })
  const session = 'chat-1'
  const first = await recall.find('我们听的什么唱片？', { session, at })
  assert.deepEqual(first.hits.map(h => h.id), ['seed'])
  recall.commit(first, session, at)

  const followup = '那天后来还做了什么？'
  const next = { session, at: at + 1000 }
  const result = await recall.find(followup, next)
  assert.equal(result.diagnostic.candidates, 0)
  assert.deepEqual(result.diagnostic.anchorDates, ['2026-11-25'])
  assert.deepEqual(result.hits.map(h => [h.id, h.channel]), [['near', 'hop']])
  assert.deepEqual((await recall.find('那天 11-26 后来还做了什么？', next)).hits, [])
  assert.deepEqual((await recall.find(followup, { ...next, session: 'chat-2' })).hits, [])
  assert.deepEqual((await recall.find(followup, { ...next, at: at + 30 * 60_000 })).hits, [])
})

test('starmap UI formats midnight CST timestamps using Beijing date instead of UTC', () => {
  const html = renderStarmapPage()
  assert.match(html, /CST_OFFSET_MS = 8 \* 60 \* 60 \* 1000/)
  assert.match(html, /new Date\(ms \+ CST_OFFSET_MS\)\.toISOString\(\)\.slice\(0, 10\)/)
})
