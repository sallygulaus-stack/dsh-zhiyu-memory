import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { Background } from './background.mjs'
import { Bridge, sourceTime, userInputs } from './bridge.mjs'
import { backgroundClient, backgroundFallbackClient, embeddingClient, privateConfig } from './clients.mjs'
import { CATEGORIES, JOKE, RECALL_KIND, SUBJECTS, clock, contentText, factKey, normalize, text } from './domain.mjs'
import { SessionHandoff } from './handoff.mjs'
import { DailyNotes } from './notes.mjs'
import { Recall } from './recall.mjs'
import { hostApi, installRequestTail } from './request-tail.mjs'
import { registerStarmapRoutes } from './starmap.mjs'
import { MemoryStore } from './store.mjs'

export const name = 'companion-memory'
export const inject = ['tools', 'systemPrompt', 'llm']
const GUIDANCE = [
  '常驻记忆是已核对的长期背景。日期写绝对日期，别把旧事当成今天刚发生的事。',
  '真正需要长期记住的明确事实、称呼、边界或约定，用 companion_memory 的 remember；确定归属 user、zhiyu 或 shared。同一事实使用同一 factKey。临时状态和玩笑不写入。',
  '对方自然纠正或否决旧事实时，先用 companion_memory 的 correct 或 forget。只有工具写入成功，才说已经记下或改掉。',
  '当轮尾部旧事和近期笔记都只是参考，不是爸爸的新原话；没有证据就不要补全。',
  '今日随手记只用 daily_note_append 追加。不要覆盖随手笔记或拿它确认长期事实。',
].join('\n')
const DEFAULT_CATEGORY = { preference: 'preference', relationship: 'relationship', commitment: 'relationship', event: 'milestone', fact: 'identity' }
const output = { schema: { type: 'object' }, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] }

function storeRoot(config) {
  const root = resolve(config.root || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'companion-memory-v2'))
  if (root.split(/[\\/]/u).at(-1).toLowerCase() === 'companion-memory') throw new Error('v2 cannot use the v1 memory directory')
  return root
}

function scopeId(options) { return options.scope?.session?.id ?? options.agent?.session?.id ?? options.scope?.id }

