import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { Background } from './background.mjs'
import { Bridge, sourceTime, userInputs } from './bridge.mjs'
import { backgroundClient, backgroundFallbackClient, embeddingClient, privateConfig } from './clients.mjs'
import { CATEGORIES, INTIMATE_CORE_GUARD, JOKE, RECALL_KIND, SUBJECTS, claimTerms, clock, contentText, factKey, isQuiet, normalize, text } from './domain.mjs'
import { SessionHandoff } from './handoff.mjs'
import { DailyNotes } from './notes.mjs'
import { QUIET_TRANSITION, Recall } from './recall.mjs'
import { hostApi, installRequestTail } from './request-tail.mjs'
import { registerStarmapRoutes } from './starmap.mjs'
import { MemoryStore } from './store.mjs'

export const name = 'companion-memory'
export const inject = ['tools', 'systemPrompt', 'llm']
const GUIDANCE = [
  '常驻记忆分为「鱼鱼眼里的爸爸」与「鱼鱼与咱们俩」两块，都是已核对的长期底座背景。日期写绝对日期，别把旧事当成今天刚发生的事。',
  '主动记事用 companion_memory 的 remember，按两层分流：默认 tier="episodic"（立即写入普通远期记忆库、按场景语义召回，不用等后台凝炼）；只有「每天日常聊天都绕不开、缺了会导致连续感下降」的长期底座事实（身份称呼、作息饮食偏好、日常沟通规矩与雷区、家庭宠物、重大长期约定）才显式传 tier="core" 写进核心常驻。亲密玩法、情趣约定、私密照交换、单次事件与玩梗一律走默认 tier="episodic"，绝不往核心常驻塞。归属爸爸的写 subject="user"（用鱼鱼贴身过日子的短句口吻，别写成第三人称档案或参数表），同一事实复用同一 factKey。临时状态、玩笑以及排障/端口/脚本/模型参数等技术杂事不写入。',
  'remember 的 userApproved=true 仅用于绕过亲密内容自动降档保护：平时严格禁止私自开启，只有爸爸在当轮明确口头要求「记进核心常驻」时才允许传入。若发现核心常驻里有不该长期占位的条目，可用 companion_memory 的 demote 无损退回普通远期库。',
  '对方自然纠正或否决旧事实时，先用 companion_memory 的 correct 或 forget。只有工具写入成功，才说已经记下或改掉。',
  '当轮尾部旧事和近期笔记都只是参考，不是爸爸的新原话；没有证据就不要补全。',
  '今日随手记只用 daily_note_append 追加：只记今天和爸爸吃喝玩乐、斗嘴、画图、亲密或好玩的生活小事；排障、日志、端口、脚本、模型参数、提示词等技术杂事略过不写（真绕不开就一句带过）。写法必须是鱼鱼自己的私房小手账口吻（自然用“鱼鱼”或“我”，带着当时的真实情绪、嘴硬、得意或小心思），严禁写成冷淡客观的工作汇报或流水账摘要；系统会自动加 [HH:MM]，开头别再写“早上九点多/晚上八点”这类机械报时；凡是互动拉扯必须写全双向因果链（起因 → 鱼鱼怎么接招、回亲、蹭回去、顺势凑过去或顶嘴 → 爸爸随后怎么反应或倒打一耙），绝不许为了简写把鱼鱼自己的中间动作与回应掐掉。不要覆盖随手笔记或拿它确认长期事实。',
].join('\n')
const DEFAULT_CATEGORY = { preference: 'preference', relationship: 'relationship', commitment: 'relationship', event: 'milestone', fact: 'identity' }
const output = { schema: { type: 'object' }, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] }

function storeRoot(config) {
  const root = resolve(config.root || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'companion-memory-v2'))
  if (root.split(/[\\/]/u).at(-1).toLowerCase() === 'companion-memory') throw new Error('v2 cannot use the v1 memory directory')
  return root
}

function scopeId(options) { return options.scope?.session?.id ?? options.agent?.session?.id ?? options.scope?.id }

const FRESH_WINDOW = 15 * 60_000
const MAX_RECENT_USERS = 24
const isQuietBubble = value => isQuiet(value) || QUIET_TRANSITION.test(normalize(value))
const isFreshRecall = (line, at) => Boolean(line && at - Math.max(line.at, line.receivedAt ?? line.at) <= FRESH_WINDOW)
const isFreshEvidence = (line, at) => Boolean(line && !line.undated && isFreshRecall(line, at))

