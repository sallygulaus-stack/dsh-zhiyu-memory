import assert from 'node:assert/strict'
import test from 'node:test'
import { Bridge } from '../lib/bridge.mjs'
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
  let embedCalls = 0
  const embedding = { enabled: true, model: 'mock', profile: 'mock-profile', async embed() { embedCalls++; return [vec] } }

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
  assert.equal(embedCalls, 1)

  // Step 3 (SAME turn = 1, SAME message qq-9001): keeps tail mounted for subsequent tool steps without re-querying
  const ac3 = new AbortController()
  for (const fn of handlers.get('agent/pre-step')) await fn({ agent: { session }, turn: 1, step: 3, messages: [], signal: ac3.signal }, async () => ({ kind: 'continue', messages: [m1] }))
  ctx.llm.streamWithRegistration(fakeApi.markAgentLoopRequest({ sessionId: session.id, signal: ac3.signal, messages: [m1] }))
  assert.equal(sent.at(-1).messages.length, 2, 'step 3 in same turn keeps tail mounted so post-tool reply still sees recall')
  assert.equal(embedCalls, 1, 'same QQ message must not re-query embedding on step 3')
  assert.equal(store.episode('ep-dream').recall_count, 1, 'same QQ message must not double-count recall on step 3')

  await plugin.dispose()
  store.close()
})

