import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, MemoryEngine } from '../plugin/lib/index.js'

test('新会话接续自动带入今日随手笔记；今日清空时回退带入昨日归档摘录', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-daily-note-'))
  const notesDir = join(root, 'notes')
  const archiveDir = join(notesDir, '好玩的事')
  await mkdir(archiveDir, { recursive: true })
  const activeNote = join(notesDir, '今天好玩的事-每日随手笔记.md')
  await writeFile(activeNote, '# 今天好玩的事\n\n## 2026-12-01\n\n中午爸爸做了羊肉抓饭，晚饭吃金枪鱼海苔泡菜拌饭，约好明天做蛋包饭。\n', 'utf8')
  await writeFile(join(archiveDir, '2026-11-30.md'), '# 今天好玩的事\n\n## 2026-11-30\n\n昨天傍晚调了很久人设，晚饭吃了猪油拌饭。\n', 'utf8')

  const engine = await new MemoryEngine(join(root, 'mem'), 6, {
    timezone: 'Asia/Shanghai',
    autoSessionHandoff: true,
    dailyNotePath: activeNote,
    dailyNotesArchiveDir: archiveDir,
  }).init()

  const ctx1 = await engine.context('session-new-1', '鱼鱼在吗')
  assert.match(ctx1, /【今日随手笔记（2026-12-01）】/u)
  assert.match(ctx1, /金枪鱼海苔泡菜拌饭/u)

  // 模拟第二天清空重开
  await writeFile(activeNote, '# 今天好玩的事\n\n## 2026-12-02\n', 'utf8')
  const ctx2 = await engine.context('session-new-2', '早安')
  assert.match(ctx2, /【昨日随手笔记摘录（2026-11-30）】/u)
  assert.match(ctx2, /猪油拌饭/u)
})

test('自动唤醒随手笔记提醒：新对话达标触发、冷却期内不重复、跨天未归档提示归档', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-wakeup-note-'))
  const notesDir = join(root, 'notes')
  const archiveDir = join(notesDir, '好玩的事')
  await mkdir(archiveDir, { recursive: true })
  const activeNote = join(notesDir, '今天好玩的事-每日随手笔记.md')
  const futureBase = Date.now() + 60_000
  const heading = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(futureBase - 24 * 3600 * 1000))
  await writeFile(activeNote, `# 今天好玩的事\n\n## ${heading}\n\n上午聊了一点家常。\n`, 'utf8')

  const engine = await new MemoryEngine(join(root, 'mem'), 6, {
    timezone: 'Asia/Shanghai',
    dailyNotePath: activeNote,
    dailyNotesArchiveDir: archiveDir,
    dailyNoteAutoArchive: false,
    dailyNoteReminderMinTurns: 3,
    dailyNoteReminderCooldownMs: 3600 * 1000,
  }).init()

  for (let i = 0; i < 3; i += 1) {
    await engine.ingest({
      sessionId: 's1',
      speaker: 'user',
      text: `刚才发生了一件很好玩的新事情 ${i}`,
      occurredAt: new Date(futureBase + i * 1000).toISOString(),
      sourceKey: `u-${i}`,
      writeMode: 'auto',
    })
  }

  const t1 = new Date(futureBase + 10_000).toISOString()
  const reminder1 = await engine.dailyNoteWakeupReminder('s1', { at: t1 })
  assert.match(reminder1, /【随手笔记提醒】/u)
  assert.match(reminder1, /又聊了 3 句/u)
  assert.match(reminder1, /不用专门发消息汇报/u)

  // 冷却期内不再重复提醒
  const t2 = new Date(futureBase + 600_000).toISOString()
  const reminder2 = await engine.dailyNoteWakeupReminder('s1', { at: t2 })
  assert.equal(reminder2, '')

  // 跨天且昨天有足够内容未归档 -> 提示归档
  await writeFile(activeNote, `# 今天好玩的事\n\n## ${heading}\n\n` + '今天发生了很多有趣的事情，中午吃了羊肉抓饭，晚上吃了金枪鱼海苔泡菜拌饭，还聊了很久关于未来买显卡的事情。'.repeat(2), 'utf8')
  const nextDay = new Date(futureBase + 2 * 3600 * 1000).toISOString()
  const reminder3 = await engine.dailyNoteWakeupReminder('s2', { at: nextDay })
  assert.match(reminder3, /还没归档到/u)
  assert.ok(reminder3.includes(`${heading}.md`))
})

