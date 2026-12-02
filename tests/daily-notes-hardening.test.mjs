import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryEngine, apply } from '../plugin/lib/index.js'

async function setup(options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dn-hard-'))
  const archive = join(root, 'archive')
  await mkdir(archive)
  const engine = await new MemoryEngine(join(root, 'mem'), 6, {
    timezone: 'Asia/Shanghai',
    dailyNotesArchiveDir: archive,
    dailyNotePath: join(root, 'today.md'),
    autoSessionHandoff: true,
    ...options,
  }).init()
  return { root, archive, engine }
}

const candidatesOf = (engine) => [...engine.memories.values()].filter((m) => m.sourceKind === 'daily-note-archive')

test('归档候选到当天及前后1天原话里核对：核对得到的挂上 sourceTurnIds 与 authority=user，只出自笔记的标出并设 authority=assistant', async () => {
  const llm = {
    chatJson: async () => ({
      value: {
        candidates: [
          { kind: 'commitment', summary: '爸爸下周计划买16G显存的显卡', quote: '下周要买16G显存的显卡', factKey: '爸爸.显卡计划', importance: 0.8, reason: '明确计划' },
          { kind: 'fact', summary: '爸爸去年从韩国搬来首尔', quote: '爸爸其实是去年搬来首尔的', factKey: '爸爸.迁居', importance: 0.8, reason: '稳定事实' },
        ],
      },
      usage: {},
    }),
  }
  const { archive, engine } = await setup({ llm })
  const day = engine.todayDateKey()
  // 故意写在前一天晚上（模拟跨午夜聊天记到次日笔记）
  const prevDayIso = new Date(Date.now() - 20 * 3600 * 1000).toISOString()
  await engine.ingest({ sessionId: 's', speaker: 'user', text: '下周想买一张16G显存的显卡', sourceKey: 'u1', occurredAt: prevDayIso, writeMode: 'auto' })
  await writeFile(join(archive, `${day}.md`), `# 今天好玩的事\n## ${day}\n爸爸说下周要买16G显存的显卡。鱼鱼自己脑补了一句：爸爸其实是去年搬来首尔的。\n今天聊得很开心，也有很多别的小细节。\n`)
  await engine.scanArchivedDailyNotes()
  const byKey = Object.fromEntries(candidatesOf(engine).map((m) => [m.factKey, m]))
  assert.equal(byKey['爸爸.显卡计划'].verifiedAgainstTurns, true)
  assert.equal(byKey['爸爸.显卡计划'].verifiedTurnIds.length, 1)
  assert.equal(byKey['爸爸.显卡计划'].sourceTurnIds.length, 1)
  assert.equal(byKey['爸爸.显卡计划'].authority, 'user')
  assert.equal(byKey['爸爸.迁居'].verifiedAgainstTurns, false)
  assert.equal(byKey['爸爸.迁居'].sourceTurnIds.length, 0)
  assert.equal(byKey['爸爸.迁居'].authority, 'assistant')
  assert.match(byKey['爸爸.迁居'].promotionReason, /未在当天原话里核对到/u)
})

test('近义候选不重复：措辞相近的直接去重，并把已有长期记忆交给模型避免再提', async () => {
  let call = 0
  const prompts = []
  const llm = {
    chatJson: async (messages) => {
      prompts.push(messages[1].content)
      return {
        value: {
          candidates: [call++ === 0
            ? { kind: 'fact', summary: '爸爸是东北人，住在哈尔滨', quote: '东北人，住在哈尔滨', factKey: '爸爸.籍贯', importance: 0.8, reason: 'x' }
            : { kind: 'fact', summary: '爸爸是东北人，现在住在哈尔滨', quote: '东北人，现在住在哈尔滨', factKey: '爸爸.老家', importance: 0.8, reason: 'x' }],
        },
        usage: {},
      }
    },
  }
  const { archive, engine } = await setup({ llm })
  await writeFile(join(archive, '2026-11-30.md'), '# 今天好玩的事\n## 2026-11-30\n聊到爸爸是东北人，住在哈尔滨，今天聊得很热闹，还说了很多别的话题和小细节，鱼鱼记了好几条。\n')
  await engine.scanArchivedDailyNotes()
  await writeFile(join(archive, '2026-12-01.md'), '# 今天好玩的事\n## 2026-12-01\n又提到爸爸是东北人，现在住在哈尔滨，今天也聊得很热闹，还说了很多别的话题和小细节，鱼鱼又记了几条。\n')
  await engine.scanArchivedDailyNotes()
  assert.equal(candidatesOf(engine).filter((m) => m.status !== 'deleted').length, 1)
  assert.match(prompts[1], /已有长期记忆\/待确认候选/u)
  assert.match(prompts[1], /爸爸是东北人，住在哈尔滨/u)
})