test('sandbox P0 scenarios: inspect-image-then-reply keeps tail, rapid multi-bubble batch recalls & grounds evidence, and post-nap wake unlocks recall & remember', async () => {
  const store = new MemoryStore(':memory:')
  const localClock = clock('Asia/Shanghai')
  let nowAt = Date.parse('2026-12-10T12:00:00+08:00')
  const vBowl = unitVector([1, 0, 0, 0])
  const vBakery = unitVector([0, 1, 0, 0])
  const vPose = unitVector([0, 0, 1, 0])

  store.insertEpisode({
    id: 'ep-bowl', record_type: 'episode', subject: 'shared',
    content: '12-03 早上 爸爸赔了一顿蓝花碗蛋炒饭、四格小菜和一整碗卤蛋。',
    source_date: '2026-12-03', occurred_at: Date.parse('2026-12-03T07:35:00+08:00'),
    tags: ['蓝花碗', '蛋炒饭'], vector: vBowl, embedding_model: 'mock',
  }, { at: nowAt })
  store.insertEpisode({
    id: 'ep-bakery', record_type: 'episode', subject: 'user',
    content: '12-02 下午 爸爸聊起姐姐蛋糕店刚烤好的海盐卷。',
    source_date: '2026-12-02', occurred_at: Date.parse('2026-12-02T15:00:00+08:00'),
    tags: ['蛋糕店', '海盐卷'], vector: vBakery, embedding_model: 'mock',
  }, { at: nowAt })
  store.insertEpisode({
    id: 'ep-pose', record_type: 'episode', subject: 'shared',
    content: '12-01 晚上 约好下次拍水手服写真时要摆揪马尾的姿势。',
    source_date: '2026-12-01', occurred_at: Date.parse('2026-12-01T21:00:00+08:00'),
    tags: ['水手服', '拍照姿势'], vector: vPose, embedding_model: 'mock',
  }, { at: nowAt })
  store.setMeta('embedding:profile', 'mock-profile')

  const handlers = new Map()
  const tools = new Map()
  const sent = []
  const embeddedQueries = []
  const ctx = {
    on(event, fn) { if (!handlers.has(event)) handlers.set(event, []); handlers.get(event).push(fn); return () => {} },
    systemPrompt: { getSectionOrder: () => 5000, getContextOrder: () => 200, section: () => () => {}, context: () => () => {} },
    tools: { register(spec) { tools.set(spec.name, spec); return () => {} } },
    llm: { streamWithRegistration(req) { sent.push(req); return { ok: true } } },
  }
  const fakeApi = {
    createUserMessage: m => ({ role: 'user', ...m }),
    isAgentLoopRequest: r => Boolean(r?.__loop),
    markAgentLoopRequest: r => ({ ...r, __loop: true }),
  }
  const embedding = {
    enabled: true, model: 'mock', profile: 'mock-profile',
    async embed([q]) {
      embeddedQueries.push(q)
      if (q.includes('碗')) return [vBowl]
      if (q.includes('蛋糕店')) return [vBakery]
      if (q.includes('拍照姿势')) return [vPose]
      return [unitVector([0, 0, 0, 1])]
    },
  }

  const plugin = await start(ctx, { backgroundEnabled: false, sessionHandoff: true, sessionHandoffTurns: 2 }, {
    store, clock: localClock, now: () => nowAt, api: fakeApi, noTimer: true, embedding,
  })

  const makeBridgeWake = (id, msgs) => ({
    id, role: 'user', source: { kind: 'user' },
    content: [{ type: 'text', text: `【当前时间】2026/12/10\n【本次消息快照】\n${JSON.stringify({ messages: msgs })}` }],
  })

  // Seed previous session for handoff check
  const prevSession = { id: 'session-prev', surface: { replaceGeneration: 0 } }
  for (const fn of handlers.get('session/event')) {
    fn(prevSession, { type: 'user/message', surfaceOp: 'append', time: nowAt - 300_000, data: makeBridgeWake('w0', [{ messageId: 'qq-prev-1', isOwner: true, time: nowAt - 300_000, text: '换个新窗口继续聊呀' }]) })
  }

  // === Scenario A: 先看图再回复 (Step 1 calls qq_get_message_images, Step 2 calls qq_send_message) ===
  const session = { id: 'session-live', surface: { replaceGeneration: 0 } }
  const wake1 = makeBridgeWake('w1', [{ messageId: 'qq-101', isOwner: true, time: nowAt, images: 1, text: '还记得12月3号早上这只碗里装的啥吗？' }])
  const sig1a = new AbortController().signal
  for (const fn of handlers.get('agent/pre-step')) await fn({ agent: { session }, turn: 1, step: 1, messages: [wake1], signal: sig1a }, async () => ({ kind: 'continue', messages: [wake1] }))
  ctx.llm.streamWithRegistration(fakeApi.markAgentLoopRequest({ sessionId: session.id, signal: sig1a, messages: [wake1] }))
  assert.equal(sent.at(-1).messages.length, 2)
  assert.match(sent.at(-1).messages[1].content[0].text, /上一场对话的收尾记录/)
  assert.match(sent.at(-1).messages[1].content[0].text, /蓝花碗蛋炒饭/)

  // Step 2 after qq_get_message_images returns: tail MUST still be present, and handoff turn count must still be 1/2!
  for (const fn of handlers.get('session/event')) {
    fn(session, { type: 'tool/call', time: nowAt + 500, data: { callId: 'img-1', turn: 1, step: 1, name: 'mcp__snowluma__qq_get_message_images', arguments: '{"messageId":"qq-101"}' } })
    fn(session, { type: 'tool/result', surfaceOp: 'append', time: nowAt + 800, data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'img-1', isError: false, content: [{ type: 'text', text: '{"ok":true,"images":[{"kind":"image","index":1}]}' }] } } })
  }
  const sig1b = new AbortController().signal
  for (const fn of handlers.get('agent/pre-step')) await fn({ agent: { session }, turn: 1, step: 2, messages: [], signal: sig1b }, async () => ({ kind: 'continue', messages: [wake1] }))
  ctx.llm.streamWithRegistration(fakeApi.markAgentLoopRequest({ sessionId: session.id, signal: sig1b, messages: [wake1] }))
  assert.equal(sent.at(-1).messages.length, 2, 'Step 2 after viewing image still sees recalled bowl memory and handoff')
  assert.match(sent.at(-1).messages[1].content[0].text, /蓝花碗蛋炒饭/)
  assert.equal(embeddedQueries.length, 1, 'image step did not re-embed')

  // Failed qq_send_message on Step 2 must NOT burn the tail so retry on Step 3 still sees it
  for (const fn of handlers.get('session/event')) {
    fn(session, { type: 'tool/call', time: nowAt + 1_000, data: { callId: 'send-fail', turn: 1, step: 2, name: 'mcp__snowluma__qq_send_message', arguments: '{"messages":["装的是蛋炒饭呀"]}' } })
    fn(session, { type: 'tool/result', surfaceOp: 'append', time: nowAt + 1_100, data: { turn: 1, step: 2, message: { role: 'tool', toolCallId: 'send-fail', isError: false, content: [{ type: 'text', text: '{"ok":true,"failed":1,"sent":0,"sentText":0}' }] } } })
  }
  const sig1c = new AbortController().signal
  for (const fn of handlers.get('agent/pre-step')) await fn({ agent: { session }, turn: 1, step: 3, messages: [], signal: sig1c }, async () => ({ kind: 'continue', messages: [wake1] }))
  ctx.llm.streamWithRegistration(fakeApi.markAgentLoopRequest({ sessionId: session.id, signal: sig1c, messages: [wake1] }))
  assert.equal(sent.at(-1).messages.length, 2, 'Failed send keeps tail alive for immediate retry')

  // Successful qq_send_message on Step 3 MUST burn the tail immediately so post-reply steps (mark_read, daily_note_append, wait) in the SAME long turn do NOT repeat the tail!
  for (const fn of handlers.get('session/event')) {
    fn(session, { type: 'tool/call', time: nowAt + 1_500, data: { callId: 'send-ok', turn: 1, step: 3, name: 'mcp__snowluma__qq_send_message', arguments: '{"messages":["装的是蓝花碗蛋炒饭和卤蛋呀"]}' } })
    fn(session, { type: 'tool/result', surfaceOp: 'append', time: nowAt + 1_800, data: { turn: 1, step: 3, message: { role: 'tool', toolCallId: 'send-ok', isError: false, content: [{ type: 'text', text: '{"ok":true,"failed":0,"sent":1,"sentText":1}' }] } } })
  }
  const sig1d = new AbortController().signal
  for (const fn of handlers.get('agent/pre-step')) await fn({ agent: { session }, turn: 1, step: 4, messages: [], signal: sig1d }, async () => ({ kind: 'continue', messages: [wake1] }))
  ctx.llm.streamWithRegistration(fakeApi.markAgentLoopRequest({ sessionId: session.id, signal: sig1d, messages: [wake1] }))
  assert.equal(sent.at(-1).messages.length, 1, 'Step 4 (qq_mark_read / daily_note_append) after qq_send_message must NOT re-inject old memory tail')

  for (const fn of handlers.get('session/event')) {
    fn(session, { type: 'tool/call', time: nowAt + 2_000, data: { callId: 'mark-1', turn: 1, step: 4, name: 'mcp__snowluma__qq_mark_read', arguments: '{"throughSeq":101}' } })
    fn(session, { type: 'tool/result', surfaceOp: 'append', time: nowAt + 2_100, data: { turn: 1, step: 4, message: { role: 'tool', toolCallId: 'mark-1', isError: false, content: [{ type: 'text', text: '{"ok":true}' }] } } })
  }
  const sig1e = new AbortController().signal
  for (const fn of handlers.get('agent/pre-step')) await fn({ agent: { session }, turn: 1, step: 5, messages: [], signal: sig1e }, async () => ({ kind: 'continue', messages: [wake1] }))
  ctx.llm.streamWithRegistration(fakeApi.markAgentLoopRequest({ sessionId: session.id, signal: sig1e, messages: [wake1] }))
  assert.equal(sent.at(-1).messages.length, 1, 'Step 5 (qq_wait_for_messages) in same long turn also has clean tail-free request')
  for (const fn of handlers.get('session/event')) fn(session, { type: 'turn/end', time: nowAt + 5_000 })

  // === Scenario B: 连发三条短气泡（末尾跟一句“去倒杯水”） ===
  nowAt += 60_000
  const wake2 = makeBridgeWake('w2', [
    { messageId: 'qq-201', isOwner: true, time: nowAt - 4_000, text: '前几天跟你说我姐蛋糕店那件事，另外记住我最近查出来对海鲜过敏，虾和螃蟹都不能碰了' },
    { messageId: 'qq-202', isOwner: true, time: nowAt - 2_000, text: '以前爱吃也没办法，以后提醒我忌口啊' },
    { messageId: 'qq-203', isOwner: true, time: nowAt, text: '我去倒杯水' },
  ])
  const sig2 = new AbortController().signal
  for (const fn of handlers.get('agent/pre-step')) await fn({ agent: { session }, turn: 2, step: 1, messages: [wake2], signal: sig2 }, async () => ({ kind: 'continue', messages: [wake2] }))
  ctx.llm.streamWithRegistration(fakeApi.markAgentLoopRequest({ sessionId: session.id, signal: sig2, messages: [wake2] }))
  const tail2 = sent.at(-1).messages[1].content[0].text
  assert.match(tail2, /上一场对话的收尾记录/, 'Turn 2 still receives its 2nd handoff turn because Turn 1 step 2 did not double-consume it')
  assert.match(tail2, /海盐卷/, 'Trailing transition bubble "我去倒杯水" did not blind recall of Bubble 1!')

  const memoryTool = tools.get('companion_memory')
  const savedAllergy = await memoryTool.execute({
    action: 'remember', tier: 'core', subject: 'user', category: 'boundary', factKey: 'user.allergy.seafood',
    text: '爸爸对海鲜过敏，虾和螃蟹都不能碰', evidenceQuote: '我最近查出来对海鲜过敏',
  }, { agent: { session } })
  assert.equal(savedAllergy.stored, true, 'Evidence quote from Bubble 1 succeeds despite Bubble 3 being last')
  assert.equal(store.core(savedAllergy.id).evidence_quote, '我最近查出来对海鲜过敏')

  // Multi-bubble joke guard: joke in Bubble 1 is still caught when Bubble 2 has no joke marker
  nowAt += 30_000
  const wakeJoke = makeBridgeWake('wj', [
    { messageId: 'qq-204', isOwner: true, time: nowAt - 1_000, text: '开个玩笑，假如我是秦始皇' },
    { messageId: 'qq-205', isOwner: true, time: nowAt, text: '你准备讨个什么官当当' },
  ])
  for (const fn of handlers.get('agent/pre-step')) await fn({ agent: { session }, turn: 3, step: 1, messages: [wakeJoke], signal: new AbortController().signal }, async () => ({ kind: 'continue', messages: [wakeJoke] }))
  const blockedJoke = await memoryTool.execute({
    action: 'remember', subject: 'user', category: 'identity', factKey: 'user.emperor', text: '爸爸是秦始皇',
  }, { agent: { session } })
  assert.equal(blockedJoke.ok, false)
  assert.equal(blockedJoke.reason, 'no-current-user-evidence')
  for (const fn of handlers.get('session/event')) fn(session, { type: 'turn/end', time: nowAt + 2_000 })

  // === Scenario C: 潜水/夜间免打扰 45 分钟后醒来读未读留言 ===
  const msgSentAt = nowAt + 10 * 60_000
  nowAt = msgSentAt + 45 * 60_000 // Xiaoyu wakes up 45 minutes after Dad sent the message
  const wake3 = makeBridgeWake('w3', [
    { messageId: 'qq-301', isOwner: true, time: msgSentAt, text: '鱼鱼醒了记一下，2026年12月19日带你去拍水手服写真，顺便想想上次聊的拍照姿势' },
  ])
  const sig3 = new AbortController().signal
  for (const fn of handlers.get('agent/pre-step')) await fn({ agent: { session }, turn: 4, step: 1, messages: [wake3], signal: sig3 }, async () => ({ kind: 'continue', messages: [wake3] }))
  ctx.llm.streamWithRegistration(fakeApi.markAgentLoopRequest({ sessionId: session.id, signal: sig3, messages: [wake3] }))
  assert.equal(sent.at(-1).messages.length, 2, 'Post-nap wake still triggers recall for unread message >15m old')
  assert.match(sent.at(-1).messages[1].content[0].text, /揪马尾的姿势/)

  const savedPhoto = await memoryTool.execute({
    action: 'remember', subject: 'user', category: 'milestone', factKey: 'user.photo.date',
    text: '2026年12月19日带鱼鱼去拍水手服写真', evidenceQuote: '2026年12月19日带你去拍水手服写真',
  }, { agent: { session } })
  assert.equal(savedPhoto.stored, true, 'Post-nap wake allows remembering unread message within 15m of delivery')
  const handoffLog = store.meta('handoff:sessions').find(s => s.sessionId === session.id)
  assert.equal(handoffLog.lines.at(-1).at, msgSentAt, 'Original QQ send timestamp is still preserved in handoff history')

  // Empty proactive wake 2 hours later MUST still reject ungrounded user writes
  nowAt += 2 * 60 * 60_000
  const emptyProactiveWake = makeBridgeWake('w4', [])
  for (const fn of handlers.get('agent/pre-step')) await fn({ agent: { session }, turn: 5, step: 1, messages: [emptyProactiveWake], signal: new AbortController().signal }, async () => ({ kind: 'continue', messages: [emptyProactiveWake] }))
  const ungrounded = await memoryTool.execute({
    action: 'remember', subject: 'user', category: 'habit', factKey: 'user.hallucinated', text: '爸爸每天凌晨四点跑步',
  }, { agent: { session } })
  assert.equal(ungrounded.ok, false)
  assert.equal(ungrounded.reason, 'no-current-user-evidence')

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