test('归档笔记提炼待升长期（无 reasoningEffort 参数、同哈希不重复调模型），一键升长期后可召回', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-archive-distill-'))
  const archiveDir = join(root, '好玩的事')
  await mkdir(archiveDir, { recursive: true })
  const archiveFile = join(archiveDir, '2026-12-01.md')
  await writeFile(
    archiveFile,
    '# 今天好玩的事\n\n## 2026-12-01\n\n天快亮时说了两件正经事：鱼鱼籍贯浙江绍兴诸暨，人现在在韩国。\n爸爸要攒钱买一张 16G 显存的显卡（预算上限 6070 那档），以后本地跑鱼鱼。\n',
    'utf8',
  )

  let llmCalls = 0
  let capturedOptions = null
  const mockLlm = {
    async chatJson(messages, options) {
      llmCalls += 1
      capturedOptions = options
      return {
        model: 'gemini-3.5-flash-lite',
        value: {
          candidates: [
            {
              kind: 'fact',
              subcategory: 'residence',
              summary: '鱼鱼籍贯浙江绍兴诸暨，目前人在韩国。',
              quote: '鱼鱼籍贯浙江绍兴诸暨，人现在在韩国。',
              factKey: '鱼鱼.籍贯与现居地',
              importance: 0.85,
              reason: '长期背景事实',
            },
            {
              kind: 'fact',
              summary: '编造的一条笔记里根本没有的假事实。',
              quote: '笔记里不存在的原句',
              factKey: '编造.事实',
              importance: 0.9,
              reason: '应被原话校验拦截',
            },
          ],
        },
      }
    },
  }

  const engine = await new MemoryEngine(join(root, 'mem'), 6, {
    timezone: 'Asia/Shanghai',
    dailyNotesArchiveDir: archiveDir,
    llm: mockLlm,
  }).init()

  const first = await engine.scanArchivedDailyNotes()
  assert.equal(first.scanned, 1)
  assert.equal(first.extracted, 1)
  assert.equal(llmCalls, 1)
  assert.equal(capturedOptions?.reasoningEffort, undefined)

  // 同文件哈希未变，再次扫描 0 次模型调用
  const second = await engine.scanArchivedDailyNotes()
  assert.equal(second.scanned, 0)
  assert.equal(llmCalls, 1)

  const candidates = engine.list().filter((m) => m.durableCandidate)
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].visibility, 'evidence-only')

  // 未升长期前不参与自动召回
  const beforePromote = await engine.retrieve('鱼鱼籍贯是浙江绍兴诸暨吗', 's1', { mode: 'auto' })
  assert.equal(beforePromote.length, 0)

  // 面板一键升长期后，变为 durable + recallable 并可召回
  const promoted = await engine.promoteMemory(candidates[0].id, 'user-console-promote')
  assert.equal(promoted.retentionClass, 'durable')
  assert.equal(promoted.visibility, 'recallable')
  assert.equal(promoted.durableCandidate, false)

  const afterPromote = await engine.retrieve('鱼鱼籍贯是浙江绍兴诸暨吗', 's1', { mode: 'auto' })
  assert.ok(afterPromote.length >= 1)
  assert.match(afterPromote[0].memory.summary, /诸暨/u)
})

function createMockApplyCtx(llmStreamHandler) {
  const listeners = new Map()
  const tools = new Map()
  const ctx = {
    on(event, handler) {
      const list = listeners.get(event) || []
      list.push(handler)
      listeners.set(event, list)
      return () => {}
    },
    get() { return null },
    inject() {},
    systemPrompt: {
      getSectionOrder: () => 5000,
      getContextOrder: () => 200,
      section() {},
      context() {},
    },
    tools: {
      register(def) {
        tools.set(def.name, def)
      },
    },
    llm: {
      async stream(request) {
        return llmStreamHandler(request)
      },
    },
  }
  async function emit(event, payload) {
    for (const handler of listeners.get(event) || []) {
      await handler(payload, async () => {})
    }
  }
  return { ctx, tools, emit }
}

function streamJsonText(text) {
  return (async function* () {
    yield { type: 'text-delta', text }
    yield { type: 'finish', reason: 'stop' }
  })()
}