test('笔记路径配错（是个目录）时，context() 不抛错，聊天不受影响', async () => {
  const { root, engine } = await setup()
  engine.dailyNotePath = root
  await assert.doesNotReject(engine.context('s', '你好呀今天过得怎么样呢'))
  assert.ok(engine.dailyNotesLastError)
})

test('新会话接续：带她的笔记（标明仅作背景参考），同时带笔记之后新产生的日常摘要', async () => {
  const llm = {
    chatJson: async (messages) => {
      const ids = [...messages[1].content.matchAll(/\[(turn_[a-z0-9]+)\]/g)].map((m) => m[1])
      return {
        value: {
          memories: [{
            kind: 'event',
            speaker: 'both',
            summary: '傍晚爸爸换了新显卡，鱼鱼说画面顺滑多了。',
            evidence: '换了新的显卡',
            sourceTurnIds: ids.slice(0, 1),
            factKey: '显卡.更换',
            importance: 0.7,
            durableCandidate: false,
          }],
        },
        usage: {},
      }
    },
  }
  const { root, engine } = await setup({ llm })
  const day = engine.todayDateKey()
  await writeFile(join(root, 'today.md'), `# 今天好玩的事\n## ${day}\n早上九点：起床后鱼鱼和爸爸聊了早饭，爸爸吃了豆浆油条，很开心。\n`)
  await new Promise((resolve) => setTimeout(resolve, 30))
  for (const t of ['爸爸：傍晚我换了新的显卡', '爸爸：画面顺滑多了', '爸爸：下次再试试新游戏']) {
    await engine.ingest({ sessionId: 'old', speaker: 'user', text: t, sourceKey: t })
  }
  await engine.ingest({ sessionId: 'old', speaker: 'assistant', text: '鱼鱼也替爸爸高兴！', sourceKey: 'a1' })
  await engine.consolidateSession('old')
  await engine.refreshDailyNotesCache()
  const ctx = await engine.context('new-session', '你好呀')
  assert.match(ctx, /今日随手笔记/u)
  assert.match(ctx, /非已核验的长期事实/u)
  assert.match(ctx, /笔记之后的日常摘要/u)
  assert.match(ctx, /新显卡/u)
})