test('Bridge captures owner text from qq_wait_for_messages and qq_get_unread_messages even with inline image blocks', () => {
  const bridge = new Bridge()
  const session = { id: 's-inline' }
  const nowAt = Date.parse('2026-12-14T02:45:00+08:00')

  bridge.inspect(session, {
    type: 'tool/call',
    data: { callId: 'c-wait', name: 'mcp__snowluma__qq_wait_for_messages', turn: 1, step: 2, arguments: '{"purpose":"messages"}' },
  })
  const waitOut = bridge.inspect(session, {
    type: 'tool/result',
    surfaceOp: 'append',
    data: {
      turn: 1, step: 2,
      message: {
        role: 'tool',
        toolCallId: 'c-wait',
        isError: false,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: true,
              newMessages: [
                { messageId: 'm-img', isOwner: true, isSelf: false, time: nowAt - 1000, text: '' },
                { messageId: 'm-txt', isOwner: true, isSelf: false, time: nowAt, text: '看这张阳台夜景' },
              ],
            }),
          },
          { type: 'image', mimeType: 'image/jpeg', data: 'AAAA' },
        ],
      },
    },
  })
  assert.equal(waitOut.lines.length, 1)
  assert.equal(waitOut.lines[0].text, '看这张阳台夜景')
  assert.equal(waitOut.burnTail, true)

  bridge.inspect(session, {
    type: 'tool/call',
    data: { callId: 'c-unread', name: 'mcp__snowluma__qq_get_unread_messages', turn: 1, step: 3, arguments: '{}' },
  })
  const unreadOut = bridge.inspect(session, {
    type: 'tool/result',
    surfaceOp: 'append',
    data: {
      turn: 1, step: 3,
      message: {
        role: 'tool',
        toolCallId: 'c-unread',
        isError: false,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: true,
              messages: [{ messageId: 'm-u1', isOwner: true, isSelf: false, time: nowAt + 500, text: '刚发的截图' }],
            }),
          },
          { type: 'image', mimeType: 'image/jpeg', data: 'BBBB' },
        ],
      },
    },
  })
  assert.equal(unreadOut.lines.length, 1)
  assert.equal(unreadOut.lines[0].text, '刚发的截图')

  // Non-wait/unread tools (like qq_send_message) still reject unexpected extra blocks
  bridge.inspect(session, {
    type: 'tool/call',
    data: { callId: 'c-send', name: 'mcp__snowluma__qq_send_message', turn: 1, step: 4, arguments: '{"messages":["收到"]}' },
  })
  const sendOut = bridge.inspect(session, {
    type: 'tool/result',
    surfaceOp: 'append',
    data: {
      turn: 1, step: 4,
      message: {
        role: 'tool',
        toolCallId: 'c-send',
        isError: false,
        content: [
          { type: 'text', text: JSON.stringify({ ok: true, sent: 1, sentText: 1, failed: 0 }) },
          { type: 'image', mimeType: 'image/jpeg', data: 'CCCC' },
        ],
      },
    },
  })
  assert.equal(sendOut.lines.length, 0)
  assert.equal(sendOut.burnTail, false)
})
