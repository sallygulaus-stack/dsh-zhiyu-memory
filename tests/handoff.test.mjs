import assert from 'node:assert/strict'
import test from 'node:test'
import { clock } from '../lib/domain.mjs'
import { SessionHandoff } from '../lib/handoff.mjs'
import { start } from '../lib/index.mjs'
import { MemoryStore } from '../lib/store.mjs'

test('session handoff injects previous tail with clear label on first 2 turns only and never touches systemPrompt', async () => {
  const store = new MemoryStore(':memory:')
  const localClock = clock('Asia/Shanghai')
  let nowAt = Date.parse('2026-12-05T00:10:00+08:00')

  const handlers = new Map()
  const systemContexts = []
  const sentRequests = []
  const ctx = {
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, [])
      handlers.get(event).push(fn)
      return () => {}
    },
    systemPrompt: {
      getSectionOrder: () => 5000,
      getContextOrder: () => 200,
      section: () => () => {},
      context: item => { systemContexts.push(item); return () => {} },
    },
    tools: { register: () => () => {} },
    llm: {
      streamWithRegistration(req) {
        sentRequests.push(req)
        return { ok: true }
      },
    },
  }
  const fakeApi = {
    createUserMessage: m => ({ role: 'user', ...m }),
    isAgentLoopRequest: r => Boolean(r?.__loop),
    markAgentLoopRequest: r => ({ ...r, __loop: true }),
  }

  const plugin = await start(ctx, { backgroundEnabled: false }, {
    store, clock: localClock, now: () => nowAt, api: fakeApi, noTimer: true,
    embedding: { enabled: false },
  })

  // Old session has 2 real lines
  const s1 = { id: 'session-old', surface: { replaceGeneration: 0 } }
  for (const fn of handlers.get('session/event')) {
    fn(s1, { type: 'user/message', surfaceOp: 'append', time: nowAt, data: { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '晚上约好零点见呀' }] } })
    fn(s1, { type: 'assistant/message', surfaceOp: 'append', time: nowAt + 30_000, data: { message: { id: 'a1', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '好嘞，零点鱼鱼等你回来' }] } } })
  }

  // New session: Turn 1 is a quiet message "1", Turn 2 asks a follow-up, Turn 3 should no longer carry handoff
  const s2 = { id: 'session-new', surface: { replaceGeneration: 0 } }
  async function fireTurn(turn, text) {
    nowAt += 60_000
    const ac = new AbortController()
    const userMsg = { id: `new-u-${turn}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }
    let decision = { kind: 'continue', messages: [userMsg] }
    for (const fn of handlers.get('agent/pre-step')) {
      decision = await fn({ agent: { session: s2 }, turn, step: 1, messages: [userMsg], signal: ac.signal }, async () => decision)
    }
    const req = fakeApi.markAgentLoopRequest({ sessionId: s2.id, signal: ac.signal, messages: [...decision.messages] })
    ctx.llm.streamWithRegistration(req)
    return { decision, outbound: sentRequests.at(-1) }
  }

  const t1 = await fireTurn(1, '1')
  assert.equal(t1.decision.messages.length, 1, 'handoff must not mutate session history')
  assert.equal(t1.outbound.messages.length, 2, 'Turn 1 quiet message still receives tail handoff')
  const tail1 = t1.outbound.messages[1].content[0].text
  assert.match(tail1, /上一场对话的收尾记录/)
  assert.match(tail1, /仅供衔接参考，不是本轮刚发的新消息/)
  assert.match(tail1, /晚上约好零点见呀/)
  assert.match(tail1, /零点鱼鱼等你回来/)

  const t2 = await fireTurn(2, '刚说到哪来着？')
  assert.equal(t2.outbound.messages.length, 2, 'Turn 2 also receives tail handoff')
  assert.match(t2.outbound.messages[1].content[0].text, /上一场对话的收尾记录/)

  const t3 = await fireTurn(3, '那咱们继续聊')
  assert.equal(t3.outbound.messages.length, 1, 'Turn 3 drops handoff cleanly with 0 ongoing cost')

  // Verify systemPrompt never contains handoff
  const sysDump = systemContexts.map(c => c.text({ scope: { session: s2 } })).join('\n')
  assert.doesNotMatch(sysDump, /上一场对话的收尾记录/)

  await plugin.dispose()
  store.close()
})

test('session handoff expires stale sessions older than 48 hours', () => {
  const store = new MemoryStore(':memory:')
  const handoff = new SessionHandoff(store, { clock: clock('Asia/Shanghai'), maxTurns: 2 })
  const oldAt = Date.parse('2026-12-01T10:00:00+08:00')
  handoff.record('s-old', { id: 'u1', speaker: 'user', text: '很久以前说的话', at: oldAt })
  assert.equal(handoff.blockFor('s-new', oldAt + 3 * 86_400_000), '')
  assert.match(handoff.blockFor('s-new', oldAt + 3600_000), /很久以前说的话/)
  store.close()
})