test('跨天自动归档兼容带时段的日期标题（如 ## YYYY-MM-DD 凌晨）并按日期合并归档与保留', async () => {
  const { root, archive, engine } = await setup()
  const activeNote = join(root, 'today.md')
  const mixed = [
    '# 今天好玩的事',
    '',
    '## 2026-12-02',
    '白天和爸爸一起看了很久关于显卡参数和静音机箱的评测，准备先列一张备选清单。',
    '',
    '## 2026-12-02 凌晨',
    '半夜又顺手聊了明天早饭想吃煎蛋配热豆浆，还约好周末去逛菜市场。',
    '',
    '## 2026-12-03 凌晨',
    '刚过零点外面起风了，今天要记得把窗户关严实。',
    '',
  ].join('\n')
  await writeFile(activeNote, mixed, 'utf8')

  const res = await engine.autoArchiveDailyNoteIfNeeded({ at: '2026-12-03T01:00:00.000Z' })
  assert.equal(res.archived, true)
  assert.deepEqual(res.keptDates, ['2026-12-03'])

  const archivedText = await readFile(join(archive, '2026-12-02.md'), 'utf8')
  assert.match(archivedText, /## 2026-12-02\n白天/u)
  assert.match(archivedText, /## 2026-12-02 凌晨\n半夜/u)
  assert.doesNotMatch(archivedText, /2026-12-03/u)

  const remaining = await readFile(activeNote, 'utf8')
  assert.match(remaining, /## 2026-12-03 凌晨\n刚过零点/u)
  assert.doesNotMatch(remaining, /2026-12-02/u)
})

test('第2层：daily_note_append 受开关控制、只追加不覆盖，并统计提醒后30分钟转化率', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dn-append-tool-'))
  const archive = join(root, 'archive')
  await mkdir(archive)
  const activeNote = join(root, 'today.md')
  const tools = new Map()
  const prompts = []
  const mockCtx = {
    on: () => () => {},
    get: () => null,
    inject: () => {},
    systemPrompt: {
      getSectionOrder: () => 5000,
      getContextOrder: () => 200,
      section: (s) => prompts.push(s.text),
      context: () => {},
    },
    tools: { register: (def) => tools.set(def.name, def) },
    llm: null,
  }

  const dispose = await apply(mockCtx, {
    root: join(root, 'mem'),
    timezone: 'Asia/Shanghai',
    dailyNotePath: activeNote,
    dailyNotesArchiveDir: archive,
    enableDailyNoteAppendTool: true,
    dailyNoteAutoDraftMode: 'off',
  })

  assert.ok(tools.has('daily_note_append'))
  assert.match(prompts.join('\n'), /只用 daily_note_append 工具追加/u)

  const appendTool = tools.get('daily_note_append')
  const r1 = await appendTool.execute({ text: '早饭吃了煎蛋配豆浆' })
  assert.equal(r1.ok, true)
  const r2 = await appendTool.execute({ text: '下午一起挑了新机箱' })
  assert.equal(r2.ok, true)

  const content = await readFile(activeNote, 'utf8')
  assert.match(content, /早饭吃了煎蛋配豆浆/u)
  assert.match(content, /下午一起挑了新机箱/u)
  dispose()

  // 单独验证提醒文案联动与 30 分钟转化率事件
  const engine = await new MemoryEngine(join(root, 'mem2'), 6, {
    timezone: 'Asia/Shanghai',
    dailyNotePath: activeNote,
    dailyNotesArchiveDir: archive,
    enableDailyNoteAppendTool: true,
    dailyNoteReminderMinTurns: 2,
    dailyNoteReminderCooldownMs: 0,
  }).init()
  const baseMs = Date.now() + 5000
  for (let i = 0; i < 2; i += 1) {
    await engine.ingest({
      sessionId: 's-conv',
      speaker: 'user',
      text: `新聊的有趣细节 ${i}`,
      occurredAt: new Date(baseMs + i * 1000).toISOString(),
      sourceKey: `conv-${i}`,
      writeMode: 'auto',
    })
  }
  const rem = await engine.dailyNoteWakeupReminder('s-conv', { at: new Date(baseMs + 5000).toISOString() })
  assert.match(rem, /调用 daily_note_append/u)

  // 10 分钟后通过工具追加 -> 记录 converted: true
  await new Promise((resolve) => setTimeout(resolve, 25))
  await engine.appendDailyNote('顺手补记了一条', { at: new Date(baseMs + 10 * 60 * 1000).toISOString() })
  const outcome = engine.events.find((e) => e.type === 'daily-note-reminder-outcome')
  assert.ok(outcome)
  assert.equal(outcome.converted, true)
})

test('第4层影子模式与正式模式：按未覆盖对话触发、原话子串硬校验、最多回补3天、旁路-auto.md可被扫描且剥离turn_id', async () => {
  const { root, archive, engine } = await setup({
    dailyNoteAutoDraftMode: 'shadow',
    dailyNoteAutoDraftMinTurns: 3,
    dailyNoteAutoDraftMaxBackfillDays: 3,
    llm: {
      async chatJson(messages) {
        const sys = messages[0].content
        if (sys.includes('随手笔记代记助手')) {
          const ids = [...messages[1].content.matchAll(/\[(turn_[a-z0-9]+)\]/g)].map((m) => m[1])
          return {
            value: {
              entries: [
                {
                  summary: '傍晚爸爸决定周末一起去买静音机箱和 16G 显存显卡',
                  quote: '周末一起去买静音机箱和 16G 显存显卡',
                  sourceTurnIds: ids.slice(0, 1),
                },
                {
                  summary: '爸爸说其实去年买过三台电脑',
                  quote: '根本没说过的编造原话',
                  sourceTurnIds: ids.slice(0, 1),
                },
              ],
            },
          }
        }
        // archive-note-distill
        return {
          value: {
            candidates: [
              {
                kind: 'commitment',
                summary: '爸爸决定周末一起买静音机箱和 16G 显存显卡',
                quote: '傍晚爸爸决定周末一起去买静音机箱和 16G 显存显卡',
                factKey: '计划.买显卡和机箱',
                importance: 0.85,
                reason: '明确硬件计划',
              },
            ],
          },
        }
      },
    },
  })

  // 构造昨天的对话（即便昨天早上写过笔记，下午仍有 3 句未覆盖对话 -> 照样触发）
  const yesterday = '2026-12-01'
  const morningMs = Date.parse('2026-12-01T01:00:00.000Z') // 09:00 CST
  engine.dailyNotesState.archivedSourceMtimes[yesterday] = morningMs
  const afternoonTurns = [
    '周末一起去买静音机箱和 16G 显存显卡吧',
    '顺便看看散热风扇哪个更安静',
    '回来一起装机测试跑模型',
  ]
  for (let i = 0; i < afternoonTurns.length; i += 1) {
    await engine.ingest({
      sessionId: 's-yd',
      speaker: 'user',
      text: afternoonTurns[i],
      occurredAt: new Date(Date.parse('2026-12-01T10:00:00.000Z') + i * 60_000).toISOString(),
      sourceKey: `yd-${i}`,
      writeMode: 'auto',
    })
  }

  // 1) 影子模式：只落 daily-note-shadow/2026-12-01.json，不进 archive，不触发候选扫描，丢弃编造条目
  const shadowRes = await engine.generateAutoDailyNoteDraftsIfNeeded({ at: '2026-12-02T01:00:00.000Z', mode: 'shadow' })
  assert.equal(shadowRes.generated, 1)
  assert.equal(shadowRes.results[0].kept, 1)
  assert.equal(shadowRes.results[0].rejected, 1)
  const shadowJson = JSON.parse(await readFile(join(root, 'mem', 'daily-note-shadow', '2026-12-01.json'), 'utf8'))
  assert.equal(shadowJson.entries.length, 1)
  assert.equal(candidatesOf(engine).length, 0)

  // 2) 切换 live 模式：写旁路 2026-12-01-auto.md，自动扫描并按硬 turnId 核对，新会话接续区分「系统代记」且剥离 turn_id 注释
  const liveRes = await engine.generateAutoDailyNoteDraftsIfNeeded({ at: '2026-12-02T02:00:00.000Z', mode: 'live' })
  assert.equal(liveRes.generated, 1)
  const autoMd = await readFile(join(archive, '2026-12-01-auto.md'), 'utf8')
  assert.match(autoMd, /系统代记/u)

  // 扫描器应自动扫到 2026-12-01-auto.md，且通过旁路硬 turnId 核对
  const cands = candidatesOf(engine)
  assert.equal(cands.length, 1)
  assert.equal(cands[0].sourceFile, '2026-12-01-auto.md')
  assert.equal(cands[0].verifiedAgainstTurns, true)
  assert.equal(cands[0].sourceTurnIds.length, 1)

  // 新会话接续读到 -auto.md：标题标明「昨日系统代记摘录」，且正文不含 turn_id / HTML 注释
  await writeFile(join(root, 'today.md'), '# 今天好玩的事\n\n## 2026-12-02\n\n', 'utf8')
  await engine.refreshDailyNotesCache({ at: '2026-12-02T03:00:00.000Z', skipAutoArchive: true })
  const handoff = engine.dailyNoteHandoffBlock()
  assert.match(handoff, /【昨日系统代记摘录（2026-12-01）】/u)
  assert.doesNotMatch(handoff, /auto_draft_turn_ids|turn_/u)
})

test('近3日随手笔记固定区块：第1轮与第10轮完全一致、同日亲笔与-auto.md共存、超12000字保今天、同日期去重', async () => {
  const { root, archive, engine } = await setup({
    dailyNoteAutoArchive: false,
    dailyNoteHandoffDays: 3,
    dailyNoteHandoffMaxChars: 12000,
  })
  const activeNote = join(root, 'today.md')
  await writeFile(join(archive, '2026-11-28.md'), '# 今天好玩的事\n\n## 2026-11-28\n\n大前天去逛了公园买了热板栗，天气很暖和。\n', 'utf8')
  await writeFile(join(archive, '2026-11-30.md'), '# 今天好玩的事\n\n## 2026-11-30\n\n前天和爸爸一起调了一晚上记忆插件参数，晚饭吃了猪油拌饭。\n', 'utf8')
  await writeFile(join(archive, '2026-12-01.md'), '# 今天好玩的事\n\n## 2026-12-01\n\n昨天聊了攒钱买16G显存显卡的事，中午吃了羊肉抓饭。\n', 'utf8')
  await writeFile(join(archive, '2026-12-01-auto.md'), '# 今天好玩的事（系统代记）\n\n## 2026-12-01\n\n### 系统代记（基于真实对话自动补记）\n- 昨晚补充说要选静音机箱和低噪音散热风扇。\n', 'utf8')
  await writeFile(activeNote, '# 今天好玩的事\n\n## 2026-12-02\n\n今天中午刚煮了番茄牛腩面，下午准备整理相册。\n', 'utf8')

  // 1) 新会话第 1 轮与第 10 轮：笔记区块完全一致（第 10 轮不再消失）
  await engine.refreshDailyNotesCache({ skipAutoArchive: true })
  const blockTurn1 = engine.dailyNoteHandoffBlock()
  for (let i = 1; i <= 10; i += 1) {
    await engine.ingest({
      sessionId: 'sess-long',
      speaker: 'user',
      text: `这是第 ${i} 轮普通闲聊内容`,
      sourceKey: `long-${i}`,
      writeMode: 'auto',
    })
  }
  const ctxTurn10 = await engine.context('sess-long', '随便聊聊第10句')
  const blockTurn10 = engine.dailyNoteHandoffBlock()
  assert.equal(blockTurn10, blockTurn1)
  assert.ok(ctxTurn10.includes(blockTurn1))
  // 应带入最近 3 天：11-30、12-01（亲笔 + -auto.md 两份都带）、12-02；不带更早的 11-28
  assert.match(blockTurn1, /2026-11-30/u)
  assert.match(blockTurn1, /猪油拌饭/u)
  assert.match(blockTurn1, /羊肉抓饭/u)
  assert.match(blockTurn1, /系统代记（2026-12-01 · 2026-12-01-auto\.md）/u)
  assert.match(blockTurn1, /静音机箱/u)
  assert.match(blockTurn1, /番茄牛腩面/u)
  assert.doesNotMatch(blockTurn1, /热板栗/u)

  // 2) 日期去重：随手本日期 === 最新归档日期（2026-12-01）时，12-01 亲笔只出现一次不重复，且往前补足 11-28 凑满 3 天
  await writeFile(activeNote, '# 今天好玩的事\n\n## 2026-12-01\n\n昨天未归档的随手本最新版，记录了羊肉抓饭和晚上的甜品。\n', 'utf8')
  await engine.refreshDailyNotesCache({ skipAutoArchive: true })
  const dedupBlock = engine.dailyNoteHandoffBlock()
  const occurrences = dedupBlock.match(/2026-12-01/gu) || []
  // 标题/正文中 12-01 亲笔只出现一次（不会再重复带 2026-12-01.md 的亲笔归档）
  assert.doesNotMatch(dedupBlock, /归档随手笔记（2026-12-01/u)
  assert.match(dedupBlock, /今日随手笔记（2026-12-01）/u)
  assert.match(dedupBlock, /晚上的甜品/u)
  assert.match(dedupBlock, /系统代记（2026-12-01/u)
  assert.match(dedupBlock, /热板栗/u) // 往前补足 3 天（11-28, 11-30, 12-01）
  assert.ok(occurrences.length >= 2)

  // 3) 超过 12000 字防爆上限：从最旧那天的开头截起，今天的内容永远一字不丢
  const hugeOld = '旧日记重复填充内容。'.repeat(1200) // ~12000 字
  const todayUnique = '今天独一无二的完整内容：爸爸答应周末一起去做手工披萨并给两只猫买新猫爬架。'
  await writeFile(join(archive, '2026-11-30.md'), `# 今天好玩的事\n\n## 2026-11-30\n\n${hugeOld}\n`, 'utf8')
  await writeFile(join(archive, '2026-12-01.md'), `# 今天好玩的事\n\n## 2026-12-01\n\n${'昨天中段内容记录。'.repeat(200)}\n`, 'utf8')
  await writeFile(activeNote, `# 今天好玩的事\n\n## 2026-12-02\n\n${todayUnique}\n`, 'utf8')
  await engine.refreshDailyNotesCache({ skipAutoArchive: true })
  const cappedBlock = engine.dailyNoteHandoffBlock()
  assert.ok(cappedBlock.length <= 12000)
  assert.ok(cappedBlock.includes(todayUnique))
  assert.match(cappedBlock, /较早内容已截断/u)
})