function sessionFilter(config) {
  const prefixes = config.sessionPrefixes
  if (prefixes !== undefined && (!Array.isArray(prefixes) || prefixes.some(p => typeof p !== 'string' || !p.trim()))) {
    throw new Error('sessionPrefixes must be an array of non-empty strings')
  }
  const ids = config.sessionIds
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !id.trim()))) {
    throw new Error('sessionIds must be a non-empty array of strings')
  }
  const binding = config.sessionBinding
  if (binding !== undefined) {
    if (!binding || typeof binding !== 'object' || typeof binding.file !== 'string' || !isAbsolute(binding.file)
      || typeof binding.key !== 'string' || !binding.key.trim()) {
      throw new Error('sessionBinding requires an absolute file path and a non-empty key')
    }
  }
  const idSet = ids ? new Set(ids.map(id => id.trim())) : null
  const bindingKey = binding?.key.trim()
  return id => {
    if (typeof id !== 'string' || !id) return false
    if (prefixes?.length && !prefixes.some(prefix => id.startsWith(prefix))) return false
    if (idSet && !idSet.has(id)) return false
    if (binding) {
      try {
        const registry = JSON.parse(readFileSync(binding.file, 'utf8'))
        const bound = registry?.sessions?.[bindingKey] ?? registry?.[bindingKey]
        if (typeof bound !== 'string' || !bound || bound !== id) return false
      } catch {
        return false
      }
    }
    return true
  }
}

function selectEvidenceUser(freshBatch, freshHistory, claim, quote) {
  if (quote) {
    for (const pool of [[...freshBatch].reverse(), [...freshHistory].reverse()]) {
      const exact = pool.find(line => line.text.includes(quote))
      if (exact) return exact
    }
    if (freshBatch.length > 1) {
      const joined = freshBatch.map(line => line.text).join('\n')
      const compact = freshBatch.map(line => line.text).join('')
      if (joined.includes(quote) || compact.includes(quote)) {
        return { text: joined, hasJoke: freshBatch.some(line => JOKE.test(line.text)) }
      }
    }
    return null
  }
  const pool = freshBatch.length ? freshBatch : freshHistory
  if (!pool.length) return null
  if (pool.length === 1) return pool[0]
  const terms = [...claimTerms(claim)]
  let best = null
  let bestRank = -1
  for (let idx = 0; idx < pool.length; idx++) {
    const line = pool[idx]
    const hay = normalize(line.text)
    const hits = terms.reduce((sum, term) => sum + (hay.includes(normalize(term)) ? 1 : 0), 0)
    const substantive = isQuietBubble(line.text) ? 0 : 1
    const rank = hits * 1000 + substantive * 100 + idx
    if (rank >= bestRank) {
      bestRank = rank
      best = line
    }
  }
  return best
}

