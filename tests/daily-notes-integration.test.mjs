import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryEngine } from '../plugin/lib/index.js'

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
  await writeFile(activeNote, '# 今天好玩的事\n\n## 2026-12-01\n\n上午聊了一点家常。\n', 'utf8')

  const engine = await new MemoryEngine(join(root, 'mem'), 6, {
    timezone: 'Asia/Shanghai',
    dailyNotePath: activeNote,
    dailyNotesArchiveDir: archiveDir,
    dailyNoteReminderMinTurns: 3,
    dailyNoteReminderCooldownMs: 3600 * 1000,
  }).init()

  const futureBase = Date.now() + 60_000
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
  await writeFile(activeNote, '# 今天好玩的事\n\n## 2026-12-01\n\n' + '今天发生了很多有趣的事情，中午吃了羊肉抓饭，晚上吃了金枪鱼海苔泡菜拌饭，还聊了很久关于未来买显卡的事情。'.repeat(2), 'utf8')
  const nextDay = '2026-12-02T02:00:00.000Z'
  const reminder3 = await engine.dailyNoteWakeupReminder('s2', { at: nextDay })
  assert.match(reminder3, /还没归档到/u)
  assert.match(reminder3, /2026-12-01\.md/u)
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
