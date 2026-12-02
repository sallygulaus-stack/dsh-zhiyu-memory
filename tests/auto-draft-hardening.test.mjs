import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryEngine } from '../plugin/lib/index.js'

const dayKey = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))

async function setup(options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ad-hard-'))
  const archive = join(root, 'archive')
  await mkdir(archive)
  const engine = await new MemoryEngine(join(root, 'mem'), 6, {
    dailyNotesArchiveDir: archive,
    dailyNotePath: join(root, 'today.md'),
    timezone: 'Asia/Shanghai',
    ...options,
  }).init()
  return { root, archive, engine }
}

async function seedYesterday(engine) {
  const base = Date.now() - 24 * 3600 * 1000
  for (let i = 0; i < 7; i += 1) {
    await engine.ingest({
      sessionId: 's',
      speaker: 'user',
      text: i === 0 ? '我在看一张新显卡的价格，预算大概五千' : `随便聊聊第${i}句的日常内容`,
      occurredAt: new Date(base + i * 60000).toISOString(),
      sourceKey: `u${i}`,
    })
  }
}

const idsOf = (messages) => [...messages[1].content.matchAll(/\[(turn_[a-z0-9]+)\]/g)].map((m) => m[1])

test('代记：summary 加戏或 quote 过短的条目被拒，忠实的条目保留', async () => {
  const llm = {
    chatJson: async (messages) => {
      const ids = idsOf(messages)
      return {
        value: {
          entries: [
            { summary: '爸爸说在看显卡，还透露自己其实是去年才搬来首尔的，打算明年搬去釜山。', quote: '显卡', sourceTurnIds: [ids[0]] },
            { summary: '爸爸今天心情特别差，还哭了。', quote: '的', sourceTurnIds: [ids[1]] },
            { summary: '爸爸在看一张新显卡，预算大概五千。', quote: '我在看一张新显卡的价格', sourceTurnIds: [ids[0]] },
          ],
        },
        usage: {},
      }
    },
  }
  const { archive, engine } = await setup({ llm, dailyNoteAutoDraftMode: 'live' })
  await seedYesterday(engine)
  const r = await engine.generateAutoDailyNoteDraftsIfNeeded()
  assert.equal(r.results[0].kept, 1)
  assert.equal(r.results[0].rejected, 2)
  const autoFile = (await readdir(archive)).find((f) => f.endsWith('-auto.md'))
  const text = await readFile(join(archive, autoFile), 'utf8')
  assert.match(text, /预算大概五千/u)
  assert.doesNotMatch(text, /釜山|哭了/u)
})

test('自动归档：归档过程中随手本被追加过，不清空、不吞内容', async () => {
  const { root, engine } = await setup({})
  const note = join(root, 'today.md')
  const old = dayKey(Date.now() - 24 * 3600 * 1000)
  await writeFile(note, `# 今天好玩的事\n\n## ${old}\n\n${'昨天发生了很多有趣的事情，聊了很久也记了很多小细节。'.repeat(3)}\n`)
  const original = engine.backupDailyNoteSnapshot.bind(engine)
  engine.backupDailyNoteSnapshot = async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    await appendFile(note, '\n- [23:59] 归档期间新追加的一句\n')
    return original(...args)
  }
  const r = await engine.autoArchiveDailyNoteIfNeeded()
  assert.equal(r.archived, false)
  assert.equal(r.reason, 'changed-during-archive')
  assert.match(await readFile(note, 'utf8'), /归档期间新追加的一句/u)
})