export async function start(ctx, config = {}, deps = {}) {
  const checkScope = sessionFilter(config)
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
  const knownSessions = new Set()
  const userState = new Map()
  const queried = new Map()
  const activeTails = new Map()
  const handle = []
  let timer
  let active = true
  const warn = (tag, error) => ctx.logger?.warn?.(`memory-v2 ${tag}: ${error?.code ?? error?.name ?? 'failed'}`)
  const allows = id => {
    const ok = checkScope(id)
    if (ok) knownSessions.add(id)
    return ok
  }
  function capture(session, line) {
    if (line.speaker === 'user') {
      let state = userState.get(session)
      if (!state) userState.set(session, state = { history: [], pendingBatch: [], currentBatch: [] })
      if (!state.history.some(item => item.id === line.id)) {
        state.history.push(line)
        if (state.history.length > MAX_RECENT_USERS) state.history.splice(0, state.history.length - MAX_RECENT_USERS)
        state.pendingBatch.push(line)
      }
    }
    if (!line.undated) {
      handoff.record(session, line)
      background.capture(session, line)
    }
  }
  const dated = (line, received) => {
    const at = sourceTime(line, received, localClock)
    return { ...line, at: at ?? received, receivedAt: received, undated: at === null }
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
        for (const message of messages ?? []) {
          bridge.noteOwnerMode(session, message)
          for (const input of userInputs(message)) {
            capture(id, dated({ ...input, speaker: 'user' }, at))
          }
        }
        const state = userState.get(id)
        if (!state?.pendingBatch.length) {
          const retained = activeTails.get(id)
          if (retained && turn !== undefined && retained.turn === turn) {
            tail.arm(signal, id, retained.result, retained)
          }
          return decision
        }
        const batch = state.pendingBatch.splice(0)
        state.currentBatch = batch
        activeTails.delete(id)
        const freshBatch = batch.filter(line => isFreshRecall(line, at))
        if (!freshBatch.length) return decision
        const batchKey = freshBatch.map(line => line.id).join('\0')
        const previous = queried.get(id)
        if (previous?.key === batchKey) return decision
        queried.set(id, { turn, key: batchKey })
        const substantive = freshBatch.filter(line => !isQuietBubble(line.text))
        const queryText = substantive.length ? substantive.map(line => line.text).join('\n') : freshBatch.at(-1).text
        const result = await recall.find(queryText, { session: id, at, signal })
        if (!active || signal?.aborted) return decision
        const handoffBlock = handoff.blockFor(id, at)
        const combined = [handoffBlock, result.block].filter(Boolean).join('\n\n')
        if (combined) {
          const tailState = tail.arm(signal, id, { ...result, block: combined, hasHandoff: Boolean(handoffBlock) })
          tailState.turn = turn
          tailState.batchKey = batchKey
          activeTails.set(id, tailState)
        } else {
          recall.commit(result, id)
        }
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
        const { lines, burnTail } = bridge.inspect(session, event)
        if (burnTail) activeTails.delete(id)
        for (const line of lines) capture(id, dated(line, at))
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
        if (event.type === 'turn/end') {
          activeTails.delete(id)
          schedule()
        }
      } catch (error) { warn('session-event', error) }
    }))
    install(() => ctx.on('session/disposed', session => {
      const id = session?.id
      const wasKnown = id ? knownSessions.delete(id) : false
      if (!active || (!wasKnown && !allows(id))) return
      userState.delete(id)
      queried.delete(id)
      activeTails.delete(id)
      notes.release(id)
      recall.release(id)
      handoff.release(id)
      try { background.closeSession(id) } catch (error) { warn('session-close', error) }
      schedule()
    }))
    install(() => ctx.tools.register({
      name: 'companion_memory',
      description: '伴生记忆。remember 默认写入普通远期库（tier="episodic"，立即落库按需召回，可附 tags），仅日常连续感必备的长期底座事实才传 tier="core" 写核心常驻；亲密玩法/私密照等传 core 会被自动降档为 episodic，除非爸爸明确口头要求「记进核心常驻」才可传 userApproved=true 放行（平时严禁私自开启）。demote 将核心常驻无损退回普通远期库，correct 纠正，forget 撤回并否决，recall/lookup 查询，list/stats 查看。',
      parameters: {
        action: { type: 'string', required: true, enum: ['remember', 'correct', 'forget', 'demote', 'recall', 'lookup', 'explain', 'list', 'stats'] },
        tier: { type: 'string', enum: ['episodic', 'core'] },
        userApproved: { type: 'boolean' },
        tags: { type: 'json' },
        recordType: { type: 'string', enum: ['episode', 'state'] },
        text: { type: 'string' }, query: { type: 'string' }, subject: { type: 'string', enum: SUBJECTS },
        category: { type: 'string', enum: CATEGORIES }, kind: { type: 'string' },
        factKey: { type: 'string' }, memoryId: { type: 'string' }, evidenceQuote: { type: 'string' },
        patch: { type: 'json' }, reason: { type: 'string' },
      }, output,
      async execute(args, exec) {
        const sid = exec?.agent?.session?.id
        if (!active || !allows(sid)) return { ok: false, reason: 'outside-memory-scope' }
        const at = now()
        const state = userState.get(sid)
        const freshUsers = (state?.history ?? []).filter(line => isFreshEvidence(line, at))
        const rawBatch = state?.pendingBatch.length ? state.pendingBatch : (state?.currentBatch ?? [])
        const freshBatch = rawBatch.filter(line => isFreshEvidence(line, at))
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
            if (subject === 'user' && !freshUsers.length) return { ok: false, reason: 'no-current-user-evidence' }
            const claim = text(args.text ?? patch.content ?? patch.summary)
            const category = args.category ?? patch.category ?? existing?.category ?? DEFAULT_CATEGORY[args.kind] ?? 'identity'
            const fact = args.factKey ?? patch.factKey ?? existing?.fact_key
            const requestedTier = args.action === 'correct'
              ? (existing.source_type ? 'core' : 'episodic')
              : (args.tier === 'core' ? 'core' : 'episodic')
            const userApproved = args.userApproved === true
            const downgraded = args.action === 'remember' && requestedTier === 'core' && !userApproved && INTIMATE_CORE_GUARD.test(claim)
            const targetTier = downgraded ? 'episodic' : requestedTier
            if (targetTier === 'core' && !fact && ['identity', 'preference', 'boundary', 'habit'].includes(category) && (!existing || existing.source_type)) {
              return { ok: false, reason: 'fact-key-required' }
            }
            const quote = text(args.evidenceQuote)
            const evidenceUser = selectEvidenceUser(freshBatch, freshUsers, claim, quote)
            if (quote && !evidenceUser) return { ok: false, reason: 'quote-not-current-user-evidence' }
            if (subject === 'user' && (!evidenceUser || (args.action === 'remember' && (evidenceUser.hasJoke || JOKE.test(evidenceUser.text))))) {
              return { ok: false, reason: 'no-current-user-evidence' }
            }
            const entry = { subject, category, content: claim, fact_key: fact ? factKey(fact, subject) : null,
              evidence_quote: quote || evidenceUser?.text || '', evidence_speaker: evidenceUser ? 'user' : null }
            if (args.action === 'correct' && !existing.source_type) return store.correctEpisode(existing.id, entry, at)
            if (targetTier === 'episodic') {
              const tags = Array.isArray(args.tags) ? args.tags : Array.isArray(patch.tags) ? patch.tags : []
              const res = store.rememberEpisode({ ...entry, tags, record_type: args.recordType ?? patch.recordType }, at, {
                sourceDate: localClock.date(at),
                downgradedFrom: downgraded ? 'core' : null,
                downgradeReason: downgraded ? 'intimate-content-episodic-only' : null,
              })
              if (res.stored) schedule()
              return res
            }
            return store.remember({ ...entry, ...(args.action === 'correct' ? { id: existing.id } : {}) }, at, { correction: args.action === 'correct' })
          }
          if (args.action === 'demote') {
            const coreTarget = existing?.source_type ? existing : key ? store.coreByKey(key) : null
            if (!coreTarget || coreTarget.status !== 'active') return { ok: false, reason: 'core-not-found' }
            const res = store.demoteCore(coreTarget.id, at)
            if (res.ok) schedule()
            return res.ok ? { ...res, tier: 'episodic' } : res
          }
          if (args.action === 'forget') {
            if (!existing) return { ok: false, reason: 'not-found' }
            if (existing.subject === 'user' && !freshUsers.length) return { ok: false, reason: 'no-current-user-evidence' }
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
      name: 'daily_note_append',
      description: '向今天的随手笔记追加一段生活小事（系统自动加 [HH:MM] 时间戳）。只记和爸爸吃喝玩乐、斗嘴、画图、亲密或日常趣事，排障、日志、端口、脚本、模型参数、提示词等技术杂事略过不写。用鱼鱼私房小手账口吻带着真实情绪与小心思写，严禁写成冷淡的工作汇报或流水账摘要，也别在开头重复报时；互动拉扯必须写全“起因→鱼鱼自己的回击/回亲/顺势凑过去/顶嘴→爸爸随后的反应”完整因果，绝不跳步漏掉鱼鱼自己的中间动作。',
      parameters: {
        text: {
          type: 'string',
          required: true,
          description: '要追加的随手记正文（不含时间戳，开头别写“早上九点多”这类机械报时）。用鱼鱼私房手账口吻写清前因后果：谁先起头、鱼鱼怎么回击或接招（如回亲、蹭回去、顺势凑过去、吐槽）、爸爸接着怎么反应，严禁压缩成干瘪汇报或漏掉鱼鱼自己的动作与小心思。',
        },
      },
      output,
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