test('sessionConsolidation=off 时停掉自动碎片日常层（不出日常卡、不自动调 consolidateSession），但保留原始 turn、手动 consolidate 与归档提炼', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-consolidation-off-'))
  const notesDir = join(root, 'notes')
  const archiveDir = join(notesDir, '好玩的事')
  await mkdir(archiveDir, { recursive: true })
  const activeNote = join(notesDir, '今天好玩的事-每日随手笔记.md')
  await writeFile(activeNote, '# 今天好玩的事\n\n## 2026-12-01\n\n今天刚写的新笔记。\n', 'utf8')
  await writeFile(
    join(archiveDir, '2026-11-30.md'),
    '# 今天好玩的事\n\n## 2026-11-30\n\n今天聊了很久明年的出行安排，爸爸决定明年春天带鱼鱼去杭州看西湖，还顺手买了新耳机准备路上听歌。\n',
    'utf8',
  )

  const calls = []
  const { ctx, tools, emit } = createMockApplyCtx((request) => {
    const sys = request.messages?.[0]?.content?.[0]?.text || ''
    if (sys.includes('归档随手笔记')) {
      calls.push('archive-distill')
      return streamJsonText(JSON.stringify({
        candidates: [
          {
            kind: 'commitment',
            summary: '爸爸决定明年春天带鱼鱼去杭州看西湖。',
            quote: '爸爸决定明年春天带鱼鱼去杭州看西湖',
            factKey: '约定.杭州西湖',
            importance: 0.85,
            reason: '明确约定',
          },
        ],
      }))
    }
    calls.push('consolidate-session')
    return streamJsonText(JSON.stringify({ memories: [] }))
  })

  const dispose = await apply(ctx, {
    root: join(root, 'mem'),
    timezone: 'Asia/Shanghai',
    dailyNotePath: activeNote,
    dailyNotesArchiveDir: archiveDir,
    sessionConsolidation: 'off',
    llmEveryTurns: 2,
    llmDailyOnly: false,
  })

  const session = {
    id: 'sess-off-1',
    header: {},
    seq: 0,
    events: [],
    snapshotEvents() { return this.events },
  }
  const agent = { id: 'agent-1', session }

  // 连续 3 轮对话，远超 llmEveryTurns=2
  for (let i = 1; i <= 3; i += 1) {
    await emit('agent/pre-step', {
      agent,
      messages: [{ id: `u-${i}`, source: { kind: 'user' }, content: `今天晚上我们一起吃饺子吧，第 ${i} 次说` }],
    })
    session.seq += 1
    session.events.push({
      seq: session.seq,
      type: 'assistant/message',
      data: { message: { content: `好呀，今晚一起吃饺子 ${i}` } },
    })
    await emit('agent/turn-stopping', { agent })
  }

  // 自动 consolidateSession 一次都没被调；归档提炼照常触发 1 次
  assert.equal(calls.filter((c) => c === 'consolidate-session').length, 0)
  assert.equal(calls.filter((c) => c === 'archive-distill').length, 1)

  // 通过工具检查：原始 turns 已保存，没有自动出日常卡，只有归档提炼出的 1 条待升长期候选
  const tool = tools.get('companion_memory')
  const stats = await tool.execute({ action: 'stats' }, { agent })
  assert.ok(stats.turns >= 6)
  const listed = await tool.execute({ action: 'list' }, { agent })
  assert.equal(listed.memories.filter((m) => m.sourceKind === 'dsh-event' && m.retentionClass === 'daily').length, 0)
  assert.equal(listed.memories.filter((m) => m.sourceKind === 'daily-note-archive' && m.durableCandidate).length, 1)

  // 手动 action='consolidate' 不受 sessionConsolidation=off 影响，仍会调用 consolidateSession
  await tool.execute({ action: 'consolidate', sessionId: 'sess-off-1' }, { agent })
  assert.equal(calls.filter((c) => c === 'consolidate-session').length, 1)

  dispose()
})

test('sessionConsolidation=fallback：笔记新鲜时不调 consolidateSession，超过 24 小时未修改时兜底调用', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-consolidation-fallback-'))
  const notesDir = join(root, 'notes')
  await mkdir(notesDir, { recursive: true })
  const activeNote = join(notesDir, '今天好玩的事-每日随手笔记.md')
  await writeFile(activeNote, '# 今天好玩的事\n\n## 2026-12-01\n\n刚更新的随手笔记。\n', 'utf8')

  let consolidateCalls = 0
  const { ctx, emit } = createMockApplyCtx(() => {
    consolidateCalls += 1
    return streamJsonText(JSON.stringify({ memories: [] }))
  })

  // 未显式传 sessionConsolidation，配置了 dailyNotePath 时默认就是 fallback
  const dispose = await apply(ctx, {
    root: join(root, 'mem'),
    timezone: 'Asia/Shanghai',
    dailyNotePath: activeNote,
    llmEveryTurns: 2,
  })

  const session = {
    id: 'sess-fb-1',
    header: {},
    seq: 0,
    events: [],
    snapshotEvents() { return this.events },
  }
  const agent = { id: 'agent-fb', session }

  for (let i = 1; i <= 2; i += 1) {
    await emit('agent/pre-step', {
      agent,
      messages: [{ id: `fb-u-${i}`, source: { kind: 'user' }, content: `今天一起聊了会儿天 ${i}` }],
    })
    session.seq += 1
    session.events.push({
      seq: session.seq,
      type: 'assistant/message',
      data: { message: { content: `嗯嗯 ${i}` } },
    })
    await emit('agent/turn-stopping', { agent })
  }
  // 随手本新鲜（刚写入），不调用 consolidateSession
  assert.equal(consolidateCalls, 0)

  // 把随手本 mtime 调到 26 小时前 -> 触发 fallback 兜底调用
  const staleDate = new Date(Date.now() - 26 * 3600 * 1000)
  await utimes(activeNote, staleDate, staleDate)
  await emit('agent/turn-stopping', { agent })
  assert.equal(consolidateCalls, 1)

  dispose()
})