export async function start(ctx, config = {}, deps = {}) {
  const root = storeRoot(config)
  const settings = privateConfig(config.privateConfigPath)
  const localClock = deps.clock ?? clock(config.timezone ?? 'Asia/Shanghai')
  const now = deps.now ?? Date.now
  const api = deps.api ?? await hostApi()
  const embeddingConfig = { ...config.embedding, ...settings.embedding }
  const embedding = deps.embedding ?? embeddingClient(embeddingConfig)
  const extractor = deps.extractor ?? (config.backgroundEnabled === false ? null : backgroundClient({ ...config.background, ...settings.background }))
  const fallback = config.backgroundEnabled === false ? null
    : deps.fallback ?? backgroundFallbackClient({ ...config.backgroundFallback, ...settings.backgroundFallback })
  const ownStore = !deps.store
  const store = deps.store ?? new MemoryStore(join(root, 'memory.db'))
  const notes = deps.notes ?? new DailyNotes({
    path: config.dailyNotePath, archive: config.dailyNotesArchiveDir, root, clock: localClock,
    autoArchive: config.dailyNoteAutoArchive !== false,
  })
  const recall = new Recall(store, embedding, { date: localClock.date, queryTimeoutMs: embeddingConfig.queryTimeoutMs,
    threshold: settings.recall?.threshold ?? config.recall?.threshold })
  const handoff = new SessionHandoff(store, {
    clock: localClock,
    maxTurns: config.sessionHandoffTurns ?? 2,
    enabled: config.sessionHandoff !== false,
  })
  const background = new Background({ store, notes, clock: localClock, extractor, fallback, embedding, now, enabled: config.backgroundEnabled !== false })
  const bridge = new Bridge()
  const latestUsers = new Map()
  const queried = new Map()
  const handle = []
  let timer
  let active = true
  const warn = (tag, error) => ctx.logger?.warn?.(`memory-v2 ${tag}: ${error?.code ?? error?.name ?? 'failed'}`)
  const allows = id => Boolean(id && (!config.sessionPrefixes?.length || config.sessionPrefixes.some(prefix => id.startsWith(prefix))))
  function capture(session, line) {
    if (line.speaker === 'user') {
      const previous = latestUsers.get(session)
      if (!previous || line.id !== previous.id && line.at >= previous.at) latestUsers.set(session, line)
    }
    if (!line.undated) {
      handoff.record(session, line)
      background.capture(session, line)
    }
  }
  const dated = (line, received) => {
    const at = sourceTime(line, received, localClock)
    return { ...line, at: at ?? received, undated: at === null }
  }
  function schedule() { if (active) void background.run().catch(error => warn('background', error)) }
  async function snapshot(session, at) {
    try { await notes.snapshot(session.id, session.surface?.replaceGeneration ?? 0, at) }
    catch (error) { warn('notes-snapshot', error) }
  }
  function install(fn) {
    const dispose = fn()
    if (typeof dispose === 'function') handle.push(dispose)
  }
  async function dispose() {
    if (!active) return
    active = false
    clearInterval(timer)
    for (const stop of handle.reverse()) {
      try { stop() } catch (error) { warn('dispose', error) }
    }
    await background.stop()
    await notes.flush()
    if (ownStore) store.close()
  }
  try {
    const tail = installRequestTail(ctx.llm, api, (result, id) => {
      if (active) {
        if (result.hasHandoff) handoff.markSent(id)
        try { recall.commit(result, id) } catch (error) { warn('recall-diagnostic', error) }
      }
    })
    handle.push(tail.dispose)
    const order = ctx.systemPrompt.getContextOrder('HARNESS_SOURCE') ?? 200
    install(() => ctx.systemPrompt.section({
      name: 'companion-memory-guidance', order: (ctx.systemPrompt.getSectionOrder('TOOLS_SDK') ?? 5000) + 10,
      text: GUIDANCE,
    }))
    install(() => ctx.systemPrompt.context({
      name: 'companion-memory-core', order: order + 10, required: false,
      text: options => allows(scopeId(options)) ? store.coreBlock() : '',
    }))
    install(() => ctx.systemPrompt.context({
      name: 'companion-memory-daily-notes', order: order + 15, required: false,
      text: options => allows(scopeId(options)) ? notes.cached(scopeId(options)) : '',
    }))
    install(() => ctx.on('agent/pre-step', async ({ agent, turn, step, messages, signal }, next) => {
      tail.disarm(signal)
      const session = agent?.session
      const id = session?.id
      if (!active || !allows(id) || signal?.aborted) return next()
      const at = now()
      await snapshot(session, at)
      const decision = await next()
      if (!active || decision.kind === 'reject' || signal?.aborted) return decision
      try {
        let newUser
        for (const message of messages ?? []) {
          bridge.noteOwnerMode(session, message)
          for (const input of userInputs(message)) {
            const line = dated({ ...input, speaker: 'user' }, at)
            capture(id, line)
            newUser = line
          }
        }
        const last = newUser ?? latestUsers.get(id)
        const previous = queried.get(id)
        if (!last || previous?.id === last.id || at - last.at > 15 * 60_000) return decision
        queried.set(id, { turn, id: last.id })
        const result = await recall.find(last.text, { session: id, at, signal })
        if (!active || signal?.aborted) return decision
        const handoffBlock = handoff.blockFor(id, at)
        const combined = [handoffBlock, result.block].filter(Boolean).join('\n\n')
        if (combined) tail.arm(signal, id, { ...result, block: combined, hasHandoff: Boolean(handoffBlock) })
        else recall.commit(result, id)
      } catch (error) { warn('pre-step', error) }
      return decision
    }, { prepend: true }))
    install(() => ctx.on('agent/request', async ({ agent, signal }, next) => {
      const session = agent?.session
      if (active && allows(session?.id) && !signal?.aborted) await snapshot(session, now())
      return next()
    }))
    install(() => ctx.on('session/event', (session, event) => {
      const id = session?.id
      if (!active || !allows(id)) return
      try {
        const at = Number.isFinite(event.time) ? event.time : now()
        for (const line of bridge.event(session, event)) capture(id, dated(line, at))
        if (event.type === 'assistant/message' && !event.data?.interrupted && event.surfaceOp === 'append' && !bridge.ownerMode(session)) {
          const message = event.data?.message
          if (message?.role === 'assistant' && message.source?.kind === 'model') {
            const value = contentText(message)
            if (value) capture(id, { id: `assistant:${message.id ?? event.seq}`, seq: event.seq, text: value, speaker: 'zhiyu', at })
          }
        }
        if (event.type === 'user/message' && event.surfaceOp === 'append' && event.data?.source?.kind !== RECALL_KIND) {
          bridge.noteOwnerMode(session, event.data)
          for (const input of userInputs(event.data)) capture(id, dated({ ...input, speaker: 'user' }, at))
        }
        if (event.type === 'turn/end') schedule()
      } catch (error) { warn('session-event', error) }
    }))
    install(() => ctx.on('session/disposed', session => {
      if (!active || !allows(session?.id)) return
      const id = session.id
      latestUsers.delete(id)
      queried.delete(id)
      notes.release(id)
      recall.release(id)
      handoff.release(id)
      try { background.closeSession(id) } catch (error) { warn('session-close', error) }
      schedule()
    }))
    install(() => ctx.tools.register({
      name: 'companion_memory',
      description: '伴生记忆。remember 写长期事实，correct 纠正，forget 撤回并否决，recall/lookup 查询，list/stats 查看。',
      parameters: {
        action: { type: 'string', required: true, enum: ['remember', 'correct', 'forget', 'recall', 'lookup', 'explain', 'list', 'stats'] },
        text: { type: 'string' }, query: { type: 'string' }, subject: { type: 'string', enum: SUBJECTS },
        category: { type: 'string', enum: CATEGORIES }, kind: { type: 'string' },
        factKey: { type: 'string' }, memoryId: { type: 'string' }, evidenceQuote: { type: 'string' },
        patch: { type: 'json' }, reason: { type: 'string' },
      }, output,
      async execute(args, exec) {
        const sid = exec?.agent?.session?.id
        if (!active || !allows(sid)) return { ok: false, reason: 'outside-memory-scope' }
        const at = now()
        const user = latestUsers.get(sid)
        const freshUser = user && !user.undated && at - user.at <= 15 * 60_000 ? user : null
        try {
          const prefix = text(args.factKey).split('.')[0]
          const keySubject = args.subject ?? (SUBJECTS.includes(prefix) ? prefix : null)
          const key = args.factKey && keySubject ? factKey(args.factKey, keySubject) : null
          let existing = args.memoryId ? store.lookup(args.memoryId) : key ? store.coreByKey(key)
            ?? store.get("SELECT id,subject,fact_key,content,status FROM episodic_memories WHERE fact_key=? AND status='active'", key) : null
          if (existing?.fact_key && !existing.source_type && ['correct', 'forget'].includes(args.action)) {
            const core = store.coreByKey(existing.fact_key)
            if (core?.status === 'active' && normalize(core.content) === normalize(existing.content)) existing = core
          }
          if (['remember', 'correct'].includes(args.action)) {
            if (args.action === 'correct' && !existing) return { ok: false, reason: 'not-found' }
            const patch = args.patch ?? {}
            const subject = args.subject ?? patch.subject ?? existing?.subject ?? keySubject ?? 'user'
            if (!SUBJECTS.includes(subject) || (existing && subject !== existing.subject)) return { ok: false, reason: 'invalid-subject' }
            if (subject === 'user' && (!freshUser || (args.action === 'remember' && JOKE.test(freshUser.text)))) {
              return { ok: false, reason: 'no-current-user-evidence' }
            }
            const claim = text(args.text ?? patch.content ?? patch.summary)
            const category = args.category ?? patch.category ?? existing?.category ?? DEFAULT_CATEGORY[args.kind] ?? 'identity'
            const fact = args.factKey ?? patch.factKey ?? existing?.fact_key
            if (!fact && ['identity', 'preference', 'boundary', 'habit'].includes(category) && (!existing || existing.source_type)) {
              return { ok: false, reason: 'fact-key-required' }
            }
            const quote = text(args.evidenceQuote)
            if (quote && !freshUser?.text.includes(quote)) return { ok: false, reason: 'quote-not-current-user-evidence' }
            const entry = { subject, category, content: claim, fact_key: fact ? factKey(fact, subject) : null,
              evidence_quote: quote || freshUser?.text || '', evidence_speaker: freshUser ? 'user' : null }
            if (args.action === 'correct' && !existing.source_type) return store.correctEpisode(existing.id, entry, at)
            return store.remember({ ...entry, ...(args.action === 'correct' ? { id: existing.id } : {}) }, at, { correction: args.action === 'correct' })
          }
          if (args.action === 'forget') {
            if (!existing) return { ok: false, reason: 'not-found' }
            if (existing.subject === 'user' && !freshUser) return { ok: false, reason: 'no-current-user-evidence' }
            return store.forget(existing.id, text(args.reason) || 'forgotten', at)
          }
          if (args.action === 'recall') {
            const result = await recall.find(text(args.query || args.text), { session: sid, automatic: false, at, signal: exec?.signal })
            if (!active) return { ok: false, reason: 'disposed' }
            recall.commit(result, sid)
            return { hits: result.hits.map(hit => ({ ...hit, evidence: store.episode(hit.id)?.evidence_quote })) }
          }
          if (['lookup', 'explain'].includes(args.action)) {
            if (!existing) return { ok: false, reason: 'not-found' }
            const { legacy: _legacy, ...row } = store.lookup(existing.id)
            return row
          }
          if (args.action === 'list') return { core: store.activeCore() }
          if (args.action === 'stats') return { ...store.stats(), vectorBytes: recall.vectorBytes(), lastRecall: store.meta('recall:last') }
          return { ok: false, reason: 'unknown-action' }
        } catch (error) {
          warn('tool', error)
          return { ok: false, reason: 'invalid-input-or-write-failed' }
        }
      },
    }))
    if (notes.path && config.enableDailyNoteAppendTool !== false) install(() => ctx.tools.register({
      name: 'daily_note_append', description: '向今天的随手笔记追加一段文字，保留原文并自动加时间戳。',
      parameters: { text: { type: 'string', required: true } }, output,
      execute: (args, exec) => active && allows(exec?.agent?.session?.id) ? notes.append(args.text, now())
        : { ok: false, reason: 'outside-memory-scope' },
    }))
    let consoleDisposed
    const ensureConsole = () => {
      if (consoleDisposed !== undefined || !active) return
      if (!ctx.get?.('webServer') || !ctx.get?.('connection')) return
      consoleDisposed = registerStarmapRoutes({ ctx, store, notes, clock: localClock, now })
      handle.push(() => consoleDisposed?.())
    }
    ensureConsole()
    try { ctx.inject?.(['webServer', 'connection'], () => ensureConsole()) } catch { /* headless runtime */ }
    if (config.backgroundEnabled !== false && !deps.noTimer) {
      timer = setInterval(schedule, 30_000)
      timer.unref()
    }
    return { dispose, store, notes, recall, background }
  } catch (error) {
    await dispose()
    throw error
  }
}

export async function apply(ctx, config) {
  return (await start(ctx, config)).dispose
}