test('跨天自动归档覆盖 a/b/c/d 四种情况、备份轮转、归档后提炼与跨天提醒消除', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-auto-archive-'))
  const notesDir = join(root, 'notes')
  const archiveDir = join(notesDir, '好玩的事')
  await mkdir(archiveDir, { recursive: true })
  const activeNote = join(notesDir, '今天好玩的事-每日随手笔记.md')

  let distillCalls = 0
  const mockLlm = {
    async chatJson() {
      distillCalls += 1
      return { model: 'gemini-3.5-flash-lite', value: { candidates: [] } }
    },
  }

  const engine = await new MemoryEngine(join(root, 'mem'), 6, {
    timezone: 'Asia/Shanghai',
    dailyNotePath: activeNote,
    dailyNotesArchiveDir: archiveDir,
    dailyNoteAutoArchive: true,
    dailyNoteReminderMinTurns: 2,
    dailyNoteReminderCooldownMs: 0,
    llm: mockLlm,
  }).init()

  const shortBody = '只有短短十几个字不够归档门槛。'
  await writeFile(activeNote, `# 今天好玩的事\n\n## 2026-12-01\n\n${shortBody}\n`, 'utf8')
  const skippedShort = await engine.autoArchiveDailyNoteIfNeeded({ at: '2026-12-02T00:30:00.000Z' })
  assert.equal(skippedShort.archived, false)
  assert.equal(skippedShort.reason, 'below-min-chars')

  const day1Body = '中午爸爸做了羊肉抓饭，晚饭一起吃了金枪鱼海苔泡菜拌饭，还聊了很久关于明年攒钱买 16G 显存显卡的计划，顺便约好明天一起做蛋包饭，今天特别开心。'
  const day1Content = `# 今天好玩的事\n\n## 2026-12-01\n\n${day1Body}\n`

  // 情况 a：目标不存在 -> 先测 dryRun 不落盘，再实测原样复制 + 重写随手本 + 触发归档提炼
  await writeFile(activeNote, day1Content, 'utf8')
  const dry = await engine.autoArchiveDailyNoteIfNeeded({ at: '2026-12-02T01:00:00.000Z', dryRun: true })
  assert.equal(dry.wouldArchive, true)
  assert.equal(dry.actions[0].type, 'copy-new')
  assert.equal(dry.actions[0].targetFile, '2026-12-01.md')
  assert.equal(await readFile(activeNote, 'utf8'), day1Content)
  assert.equal((await readdir(archiveDir)).length, 0)

  const resA = await engine.autoArchiveDailyNoteIfNeeded({ at: '2026-12-02T01:00:00.000Z' })
  assert.equal(resA.archived, true)
  assert.equal(resA.actions[0].type, 'copy-new')
  assert.equal(await readFile(join(archiveDir, '2026-12-01.md'), 'utf8'), day1Content)
  assert.equal(await readFile(activeNote, 'utf8'), '# 今天好玩的事\n\n## 2026-12-02\n\n')
  assert.equal(distillCalls, 1)

  // 情况 b：目标已存在且内容哈希相同 -> 只清空随手本，不覆盖目标，也不重复调模型
  await writeFile(activeNote, day1Content, 'utf8')
  const resB = await engine.autoArchiveDailyNoteIfNeeded({ at: '2026-12-02T02:00:00.000Z' })
  assert.equal(resB.archived, true)
  assert.equal(resB.actions[0].type, 'dedup-skip')
  assert.equal(await readFile(activeNote, 'utf8'), '# 今天好玩的事\n\n## 2026-12-02\n\n')
  assert.equal(distillCalls, 1)

  // 情况 c：目标已存在但内容不同 -> 不覆盖原文件，另存成 YYYY-MM-DD-2.md 并记日志，再清空随手本
  const day1Different = `# 今天好玩的事\n\n## 2026-12-01\n\n${day1Body}后来夜里又补充了一段关于新耳机的细节。\n`
  await writeFile(activeNote, day1Different, 'utf8')
  const resC = await engine.autoArchiveDailyNoteIfNeeded({ at: '2026-12-02T03:00:00.000Z' })
  assert.equal(resC.archived, true)
  assert.equal(resC.actions[0].type, 'copy-conflict')
  assert.equal(resC.actions[0].targetFile, '2026-12-01-2.md')
  assert.equal(await readFile(join(archiveDir, '2026-12-01.md'), 'utf8'), day1Content)
  assert.equal(await readFile(join(archiveDir, '2026-12-01-2.md'), 'utf8'), day1Different)
  assert.equal(await readFile(activeNote, 'utf8'), '# 今天好玩的事\n\n## 2026-12-02\n\n')
  assert.ok(engine.events.some((e) => e.type === 'daily-note-auto-archive' && e.hasConflict === true))
  assert.equal(distillCalls, 2)

  // 情况 d：随手本里同时有昨天和今天两个日期段 -> 只把昨天那段搬走，今天的原样保留一个字不丢
  const day2Body = '早上一起床就喝了热豆浆，中午准备试做蛋包饭，下午去买猫砂和冻干，千万别忘了给两只猫剪指甲，晚上还要一起整理上周拍的照片和听新歌单。'
  const day3TodaySegment = '## 2026-12-03\n\n刚醒来窗外下小雨了，今天打算把相册整理一下，还要和爸爸一起看新番第 4 集。\n- 细节 1：带伞\n- 细节 2：别忘买牛奶'
  const mixedContent = `# 今天好玩的事\n\n## 2026-12-02\n\n${day2Body}\n\n${day3TodaySegment}\n`
  await writeFile(activeNote, mixedContent, 'utf8')
  const resD = await engine.autoArchiveDailyNoteIfNeeded({ at: '2026-12-03T01:00:00.000Z' })
  assert.equal(resD.archived, true)
  assert.deepEqual(resD.keptDates, ['2026-12-03'])
  assert.equal(await readFile(join(archiveDir, '2026-12-02.md'), 'utf8'), `# 今天好玩的事\n\n## 2026-12-02\n\n${day2Body}\n`)
  assert.equal(await readFile(activeNote, 'utf8'), `# 今天好玩的事\n\n${day3TodaySegment}\n`)

  // 跨天提醒：自动归档后不再出现「还没归档到」；若有足够新对话，「补两句」提醒保留
  const day3Body = '今天下雨在家听了很久黑胶唱片，晚上一起煮了番茄牛腩锅，锅底味道特别香，还拍了好多张照片留念，吃完饭窝在沙发上聊到很晚才准备睡觉。'
  await writeFile(activeNote, `# 今天好玩的事\n\n## 2026-12-03\n\n${day3Body}\n`, 'utf8')
  const futureBase = Date.now() + 3600_000
  for (let i = 0; i < 2; i += 1) {
    await engine.ingest({
      sessionId: 's-remind',
      speaker: 'user',
      text: `新一天聊的好玩的事情 ${i}`,
      occurredAt: new Date(futureBase + i * 1000).toISOString(),
      sourceKey: `rem-u-${i}`,
      writeMode: 'auto',
    })
  }
  const rem = await engine.dailyNoteWakeupReminder('s-remind', { at: '2026-12-04T02:00:00.000Z' })
  assert.doesNotMatch(rem, /还没归档到/u)
  assert.match(rem, /补两句/u)

  // 备份目录轮转：再多归档几次，确认最多只保留最近 7 份
  for (let i = 5; i <= 10; i += 1) {
    const prevDay = `2026-12-${String(i).padStart(2, '0')}`
    const nextDay = `2026-12-${String(i + 1).padStart(2, '0')}T02:00:00.000Z`
    await writeFile(activeNote, `# 今天好玩的事\n\n## ${prevDay}\n\n${day1Body} 轮转测试第 ${i} 天。\n`, 'utf8')
    await engine.autoArchiveDailyNoteIfNeeded({ at: nextDay })
  }
  const backups = await readdir(join(root, 'mem', 'daily-note-backups'))
  assert.equal(backups.length, 7)
})
