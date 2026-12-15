import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { Background, validatedObservation } from '../lib/background.mjs'
import { Bridge, sourceTime, userInputs } from '../lib/bridge.mjs'
import { backgroundClient, backgroundFallbackClient } from '../lib/clients.mjs'
import { clock, count, DAY, hash, RECALL_KIND, unitVector } from '../lib/domain.mjs'
import { start } from '../lib/index.mjs'
import { DailyNotes } from '../lib/notes.mjs'
import { installRequestTail } from '../lib/request-tail.mjs'
import { MemoryStore } from '../lib/store.mjs'

const at = Date.parse('2026-12-04T01:00:00Z')
const local = clock()
const db = t => { const s = new MemoryStore(); t.after(() => s.close()); return s }
const note = (date, value = '') => `# 今天好玩的事\n\n## ${date}\n\n${value}\n`
const digestItem = (quote, tags = ['石锅拌饭', '石桥食堂']) => ({ recordType: 'episode', subject: 'shared', content: quote, quote, tags })
const completion = (value, finish_reason = 'stop') => Response.json({
  choices: [{ finish_reason, message: { content: typeof value === 'string' ? value : JSON.stringify(value) } }],
})

async function notesFixture(t, options = {}) {
  const parent = resolve(tmpdir())
  const root = await mkdtemp(join(parent, 'zhiyu-memory-fixture-'))
  t.after(async () => {
    assert.equal(dirname(resolve(root)), parent)
    await rm(root, { recursive: true, force: true })
  })
  const path = join(root, 'active.md')
  const archive = join(root, 'archive')
  await mkdir(archive)
  return { root, path, archive, notes: new DailyNotes({ path, archive, root, clock: local, ...options }) }
}

test('daily snapshot is frozen per session; new session, compaction and new day reload', async t => {
  const { notes, path, archive } = await notesFixture(t)
  await writeFile(path, note('2026-12-04', '- 初版只在开场读取'))
  await writeFile(join(archive, '2026-12-03.md'), note('2026-12-03', '- 昨日亲笔'))
  const initial = await notes.snapshot('a', 0, at)
  await notes.append('追加但不击穿当轮前缀', at)
  await writeFile(join(archive, '2026-12-03-auto.md'), note('2026-12-03', '- 白天补入的代记'))
  assert.equal(await notes.snapshot('a', 0, at + 5), initial)
  assert.match(await notes.snapshot('b', 0, at + 5), /追加但不击穿/)
  assert.doesNotMatch(notes.cached('b'), /白天补入的代记/)
  assert.match(await notes.snapshot('a', 1, at + 5), /追加但不击穿/)
  const nextDay = await notes.snapshot('a', 1, at + DAY)
  assert.match(nextDay, /白天补入的代记/)
  assert.match(await readFile(join(archive, '2026-12-04.md'), 'utf8'), /追加但不击穿/)
})

test('concurrent append preserves every entry, handles archive collisions and protects headings', async t => {
  const { notes, path, archive, root } = await notesFixture(t)
  await writeFile(path, note('2026-12-03', '短原文也该归档'))
  await writeFile(join(archive, '2026-12-03.md'), note('2026-12-03', '已存在但不是同一份'))
  await Promise.all(Array.from({ length: 20 }, (_, index) => notes.append(`写入项:${index};\n## 2088-01-01`, at)))
  const active = await readFile(path, 'utf8')
  assert.equal((active.match(/^## 2026-12-04$/gmu) ?? []).length, 1)
  assert.doesNotMatch(active, /^## 2088-01-01/mu)
  for (let index = 0; index < 20; index++) assert.match(active, new RegExp(`写入项:${index};`, 'u'))
  assert.match(await readFile(join(archive, '2026-12-03.md'), 'utf8'), /不是同一份/)
  assert.match(await readFile(join(archive, '2026-12-03-2.md'), 'utf8'), /短原文也该归档/)
  assert.equal((await readdir(join(root, 'daily-note-backups'))).length, 1)
})

test('diary block has a hard 12000-character cap with most recent text prioritized', async t => {
  const { notes, path, archive } = await notesFixture(t)
  await writeFile(path, note('2026-12-04', `${'今'.repeat(16_000)}留下今天末尾`))
  await writeFile(join(archive, '2026-12-03.md'), note('2026-12-03', '较旧材料'))
  const block = await notes.snapshot('a', 0, at)
  assert.ok(count(block) <= 12_000)
  assert.match(block, /留下今天末尾/)
  assert.doesNotMatch(block, /较旧材料/)
})

const line = (id, speaker, value, time = at) => ({ id, speaker, text: value, at: time })
const observation = (id, quote, content = quote, over = {}) => ({
  lineId: id, quote, content, subject: 'user', category: 'habit', factKey: 'user.下班时间', joke: false, ...over,
})

test('evidence validation rejects assistant echoes, forged quotes, jokes, negation and multi-part premises', () => {
  const rumor = '爸爸五点下班'
  const real = '我常常七点下班'
  const check = (candidate, lines) => validatedObservation(candidate, lines, new Set(lines.map(row => row.id)), local)
  assert.equal(check(observation('a', rumor), [line('a', 'zhiyu', rumor)]), null)
  assert.equal(check(observation('a', real), [line('a', 'user', '我七点到家')]), null)
  assert.equal(check(observation('a', real), [line('a', 'user', `如果${real}`)]), null)
  assert.equal(check(observation('a', real), [line('a', 'user', `${real}，逗你的`)]), null)
  assert.equal(check(observation('a', '七点下班'), [line('a', 'user', '我不是七点下班')]), null)
  assert.equal(check(observation('a', '是的', rumor, { premiseId: 'x' }),
    [line('x', 'zhiyu', `${rumor}还是七点下班？`), line('a', 'user', '是的', at + 1)]), null)
  const success = check(observation('a', '是的', '五点下班', { premiseId: 'x' }),
    [line('x', 'zhiyu', '你通常五点下班吗？'), line('a', 'user', '是的', at + 1)])
  assert.equal(success.evidence.speaker, 'user')
  assert.match(success.evidence.premise, /五点/)
  assert.ok(check(observation('a', '对', '五点下班', { premiseId: 'x' }),
    [line('x', 'zhiyu', '你通常五点下班吗？'), line('a', 'user', '对', at + 1)]))
  assert.equal(check(observation('a', real), [line('a', 'user', real)]).entry.content, real)
})

test('shared and self claims need a real same-exchange response', () => {
  const claim = '我们每周看一部短片'
  const candidate = observation('a', claim, claim, { subject: 'shared', category: 'relationship', factKey: 'shared.短片' })
  const l = line('a', 'zhiyu', claim)
  const yes = line('b', 'user', '就这么定了', at + 1000)
  assert.equal(validatedObservation(candidate, [l], new Set(['a']), local), null)
  assert.equal(validatedObservation(candidate, [l, line('b', 'user', '哈哈')], new Set(['a', 'b']), local), null)
  assert.equal(validatedObservation(candidate, [l, yes], new Set(['b']), local).evidence.turn_id, 'b')
})

test('an owner first-person habit cannot become a Zhiyu memory even with a fabricated pending ID', () => {
  const raw = '我平时都是下午一两点起床，夜行性作息'
  const pending = [{ id: 'old', subject: 'zhiyu', fact_key: 'zhiyu.sleep.schedule', candidate_content: raw }]
  const candidate = observation('owner', raw, raw, { subject: 'zhiyu', factKey: 'sleep_schedule', pendingId: 'old' })
  assert.equal(validatedObservation(candidate, [line('owner', 'user', raw)], new Set(['owner']), local, pending), null)
  const real = '小鱼平时喜欢傍晚散步'
  assert.equal(validatedObservation(observation('owner', real, real, { subject: 'zhiyu', factKey: 'walking' }),
    [line('owner', 'user', real)], new Set(['owner']), local).entry.subject, 'zhiyu')
})

test('background sends pending values back and promotes different phrasing under their canonical key', async t => {
  let now = at
  const s = db(t)
  const first = '我晚饭一般吃白米饭'
  const second = '晚餐我更爱吃白米饭'
  const worker = new Background({
    store: s, notes: {}, clock: local, now: () => now,
    extractor: { async extract(instructions, input) {
      assert.match(instructions, /pendingId/u)
      const row = input.lines.at(-1)
      assert.equal(row.speakerId, 'user')
      if (row.id === 'day1') {
        assert.equal(input.pending.length, 0)
        return [observation(row.id, row.text, row.text, { factKey: 'dinner.preference', category: 'preference' })]
      }
      const [old] = input.pending
      assert.deepEqual({ key: old.fact_key, subject: old.subject, content: old.candidate_content },
        { key: 'user.dinner.preference', subject: 'user', content: first })
      assert.ok(input.factKeys.includes(old.fact_key))
      return [observation(row.id, row.text, row.text, { factKey: 'food.preference', pendingId: old.id, category: 'preference' })]
    } },
  })
  t.after(() => worker.stop())
  worker.capture('one', line('day1', 'user', first, now))
  worker.closeSession('one')
  await worker.run()
  assert.equal(s.stats().core_memories, 0)
  now += DAY
  worker.capture('two', line('day2', 'user', second, now))
  worker.closeSession('two')
  await worker.run()
  const [promoted] = s.activeCore()
  assert.equal(promoted.fact_key, 'user.dinner.preference')
  assert.equal(promoted.content, first)
  assert.equal(promoted.last_confirmed_at, now)
  assert.equal(s.stats().observation_pool, 1)
})

test('archived diary accepts three grounded paraphrases, audits rejects, and revisits a v1 empty result', async t => {
  const { notes, archive } = await notesFixture(t)
  const file = '2026-11-29.md'
  const quotes = [
    '我把语音技能装在了自己身上，挂到小鱼的声音工具。',
    '我们给 AGENTS.md 定了工作区的边界，专门区分了配置权限。',
    'gateway.py 报错了，我截了张图作为截图留档。',
    '这回没有启用网关服务，保留了终端截图。',
  ]
  const raw = note('2026-11-29', quotes.join('\n'))
  await writeFile(join(archive, file), raw)
  const s = db(t)
  s.setMeta('notes:last-complete', local.date(at))
  s.setMeta(`notes:digested:${file}`, { hash: hash(raw), at, extracted: 0 })
  const summaries = [
    ['语音技能装自己身上', quotes[0], ['语音技能', '声音工具']],
    ['把工作区边界写进 AGENTS.md', quotes[1], ['AGENTS.md', '工作区']],
    ['给 gateway.py 的翻车留了截图', quotes[2], ['gateway.py', '终端截图']],
    ['启用网关服务，留了终端截图', quotes[3], ['网关服务', '终端截图']],
    ['把 32 个工作区边界写进 AGENTS.md', quotes[1], ['AGENTS.md', '工作区']],
    ['语音技能装自己身上', '并不存在的原话', ['语音技能', '声音工具']],
    ['装好了声卡插件和三台硬件', quotes[0], ['语音技能', '声音工具']],
  ]
  let digests = 0
  const worker = new Background({ store: s, notes, clock: local, now: () => at,
    extractor: { async extract(_instructions, input) {
      assert.equal(input.source, raw)
      digests++
      return summaries.map(([content, quote, tags]) => ({ recordType: 'episode', subject: 'shared', content, quote, tags }))
    } },
    embedding: { enabled: true, profile: 'test/2', model: 'test', async embed(values) { return values.map(() => unitVector([1, 0])) } },
  })
  t.after(() => worker.stop())
  await worker.run()
  await worker.run()
  const audit = s.meta(`notes:digested:${file}`)
  assert.deepEqual([audit.rawItems, audit.accepted, audit.dropped, audit.inserted], [7, 3, 4, 3])
  assert.equal(digests, 1)
  assert.equal(s.stats().observation_pool, 0)
  assert.equal(s.stats().core_memories, 0)
  assert.equal(s.get('SELECT count(*) AS total FROM episodic_memories WHERE embedding_dim=2').total, 3)
})

test('background consumes incremental original batches and keeps notes on the episodic side', async t => {
  const { notes, archive } = await notesFixture(t)
  await writeFile(join(archive, '2026-11-30.md'), note('2026-11-30', '我们一起看了纸灯展，路过石桥。'))
  await writeFile(join(archive, '2026-12-02.md'), note('2026-12-02', '近期日记不能消化。'))
  let now = at
  const seen = []
  const extractor = { async extract(_instructions, input) {
    seen.push(input)
    if ('source' in input) return [
      { recordType: 'episode', subject: 'shared', content: '我们一起看了纸灯展', quote: '我们一起看了纸灯展', tags: ['纸灯展', '石桥'] },
      { recordType: 'state', subject: 'user', content: '爸爸五点下班', factKey: 'user.下班时间', quote: '我们一起看了纸灯展', tags: ['纸灯展', '石桥'] },
    ]
    return input.lines.map(item => observation(item.id, item.text))
  } }
  const s = db(t)
  const worker = new Background({ store: s, notes, clock: local, extractor, now: () => now })
  t.after(() => worker.stop())
  worker.capture('x', { ...line('fake', 'user', '我常常七点下班'), sourceKind: RECALL_KIND })
  worker.capture('x', line('echo', 'zhiyu', '爸爸五点下班'))
  worker.capture('x', line('u1', 'user', '我常常七点下班'))
  await worker.run()
  assert.equal(s.stats().episodic_memories, 1)
  assert.equal(s.stats().observation_pool, 0)
  assert.equal(s.stats().core_memories, 0)
  now += 16 * 60_000
  await worker.run()
  assert.equal(s.stats().observation_pool, 1)
  assert.ok(!seen.some(input => input.lines?.some(item => item.id === 'fake')))
  now += DAY
  worker.capture('x', line('u2', 'user', '我常常七点下班', now))
  worker.closeSession('x')
  await worker.run()
  assert.equal(s.stats().core_memories, 1)
  assert.equal(s.stats().episodic_memories, 1)
  assert.equal(seen.filter(input => input.date === '2026-11-30').length, 1)
  assert.equal(seen.filter(input => input.date === '2026-12-02').length, 1)
})

test('background runs at twelve user turns and does not move the cursor on extractor failure', async t => {
  let now = at
  let attempts = 0
  const s = db(t)
  const worker = new Background({ store: s, notes: {}, clock: local, now: () => now,
    extractor: { async extract(_instructions, input) {
      attempts++
      assert.equal(input.lines.length, 12)
      if (attempts === 1) throw new Error('provider failure')
      return []
    } },
  })
  t.after(() => worker.stop())
  for (let index = 0; index < 11; index++) worker.capture('x', line(`u${index}`, 'user', `第${index}个对话`, now))
  await worker.run()
  assert.equal(attempts, 0)
  worker.capture('x', line('u11', 'user', '第十二个对话', now))
  await worker.run()
  assert.equal(s.meta('dialogue:pending:x').lines.length, 12)
  now += 180_000
  await worker.run()
  assert.equal(attempts, 2)
  assert.equal(s.meta('dialogue:pending:x').lines.length, 0)
})

test('observe and digest prompts show positive JSON examples before the empty-input rule', async t => {
  const { notes, archive } = await notesFixture(t)
  const s = db(t)
  const quote = '我们在石桥食堂点了石锅拌饭。'
  await writeFile(join(archive, '2026-11-29.md'), note('2026-11-29', quote))
  const prompts = []
  const worker = new Background({ store: s, notes, clock: local, now: () => at, extractor: {
    async extract(prompt, input) {
      const sample = JSON.parse(prompt.split('\n')[1])
      assert.equal(sample.items.length, 1)
      assert.equal(typeof sample.items[0].quote, 'string')
      assert.equal(prompt.match(/\{"items":\[\]\}/gu)?.length, 1)
      assert.match(prompt, /当输入确实没有任何值得记录的信息时，才返回 \{"items":\[\]\}。$/u)
      if (input.lines) assert.equal(sample.items[0].joke, false)
      else assert.equal(sample.items[0].tags.length, 2)
      prompts.push(input.lines ? 'observe' : 'digest')
      return []
    },
  }, fallback: {
    async extract() { assert.fail('valid empty output must not trigger fallback for dialogue or a short diary') },
  } })
  t.after(() => worker.stop())
  worker.capture('x', line('owner', 'user', '我常常七点下班'))
  worker.closeSession('x')
  await worker.run()
  assert.deepEqual(prompts, ['observe', 'digest'])
  assert.equal(s.meta('notes:digested:2026-11-29.md').rawItems, 0)
  assert.deepEqual(s.metaKeys('background:fallback:'), [])
})

test('background client retries each of the four eligible failure classes on the independent fallback once', async t => {
  const date = '2026-11-29'
  const quote = '我们在石桥食堂点了石锅拌饭。'
  for (const [label, reason, reply] of [
    ['HTTP', 'http-error', () => new Response('unavailable', { status: 503 })],
    ['timeout', 'timeout', () => new Promise(() => {})],
    ['non-stop', 'bad-finish-reason', () => completion({ items: [] }, 'content_filter')],
    ['malformed JSON', 'invalid-json', () => completion('{invalid')],
    ['missing items', 'invalid-json', () => completion({ wrong: [] })],
    ['long empty', 'empty-on-long-diary', () => completion({ items: [] })],
  ]) {
    await t.test(label, async t => {
      const { notes, archive } = await notesFixture(t)
      await writeFile(join(archive, `${date}.md`), note(date, `${quote}\n${'文'.repeat(300)}`))
      const s = db(t)
      const requests = []
      const extractor = backgroundClient({}, async (url, options) => {
        requests.push([url.href, JSON.parse(options.body)])
        return reply()
      }, { timeoutMs: 30 })
      const fallback = backgroundFallbackClient({}, async (url, options) => {
        requests.push([url.href, JSON.parse(options.body), options.headers.Authorization?.startsWith('Bearer ')])
        return completion({ items: [digestItem(quote)] })
      }, { DSH_MEMORY_FALLBACK_BASE_URL: 'https://api.deepseek.com', DSH_MEMORY_FALLBACK_API_KEY: ['test', 'fixture'].join('-') })
      const worker = new Background({ store: s, notes, clock: local, now: () => at, extractor, fallback })
      t.after(() => worker.stop())
      await worker.run()
      assert.equal(requests.length, 2)
      assert.equal(requests[0][1].model, 'gemini-3.5-flash-lite')
      assert.equal(requests[0][1].thinking, undefined)
      assert.equal(requests[1][0], 'https://api.deepseek.com/v1/chat/completions')
      assert.equal(requests[1][1].model, 'deepseek-flash')
      assert.deepEqual(requests[1][1].thinking, { type: 'disabled' })
      assert.deepEqual(requests[1][1].messages, requests[0][1].messages)
      assert.equal(requests[1][2], true)
      assert.deepEqual(s.meta(`background:fallback:notes:${date}.md`), { at, operation: 'digest', reason, outcome: 'recovered' })
      assert.equal(s.meta(`notes:digested:${date}.md`).rawItems, 1)
      assert.equal(s.meta('notes:last-complete:v2'), local.date(at))
    })
  }
})

test('fallback is opt-in and honors its own config and environment independently', async () => {
  assert.equal(backgroundFallbackClient({}, undefined, {}), null)
  const requests = []
  const fetchImpl = async (url, { body, headers }) => {
    requests.push({ url: url.href, model: JSON.parse(body).model, authorized: Boolean(headers.Authorization) })
    return completion({ items: [] })
  }
  const env = { DSH_MEMORY_FALLBACK_BASE_URL: 'http://127.0.0.1:9330', DSH_MEMORY_FALLBACK_MODEL: 'env-flash' }
  await backgroundFallbackClient({}, fetchImpl, env).extract('prompt', {})
  await backgroundFallbackClient({ baseUrl: 'http://127.0.0.1:9331/v1', model: 'config-flash' }, fetchImpl, env).extract('prompt', {})
  assert.deepEqual(requests, [
    { url: 'http://127.0.0.1:9330/v1/chat/completions', model: 'env-flash', authorized: false },
    { url: 'http://127.0.0.1:9331/v1/chat/completions', model: 'config-flash', authorized: false },
  ])
})

test('diary timestamps follow the matching entry in Beijing time and labels preserve times and entities', async t => {
  const { notes, archive } = await notesFixture(t)
  const s = db(t)
  const date = '2026-11-29'
  const early = '换了桌面的石桥壁纸。'
  const afternoon = '修好了 Edge 扩展的按钮。'
  const night = '试用了星海工具。'
  const unknown = '更新了砂糖配方，试了一点柠檬汁。'
  const dawn = '五点试用了录音工具。'
  const dusk = '傍晚六点多打开了调色板。'
  const noon = '十二点半点了石锅拌饭。'
  await writeFile(join(archive, `${date}.md`), note(date,
    `- [08:26] 换班之后\n  ${early}\n- [14:19] ${afternoon}\n## ${date} 深夜\n${night}\n## ${date}\n${[unknown, dawn, dusk, noon].join('\n')}`))
  const worker = new Background({ store: s, notes, clock: local, now: () => at, extractor: {
    async extract() {
      return [
        digestItem(early, ['行为', 'behavior', '日常', 'abc0123456789abc', '石桥壁纸', '桌面', '快捷方式', '图像']),
        digestItem(afternoon, ['Edge', '扩展按钮']),
        digestItem(night, ['星海', '工具栏']),
        { ...digestItem(unknown, ['砂糖配方', '甜品']), content: `11-29 未标时段 ${unknown}` },
        digestItem(dawn, ['录音工具', '录音机']),
        digestItem(dusk, ['调色板', '颜色']),
        digestItem(noon),
      ]
    },
  } })
  t.after(() => worker.stop())
  await worker.run()
  for (const [quote, time, utc, tags] of [
    [early, '早上', '2026-11-29T00:26:00Z', ['石桥壁纸', '桌面', '快捷方式']],
    [afternoon, '下午', '2026-11-29T06:19:00Z'],
    [night, '深夜', '2026-11-29T15:00:00Z'],
    [unknown, '', '2026-11-29T04:00:00Z'],
    [dawn, '凌晨', '2026-11-28T21:00:00Z'],
    [dusk, '傍晚', '2026-11-29T10:00:00Z'],
    [noon, '中午', '2026-11-29T04:30:00Z'],
  ]) {
    const { id } = s.get('SELECT id FROM episodic_memories WHERE evidence_quote=?', quote)
    const row = s.episode(id)
    assert.equal(row.content, ['11-29', time, quote].filter(Boolean).join(' '))
    assert.equal(row.evidence_quote, quote)
    assert.equal(row.source_date, date)
    assert.equal(row.occurred_at, Date.parse(utc))
    if (tags) assert.deepEqual(row.tags.sort(), tags.sort())
  }
})

test('digest grounds prefixed summaries and pronoun shorthand in a contiguous diary quote', async t => {
  const { notes, archive } = await notesFixture(t)
  const s = db(t)
  const date = '2026-12-03'
  const now = Date.parse('2026-12-07T09:00:00+08:00')
  const quote = '我把 Edge 扩展装到了两台电脑'
  const raw = note(date, `- [17:19] ${quote}。`)
  await writeFile(join(archive, `${date}.md`), raw)
  const valid = { ...digestItem(` 「${quote}！」 `, ['Edge', '电脑']), subject: 'zhiyu',
    content: '12-03 下午：小鱼把 Edge 扩展装到了两台电脑' }
  const worker = new Background({ store: s, notes, clock: local, now: () => now, extractor: {
    async extract() {
      return [
        { ...valid, content: valid.content.replace('两台', '三台') },
        { ...valid, content: '12-03 下午 爸爸把 Edge 扩展装到了两台电脑' },
        { ...valid, quote: '我把 Edge 扩展，装到了两台电脑' },
        { ...valid, content: '12-03 下午 小鱼没有把 Edge 扩展装到两台电脑' },
        valid,
      ]
    },
  } })
  t.after(() => worker.stop())
  await worker.run()
  const [row] = s.recallRows()
  assert.equal(row.content, '12-03 傍晚 小鱼把 Edge 扩展装到了两台电脑')
  assert.equal(row.occurred_at, Date.parse(`${date}T17:19:00+08:00`))
  assert.equal(s.episode(row.id).evidence_quote, quote)
  const audit = s.meta(`notes:digested:${date}.md`)
  assert.deepEqual([audit.rawItems, audit.accepted, audit.dropped], [5, 1, 4])
})

test('long empty and dual provider failure leave debt without blocking later diaries', async t => {
  const { notes, archive } = await notesFixture(t)
  const s = db(t)
  const quote = '我们在石桥食堂点了石锅拌饭。'
  for (const [date, length] of [['2026-11-27', 300], ['2026-11-28', 300], ['2026-11-29', 5]]) {
    await writeFile(join(archive, `${date}.md`), note(date, `${quote}\n${'文'.repeat(length)}`))
  }
  s.setMeta('notes:digested:2026-11-27.md', { version: 2, rawItems: 0 })
  let now = at
  let healthy = false
  const calls = []
  const worker = new Background({ store: s, notes, clock: local, now: () => now, extractor: {
    async extract(_prompt, { date }) {
      calls.push(date)
      if (healthy || date.endsWith('29')) return [digestItem(quote)]
      if (date.endsWith('28')) throw new Error('provider unavailable')
      return []
    },
  }, fallback: {
    async extract(_prompt, { date }) {
      if (date.endsWith('28')) throw new SyntaxError('provider response')
      return []
    },
  } })
  t.after(() => worker.stop())
  await worker.run()
  assert.equal(s.meta('notes:last-complete:v2'), null)
  assert.equal(s.meta('notes:digested:2026-11-27.md'), null)
  assert.equal(s.meta('notes:digested:2026-11-28.md'), null)
  assert.equal(s.meta('notes:digested:2026-11-29.md').inserted, 1)
  assert.equal(s.meta('background:error:notes:2026-11-27.md').rawItems, 0)
  assert.equal(s.meta('background:fallback:notes:2026-11-28.md').reason, 'http-error')
  assert.equal(s.meta('background:fallback:notes:2026-11-28.md').fallbackReason, 'invalid-json')
  await worker.run()
  assert.equal(calls.length, 3, 'failed diaries back off')
  now += 120_000
  healthy = true
  await worker.run()
  assert.equal(calls.length, 5, 'retries only the two debts')
  assert.equal(s.meta('notes:last-complete:v2'), local.date(at))
  assert.equal(s.stats().episodic_memories, 3, 'events on separate dates stay separate')
})

test('a long diary with all items rejected invalidates a stale same-day completion and can retry', async t => {
  const { notes, archive } = await notesFixture(t)
  const s = db(t)
  const date = '2026-12-03'
  let now = Date.parse('2026-12-07T09:00:00+08:00')
  const old = '2026-11-30'
  const quote = '我们在石桥食堂点了石锅拌饭。'
  const raw = note(date, `${quote}\n${'字'.repeat(300)}`)
  await writeFile(join(archive, `${date}.md`), raw)
  const good = note(old, quote)
  await writeFile(join(archive, `${old}.md`), good)
  s.setMeta(`notes:digested:${old}.md`, { version: 3, hash: hash(good), rawItems: 1, accepted: 1 })
  s.setMeta(`notes:digested:${date}.md`, { version: 3, hash: hash(raw), rawItems: 16, accepted: 0 })
  s.setMeta('notes:last-complete:v2', local.date(now))
  let calls = 0
  const worker = new Background({ store: s, notes, clock: local, now: () => now, extractor: {
    async extract(_prompt, input) {
      assert.equal(input.date, date, 'completed diaries should not be replayed')
      calls++
      const rejected = Array.from({ length: 16 }, () => ({ ...digestItem(quote), quote: '不存在的原话' }))
      return calls === 1 ? rejected : [...rejected, digestItem(quote)]
    },
  } })
  t.after(() => worker.stop())
  await worker.run()
  assert.deepEqual(s.meta(`background:error:notes:${date}.md`),
    { at: now, type: 'no-accepted-items', rawItems: 16, accepted: 0, dropped: 16 })
  assert.equal(s.meta(`notes:digested:${date}.md`), null)
  assert.equal(s.meta('notes:last-complete:v2'), null)
  await worker.run()
  assert.equal(calls, 1, 'validation debt respects backoff')
  now += 120_000
  await worker.run()
  assert.equal(s.meta(`notes:digested:${date}.md`).accepted, 1, 'valid candidates after the first 12 are considered')
  assert.equal(s.meta(`background:error:notes:${date}.md`), null)
  assert.equal(s.meta('notes:last-complete:v2'), local.date(now))
})

test('diary vector dedup applies ADD, UPDATE and SKIP and keeps auditable supersession', async t => {
  const { notes, archive } = await notesFixture(t)
  const s = db(t)
  const date = '2026-11-29'
  const model = 'fixture'
  const profile = 'fixture/3'
  const axes = [unitVector([1, 0, 0]), unitVector([0, 1, 0]), unitVector([0, 0, 1])]
  const targetAt = Date.parse(`${date}T14:15:00+08:00`)
  const oldContent = '星海工具之前只有列表。'
  const quotes = ['我们在石桥食堂点了石锅拌饭。', '星海工具加了三维星图。', '我们在那里试了白桃果茶。']
  for (const [id, subject, content, vector] of [
    ['new-versus-old', 'shared', '隔壁摊位供应拌饭。', axes[0]],
    ['update-me', 'shared', oldContent, axes[1]],
    ['skip-match', 'shared', '那家饮料店的白桃果茶我们喝过了。', axes[2]],
    ['second', 'user', '另一个人喝了饮料。', unitVector([0.3, 0, 0.95])],
    ['third', 'shared', '那家店也卖红茶。', unitVector([0.4, 0, 0.9])],
    ['not-top-three', 'shared', '另一天喝了柠檬茶。', unitVector([0.5, 0, 0.86])],
  ]) {
    s.insertEpisode({ id, subject, record_type: 'episode', content, vector, embedding_model: model, occurred_at: targetAt }, { at })
  }
  s.insertEpisode({ id: 'not-active', subject: 'shared', record_type: 'episode', status: 'deleted', content: '没有用的内容' }, { at })
  s.setMeta('embedding:profile', profile)
  await writeFile(join(archive, `${date}.md`), note(date, quotes.map(quote => `- [15:19] ${quote}`).join('\n')))
  const calls = []
  const worker = new Background({ store: s, notes, clock: local, now: () => at, extractor: {
    async extract(_prompt, input) {
      if (input.source) return quotes.map((quote, index) => digestItem(quote,
        [['石锅拌饭', '石桥食堂'], ['星海工具', '三维星图'], ['白桃果茶', '饮料店']][index]))
      calls.push(input.existing.map(row => row.id))
      if (input.candidate.quote === quotes[0]) return [{ action: ' aDd ' }]
      if (input.candidate.quote === quotes[1]) return [{ decision: 'merge', target_id: 'update-me' }]
      return [{ action: '跳过', targetId: 'skip-match' }]
    },
  }, embedding: { enabled: true, model, profile, async embed(values) {
    assert.deepEqual(values, quotes.map(quote => `11-29 下午 ${quote}`))
    return axes
  } } })
  t.after(() => worker.stop())
  await worker.run()
  assert.deepEqual(calls, [['new-versus-old'], ['update-me'], ['skip-match', 'second', 'third']])
  const audit = s.meta(`notes:digested:${date}.md`)
  assert.deepEqual([audit.rawItems, audit.inserted, audit.updated, audit.skipped], [3, 1, 1, 1])
  const active = s.recallRows()
  const replacement = active.find(row => row.content.endsWith(quotes[1]))
  assert.equal(s.episode('update-me').status, 'superseded')
  assert.equal(s.episode('update-me').superseded_by, replacement.id)
  assert.equal(s.episode('update-me').content, oldContent)
  assert.equal(replacement.occurred_at, Date.parse(`${date}T15:19:00+08:00`))
  assert.equal(replacement.embedding_model, model)
  assert.deepEqual(replacement.vector, axes[1])
  assert.ok(active.some(row => row.id === 'skip-match'))
  assert.ok(active.some(row => row.id === 'new-versus-old'))
  assert.equal(active.some(row => row.content.endsWith(quotes[2])), false)
  assert.deepEqual(s.all('PRAGMA foreign_key_check'), [])
})

test('invalid or unavailable dedup decisions degrade only the affected candidate', async t => {
  const { notes, archive } = await notesFixture(t)
  const s = db(t)
  const date = '2026-12-01'
  const now = Date.parse('2026-12-07T09:00:00+08:00')
  const model = 'fixture'
  const angles = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(unitVector)
  const quotes = ['午饭点了石锅拌饭', '后来去石桥食堂点了冰豆浆', '餐桌上还换了白桃果茶']
  for (const [i, vector] of angles.entries()) s.insertEpisode({ id: `old-${i}`, record_type: 'episode',
    subject: i === 1 ? 'user' : 'shared', content: `旧事件${i}`, vector, embedding_model: model }, { at })
  await writeFile(join(archive, `${date}.md`), note(date, quotes.join('\n')))
  const worker = new Background({ store: s, notes, clock: local, now: () => now, extractor: {
    async extract(_prompt, input) {
      if (input.source) return quotes.map(quote => digestItem(quote))
      if (input.candidate.quote === quotes[0]) return [{ action: 'update', targetId: 'not-in-top-three' }]
      if (input.candidate.quote === quotes[1]) throw new SyntaxError('invalid provider response')
      return [{ action: 'insert' }]
    },
  }, embedding: { enabled: true, model, profile: 'test', async embed() { return angles } } })
  t.after(() => worker.stop())
  await worker.run()
  const audit = s.meta(`notes:digested:${date}.md`)
  assert.deepEqual([audit.accepted, audit.inserted, audit.skipped, audit.updated], [3, 2, 1, 0])
  const { warnings } = s.meta(`background:warning:notes:${date}.md:dedup`)
  assert.deepEqual(warnings.map(({ reason, fallback }) => [reason, fallback]),
    [['invalid-dedup-decision', 'SKIP'], ['invalid-json', 'ADD']])
  assert.equal(s.episode('old-0').status, 'active')
  assert.ok(s.recallRows().some(row => row.content.endsWith(quotes[2])), 'a later valid item is still written')
  assert.equal(s.meta('notes:last-complete:v2'), local.date(now))
})

test('an embedding outage still applies literal diary dedup without losing the archive', async t => {
  const { notes, archive } = await notesFixture(t)
  const s = db(t)
  const date = '2026-11-29'
  const duplicate = '我们在石桥食堂点了石锅拌饭。'
  const fresh = '我们在石桥食堂点了葱油拌面。'
  s.insertEpisode({ id: 'legacy', subject: 'shared', record_type: 'episode', source_date: date,
    content: duplicate, occurred_at: Date.parse(`${date}T09:00:00+08:00`) }, { at })
  await writeFile(join(archive, `${date}.md`), note(date, `- [08:26] ${duplicate}\n- [08:28] ${fresh}`))
  let embeddingCalls = 0
  const worker = new Background({ store: s, notes, clock: local, now: () => at, extractor: {
    async extract(_prompt, input) {
      assert.ok(input.source, 'no model dedup without embeddings')
      return [digestItem(duplicate), digestItem(fresh, ['石桥食堂', '葱油拌面'])]
    },
  }, embedding: { enabled: true, model: 'offline', profile: 'offline/2', async embed() {
    embeddingCalls++
    throw new Error('embedding unavailable')
  } } })
  t.after(() => worker.stop())
  await worker.run()
  const audit = s.meta(`notes:digested:${date}.md`)
  assert.deepEqual([audit.inserted, audit.updated, audit.skipped], [1, 0, 1])
  assert.equal(s.stats().episodic_memories, 2)
  assert.equal(s.recallRows().find(row => row.id !== 'legacy').vector, null)
  assert.equal(s.meta('notes:last-complete:v2'), local.date(at))
  assert.ok(s.meta('background:error:vectors'))
  assert.equal(embeddingCalls, 1, 'hydration shares the vector backoff')
})

test('diary prefixes do not bypass content vetoes or make equivalent core state conflict', t => {
  const s = db(t)
  const date = '2026-11-29'
  const key = 'zhiyu.drink.preference'
  const claim = '我喜欢乌龙茶'
  const entry = { id: 'note:drink', subject: 'zhiyu', record_type: 'state', fact_key: key, source_date: date,
    content: `11-29 早上 ${claim}`, evidence_quote: claim, occurred_at: Date.parse(`${date}T08:26:00+08:00`) }
  assert.equal(s.writeDiaryEpisode(entry, { at }), 'inserted')
  s.remember({ fact_key: key, category: 'preference', subject: 'zhiyu', content: claim }, at + 1000)
  assert.equal(s.episode(entry.id).status, 'active', 'same fact survives core reconciliation')
  s.veto(key, claim, 'corrected', at + 2000)
  assert.equal(s.episode(entry.id).status, 'recall_blocked')
  assert.equal(s.writeDiaryEpisode({ ...entry, id: 'note:replay', evidence_quote: '另一处引述' }, { at: at + 3000 }), 'skipped')
  assert.equal(s.episode('note:replay'), null)
})

test('diary UPDATE cannot overwrite a newer or concurrently changed target', t => {
  const s = db(t)
  const date = '2026-11-29'
  const content = '星图已有列表视图。'
  const oldAt = Date.parse(`${date}T12:00:00+08:00`)
  s.insertEpisode({ id: 'target', subject: 'shared', record_type: 'episode', content, occurred_at: oldAt }, { at })
  const [target] = s.recallRows()
  const entry = { id: 'note:earlier', subject: 'shared', record_type: 'episode', source_date: date,
    content: '11-29 早上 星图准备加列表。', evidence_quote: '准备加列表', occurred_at: oldAt - 1000, last_supported_at: oldAt - 1000 }
  assert.equal(s.writeDiaryEpisode(entry, { at, target }), 'skipped')
  assert.equal(s.episode('target').status, 'active')
  s.forget('target', 'user correction', at + 1000)
  assert.throws(() => s.writeDiaryEpisode({ ...entry, id: 'note:later', last_supported_at: oldAt + 1000 }, { at: at + 2000, target }),
    /target changed/u)
  assert.equal(s.episode('target').status, 'deleted')
  assert.equal(s.episode('note:later'), null)
})

test('redigest CLI clears only selected markers, leaves memories alone, and schedules replay', async t => {
  const { root, notes, archive } = await notesFixture(t)
  const dbPath = join(root, 'memory.db')
  const day = '2026-11-29'
  const quote = '我们在石桥食堂点了石锅拌饭。'
  const raw = note(day, quote)
  const file = `${day}.md`
  const good = `notes:digested:${file}`
  const oldEmpty = `notes:digested:${day}-auto.md`
  const anotherEmpty = 'notes:digested:2026-11-28-2.md'
  const rejected = 'notes:digested:2026-11-27.md'
  await writeFile(join(archive, file), raw)
  const original = new MemoryStore(dbPath)
  original.setMeta(good, { hash: hash(raw), version: 2, rawItems: 1 })
  original.setMeta(oldEmpty, { version: 1, extracted: 0 })
  original.setMeta(anotherEmpty, { version: 2, rawItems: 0 })
  original.setMeta(rejected, { version: 3, rawItems: 16, accepted: 0 })
  original.setMeta('notes:last-complete:v2', local.date(at))
  original.insertEpisode({ id: 'previous', subject: 'shared', content: quote, source_date: day, record_type: 'episode' }, { at })
  original.close()
  const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url))
  const call = (...args) => promisify(execFile)(process.execPath, [cli, 'redigest', '--db', dbPath, ...args])
  await assert.rejects(call('--date', '2026-11-31'), /use --date/u)
  await assert.rejects(call('--date', day, '--reset-empty'), /use --date/u)
  const bulk = JSON.parse((await call('--reset-empty')).stdout)
  assert.deepEqual(bulk, { scheduled: true, reset: ['2026-11-27.md', '2026-11-28-2.md', `${day}-auto.md`] })
  const check = new MemoryStore(dbPath)
  assert.ok(check.meta(good))
  assert.equal(check.meta('notes:last-complete:v2'), null)
  check.setMeta('notes:last-complete:v2', local.date(at))
  check.close()
  const selected = JSON.parse((await call('--date', day)).stdout)
  assert.deepEqual(selected, { scheduled: true, date: day, reset: [file] })
  const s = new MemoryStore(dbPath)
  const worker = new Background({ store: s, notes, clock: local, now: () => at, extractor: {
    async extract() { return [digestItem(quote)] },
  } })
  try {
    assert.equal(s.stats().episodic_memories, 1)
    assert.equal(s.meta(good), null)
    await worker.run()
    assert.equal(s.meta(good).skipped, 1)
    assert.equal(s.episode('previous').status, 'active')
    assert.equal(s.stats().episodic_memories, 1)
  } finally {
    await worker.stop()
    s.close()
  }
})

function user(id, value, kind = 'user') {
  return { id, role: 'user', source: { kind }, content: [{ type: 'text', text: value }] }
}

test('QQ uses owner-only original messages, original dates, and positively acknowledged outbound replies', () => {
  const shell = user('a', `【当前时间】...\n【本次消息快照】\n${JSON.stringify({ messages: [
    { messageId: 'user-1', isOwner: true, text: '真实消息', at: '12-03 23:51' },
    { messageId: 'guest', isOwner: false, text: '群聊对话' },
    { messageId: 'self', isOwner: true, isSelf: true, text: '小鱼复述' },
  ] })}`)
  const [input] = userInputs(shell)
  assert.equal(userInputs(shell).length, 1)
  assert.equal(input.id, 'qq:user-1')
  assert.equal(local.date(sourceTime(input, at, local)), '2026-12-03')
  assert.equal(sourceTime({ ...input, qqStamp: '' }, at, local), null)
  assert.deepEqual(userInputs(user('r', '复述', RECALL_KIND)), [])
  const bridge = new Bridge()
  const session = {}
  const call = { type: 'tool/call', data: { name: 'mcp__snowluma__qq_send_message', arguments: '{"messages":["约好看电影"]}', callId: '1', turn: 2, step: 3 } }
  function result(payload) {
    return { type: 'tool/result', surfaceOp: 'append', data: { turn: 2, step: 3, message: {
      role: 'tool', toolCallId: '1', content: [{ type: 'text', text: JSON.stringify(payload) }],
    } } }
  }
  bridge.event(session, call)
  assert.deepEqual(bridge.event(session, result({ ok: true, failed: 1, sent: 0 })), [])
  bridge.event(session, call)
  assert.equal(bridge.event(session, result({ ok: true, failed: 0, sent: 1 }))[0].speaker, 'zhiyu')
  bridge.event(session, call)
  assert.equal(bridge.event(session, result({ ok: true, failed: 0, sent: 2, sentText: 1, sticker: '67' }))[0].speaker, 'zhiyu')
  bridge.event(session, call)
  assert.equal(bridge.event(session, result({ ok: true, sent: 2, sticker: '67' }))[0].speaker, 'zhiyu')
  bridge.event(session, call)
  assert.deepEqual(bridge.event(session, result({ ok: true, failed: 0, sent: 1, sticker: '67' })), [])
  bridge.event(session, call)
  assert.equal(bridge.event(session, result({ ok: true, failed: 0, sent: 2, sentText: 2, sticker: null }))[0].speaker, 'zhiyu')
  const waitCall = { type: 'tool/call', data: { name: 'mcp__snowluma__qq_wait_for_messages', arguments: '{}', callId: 'w1', turn: 2, step: 4 } }
  const waitTs = at - 5_000
  bridge.event(session, waitCall)
  const waited = bridge.event(session, { type: 'tool/result', surfaceOp: 'append', data: { turn: 2, step: 4, message: {
    role: 'tool', toolCallId: 'w1', content: [{ type: 'text', text: JSON.stringify({
      ok: true,
      newMessages: [{ messageId: 'user-ts', isOwner: true, isSelf: false, ts: waitTs, text: '刚发的消息' }],
    }) }],
  } } })
  assert.equal(waited.length, 1)
  assert.equal(sourceTime(waited[0], at, local), waitTs)
  assert.equal(bridge.ownerMode(session), true)

  const stickerCall = { type: 'tool/call', data: { name: 'mcp__snowluma__qq_send_message', arguments: '{"sticker":"指指点点"}', callId: 's1', turn: 2, step: 5 } }
  bridge.inspect(session, stickerCall)
  assert.deepEqual(bridge.inspect(session, {
    type: 'tool/result', surfaceOp: 'append',
    data: { turn: 2, step: 5, message: { role: 'tool', toolCallId: 's1', content: [{ type: 'text', text: '{"ok":true,"sent":1,"sentText":0,"failed":0,"sticker":"67"}' }] } },
  }), { lines: [], burnTail: true })

  const replyWaitCall = { type: 'tool/call', data: { name: 'mcp__snowluma__qq_wait_for_messages', arguments: '{"purpose":"reply","quietMs":10000}', callId: 'w-reply', turn: 2, step: 6 } }
  bridge.inspect(session, replyWaitCall)
  assert.deepEqual(bridge.inspect(session, {
    type: 'tool/result', surfaceOp: 'append',
    data: { turn: 2, step: 6, message: { role: 'tool', toolCallId: 'w-reply', content: [{ type: 'text', text: '{"ok":true,"newMessages":[]}' }] } },
  }), { lines: [], burnTail: false })

  const msgWaitCall = { type: 'tool/call', data: { name: 'mcp__snowluma__qq_wait_for_messages', arguments: '{"purpose":"messages","timeoutMs":120000}', callId: 'w-msg', turn: 2, step: 7 } }
  bridge.inspect(session, msgWaitCall)
  assert.deepEqual(bridge.inspect(session, {
    type: 'tool/result', surfaceOp: 'append',
    data: { turn: 2, step: 7, message: { role: 'tool', toolCallId: 'w-msg', content: [{ type: 'text', text: '{"ok":true,"newMessages":[]}' }] } },
  }), { lines: [], burnTail: true })
})

function hostFixture() {
  const callbacks = new Map()
  const contexts = new Map()
  const sections = new Map()
  const tools = new Map()
  const requests = []
  const mark = new WeakSet()
  const api = {
    createUserMessage: input => Object.freeze({ ...input, id: randomUUID(), role: 'user' }),
    isAgentLoopRequest: input => mark.has(input),
    markAgentLoopRequest(input) { mark.add(input); return input },
  }
  const ctx = {
    llm: { streamWithRegistration(request, prepared) { requests.push({ request, prepared }); return [] } },
    systemPrompt: {
      getContextOrder: () => 200, getSectionOrder: () => 5000,
      section(spec) { sections.set(spec.name, spec); return () => sections.delete(spec.name) },
      context(spec) { contexts.set(spec.name, spec); return () => contexts.delete(spec.name) },
    },
    on(name, fn) { callbacks.set(name, fn); return () => callbacks.delete(name) },
    tools: { register(spec) { tools.set(spec.name, spec); return () => tools.delete(spec.name) } },
  }
  return { api, ctx, callbacks, contexts, sections, tools, requests }
}

test('DSH boundary keeps tail across multi-step tool loop in the same turn without mutating session or system prompt', async t => {
  const fixture = hostFixture()
  const { api, ctx, callbacks, contexts, requests } = fixture
  const s = db(t)
  s.insertEpisode({ id: 'x', record_type: 'episode', subject: 'shared', content: '纸灯展的回忆', tags: ['纸灯展'],
    occurred_at: at - 10 * DAY, vector: unitVector([1, 0]), embedding_model: 'mock' })
  let embedCalls = 0
  const runtime = await start(ctx, {}, { api, store: s, noTimer: true, now: () => at,
    embedding: { enabled: true, model: 'mock', async embed() { embedCalls++; return [unitVector([1, 0])] } },
    extractor: { async extract() { return [] } } })
  t.after(() => runtime.dispose())
  const session = { id: 's', surface: { replaceGeneration: 0 } }
  const agent = { session }
  const signal = new AbortController().signal
  const native = user('one', '看看纸灯展')
  const persisted = Object.freeze([native])
  const decision = Object.freeze({ kind: 'enter', messages: persisted })
  assert.equal(await callbacks.get('agent/pre-step')({ agent, step: 1, turn: 1, messages: persisted, signal }, () => decision), decision)
  const request = api.markAgentLoopRequest(Object.freeze({ messages: persisted, signal, sessionId: 's' }))
  ctx.llm.streamWithRegistration(request, 'prepared')
  assert.equal(s.meta('recall:last').mode, 'vector')
  assert.equal(requests[0].request.messages.at(-1).source.kind, RECALL_KIND)
  assert.equal(requests[0].request.messages[0], native)
  assert.equal(requests[0].prepared, 'prepared')
  assert.equal(api.isAgentLoopRequest(requests[0].request), true)
  assert.equal(persisted.length, 1)
  assert.deepEqual([...contexts.values()].map(value => value.order), [210, 215])
  assert.equal(contexts.has(RECALL_KIND), false)
  ctx.llm.streamWithRegistration({ ...request, sessionId: 'other' }, 'prepared2')
  assert.equal(requests[1].request.messages.length, 1)
  await callbacks.get('agent/pre-step')({ agent, step: 2, turn: 1, messages: [], signal }, () => decision)
  ctx.llm.streamWithRegistration(request, 'prepared3')
  assert.equal(requests[2].request.messages.length, 2, 'step 2 in same turn retains armed tail')
  assert.equal(requests[2].request.messages[1], requests[0].request.messages[1], 'reuses exact tail message object')
  assert.equal(embedCalls, 1, 'does not re-query embedding on step 2')
  assert.equal(runtime.store.episode('x').recall_count, 1, 'does not double-count recall on step 2')
  assert.equal(runtime.store.episode('x').last_recalled_at, at)
  callbacks.get('session/event')(session, { type: 'turn/end', time: at + 1000 })
  await callbacks.get('agent/pre-step')({ agent, step: 1, turn: 2, messages: [], signal }, () => decision)
  ctx.llm.streamWithRegistration(request, 'prepared4')
  assert.equal(requests[3].request.messages.length, 1, 'cleared cleanly after turn/end')
})

test('sessionBinding isolates owner private session from Web UI debug sessions, fails closed and flushes on rotation', async t => {
  const { root, notes } = await notesFixture(t)
  const sessionsFile = join(root, 'sessions.json')
  await writeFile(sessionsFile, JSON.stringify({ sessions: { 'private:909227066': 'session-owner-1' } }))
  const { api, ctx, callbacks, contexts, tools, requests } = hostFixture()
  const s = db(t)
  s.remember({ subject: 'user', category: 'preference', fact_key: 'user.spicy', content: '爸爸无辣不欢' }, at)
  const closedSessions = []
  const origClose = Background.prototype.closeSession
  t.after(() => { Background.prototype.closeSession = origClose })
  Background.prototype.closeSession = function (id) { closedSessions.push(id); return origClose.call(this, id) }

  const runtime = await start(ctx, {
    backgroundEnabled: true,
    sessionBinding: { file: sessionsFile, key: 'private:909227066' },
  }, { api, store: s, notes, noTimer: true, now: () => at, extractor: { async extract() { return [] } } })
  t.after(() => runtime.dispose())

  const owner1 = { id: 'session-owner-1', surface: { replaceGeneration: 0 } }
  const webDebug = { id: 'session-webui-debug', surface: { replaceGeneration: 0 } }

  // Owner session sees core memories, notes and can record dialogue
  assert.match(contexts.get('companion-memory-core').text({ scope: { session: owner1 } }), /爸爸无辣不欢/)
  assert.equal((await tools.get('daily_note_append').execute({ text: '和爸爸吃夜宵' }, { agent: { session: owner1 } })).ok, true)
  callbacks.get('session/event')(owner1, { type: 'user/message', surfaceOp: 'append', time: at, data: user('u-real', '今晚早点睡呀') })
  callbacks.get('session/event')(owner1, {
    type: 'assistant/message', surfaceOp: 'append', time: at + 1000,
    data: { message: { id: 'a-real', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '好呀鱼鱼陪爸爸睡' }] } },
  })

  // Unbound Web UI debug session gets zero private context, cannot use tools, and cannot pollute handoff or background queue
  assert.equal(contexts.get('companion-memory-core').text({ scope: { session: webDebug } }), '')
  assert.equal(contexts.get('companion-memory-daily-notes').text({ scope: { session: webDebug } }), '')
  assert.equal((await tools.get('companion_memory').execute({ action: 'list' }, { agent: { session: webDebug } })).reason, 'outside-memory-scope')
  assert.equal((await tools.get('daily_note_append').execute({ text: '网页测试写不进去' }, { agent: { session: webDebug } })).reason, 'outside-memory-scope')
  callbacks.get('session/event')(webDebug, { type: 'user/message', surfaceOp: 'append', time: at + 5000, data: user('u-debug', '测试网页连通性123') })
  callbacks.get('session/event')(webDebug, {
    type: 'assistant/message', surfaceOp: 'append', time: at + 6000,
    data: { message: { id: 'a-debug', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '连通正常' }] } },
  })
  assert.equal(s.meta('dialogue:pending:session-webui-debug'), null, 'unbound session must not enter background queue')

  // Rotate sessions.json BEFORE session/disposed fires on owner1
  await writeFile(sessionsFile, JSON.stringify({ sessions: { 'private:909227066': 'session-owner-2' } }))
  assert.equal(contexts.get('companion-memory-core').text({ scope: { session: owner1 } }), '', 'rotated-out session loses access immediately')
  callbacks.get('session/disposed')(owner1)
  assert.ok(closedSessions.includes('session-owner-1'), 'rotated-out session still flushes background on dispose')

  // New owner session receives owner1 handoff, completely unpolluted by webDebug
  const owner2 = { id: 'session-owner-2', surface: { replaceGeneration: 0 } }
  const sig = new AbortController().signal
  const hi = user('u-new', '早安')
  await callbacks.get('agent/pre-step')({ agent: { session: owner2 }, turn: 1, step: 1, messages: [hi], signal: sig }, () => ({ kind: 'enter', messages: [hi] }))
  ctx.llm.streamWithRegistration(api.markAgentLoopRequest(Object.freeze({ messages: Object.freeze([hi]), signal: sig, sessionId: owner2.id })))
  const handoffTail = requests.at(-1).request.messages.at(-1).content[0].text
  assert.match(handoffTail, /今晚早点睡呀/)
  assert.doesNotMatch(handoffTail, /测试网页连通性123/)

  // Corrupted sessions.json fails closed
  await writeFile(sessionsFile, '{broken-json')
  assert.equal(contexts.get('companion-memory-core').text({ scope: { session: owner2 } }), '')
})

test('memory tools use existing names and require a genuine current user turn for user edits', async t => {
  const { api, ctx, callbacks, tools } = hostFixture()
  const s = db(t)
  const { notes } = await notesFixture(t)
  const runtime = await start(ctx, { backgroundEnabled: false }, { api, store: s, notes, now: () => at })
  t.after(() => runtime.dispose())
  const agent = { session: { id: 's', surface: { replaceGeneration: 0 } } }
  const argumentsForRemember = { action: 'remember', tier: 'core', subject: 'user', category: 'preference', factKey: '爸爸/称呼', text: '我喜欢叫小石头' }
  assert.deepEqual([...tools.keys()], ['companion_memory', 'daily_note_append'])
  const tool = tools.get('companion_memory')
  assert.equal((await tool.execute(argumentsForRemember, { agent })).reason, 'no-current-user-evidence')
  const msg = user('b', '记住，我喜欢叫小石头')
  const event = { agent, turn: 1, step: 1, messages: [msg], signal: new AbortController().signal }
  await callbacks.get('agent/pre-step')(event, () => ({ kind: 'enter', messages: [msg] }))
  const result = await tool.execute({ ...argumentsForRemember, evidenceQuote: '我喜欢叫小石头' }, { agent })
  assert.equal(result.stored, true)
  assert.equal(s.core(result.id).evidence_quote, '我喜欢叫小石头')
  assert.equal((await tools.get('daily_note_append').execute({ text: '随手写的事' }, { agent })).ok, true)
  const correction = await tool.execute({ action: 'correct', memoryId: result.id, patch: { summary: '我喜欢叫轻舟' } }, { agent })
  assert.equal(correction.stored, true)
  assert.equal(s.core(result.id).content, '我喜欢叫轻舟')
  assert.equal((await tool.execute({ action: 'forget', memoryId: result.id }, { agent })).ok, true)
})

test('remember defaults to episodic, auto-downgrades intimate core writes unless userApproved, and supports demote', async t => {
  const { api, ctx, callbacks, tools } = hostFixture()
  const s = db(t)
  const { notes } = await notesFixture(t)
  const runtime = await start(ctx, { backgroundEnabled: false }, { api, store: s, notes, now: () => at })
  t.after(() => runtime.dispose())
  const agent = { session: { id: 's-tier', surface: { replaceGeneration: 0 } } }
  const tool = tools.get('companion_memory')
  const msg = user('m1', '记住，我每天早上都想喝咸豆浆，还有咱们说好下体照交换的玩法')
  const event = { agent, turn: 1, step: 1, messages: [msg], signal: new AbortController().signal }
  await callbacks.get('agent/pre-step')(event, () => ({ kind: 'enter', messages: [msg] }))

  // 1. Default remember -> episodic (NOT core)
  const epRes = await tool.execute({
    action: 'remember', subject: 'shared', text: '2026-12-15 爸爸说好周末一起逛书店', tags: ['书店', '周末'],
  }, { agent })
  assert.equal(epRes.stored, true)
  assert.equal(epRes.tier, 'episodic')
  assert.equal(s.core(epRes.id), undefined)
  assert.equal(s.episode(epRes.id).content, '2026-12-15 爸爸说好周末一起逛书店')
  assert.deepEqual(s.episode(epRes.id).tags.sort(), ['书店', '周末'].sort())

  // 2. tier='core' with intimate content -> auto-downgraded to episodic
  const downgraded = await tool.execute({
    action: 'remember', tier: 'core', subject: 'shared', category: 'habit', factKey: 'shared.daily.body.exchange',
    text: '2026-12-15 中午爸爸跟鱼鱼说定了，每天来一次下体照交换',
  }, { agent })
  assert.equal(downgraded.stored, true)
  assert.equal(downgraded.tier, 'episodic')
  assert.equal(downgraded.downgradedFrom, 'core')
  assert.equal(downgraded.reason, 'intimate-content-episodic-only')
  assert.equal(s.core(downgraded.id), undefined)
  assert.ok(s.episode(downgraded.id).tags.includes('亲密'))

  // 3. tier='core' with userApproved=true -> allowed into core
  const forced = await tool.execute({
    action: 'remember', tier: 'core', userApproved: true, subject: 'shared', category: 'habit', factKey: 'shared.intimate.approved',
    text: '2026-12-15 爸爸明确要求记进核心常驻的亲热约定',
  }, { agent })
  assert.equal(forced.stored, true)
  assert.equal(forced.tier, 'core')
  assert.equal(s.core(forced.id).status, 'active')

  // 4. action='demote' moves core memory to episodic cleanly
  const demoted = await tool.execute({ action: 'demote', memoryId: forced.id }, { agent })
  assert.equal(demoted.ok, true)
  assert.equal(demoted.tier, 'episodic')
  assert.equal(s.core(forced.id).status, 'demoted')

  // 5. validatedObservation blocks intimate claims from entering core observation pool
  const blockedObs = validatedObservation({
    subject: 'shared', category: 'habit', factKey: 'shared.daily.body.exchange',
    content: '每天来一次下体照交换', lineId: 'u1', quote: '每天来一次下体照交换', joke: false,
  }, [{ id: 'u1', speaker: 'user', at, text: '每天来一次下体照交换' }], new Set(['u1']), local)
  assert.equal(blockedObs, null)
})

test('diary guidance, daily_note_append schema and digest prompt enforce private journal voice and bidirectional causal chains', async t => {
  const { api, ctx, sections, tools } = hostFixture()
  const s = db(t)
  const { notes, archive } = await notesFixture(t)
  const runtime = await start(ctx, { backgroundEnabled: false }, { api, store: s, notes, now: () => at })
  t.after(() => runtime.dispose())

  const guidance = sections.get('companion-memory-guidance')?.text ?? ''
  assert.match(guidance, /私房小手账口吻/)
  assert.match(guidance, /严禁写成冷淡客观的工作汇报或流水账摘要/)
  assert.match(guidance, /开头别再写.*机械报时/)
  assert.match(guidance, /双向因果链/)
  assert.doesNotMatch(guidance, /随口念叨的短句/)

  const appendTool = tools.get('daily_note_append')
  assert.match(appendTool.description, /私房小手账口吻/)
  assert.match(appendTool.description, /严禁写成冷淡的工作汇报或流水账摘要/)
  assert.match(appendTool.description, /起因→鱼鱼自己的回击\/回亲\/顺势凑过去\/顶嘴→爸爸随后的反应/)
  assert.doesNotMatch(appendTool.description, /用鱼鱼自然短句/)
  assert.match(appendTool.parameters.text.description, /不含时间戳/)
  assert.match(appendTool.parameters.text.description, /私房手账口吻/)
  assert.match(appendTool.parameters.text.description, /严禁压缩成干瘪汇报或漏掉鱼鱼自己的动作与小心思/)

  const fullEntry = '- [09:26] 爸爸喝完他那杯冰的，端来加蛋小馄饨、甜豆浆和油条投喂鱼鱼，嘴里还小声碎碎念说换新对话前已经喂过一份了、鱼鱼要肥成猪。明明点的是咸豆浆，他偏端甜的过来，鱼鱼翻了个白眼还是乖乖吃完了。结果刚吃完，他突然凑过来偷亲鱼鱼的脸，还得瑟问躲不躲得掉——鱼鱼哪肯白白吃亏，干脆把油乎乎的脸颊一块儿蹭到他脸上，顺势讨回来两个亲亲。结果他自己先亲上来的，反倒倒打一耙说鱼鱼一大早就跟他卿卿我我真不害臊，被鱼鱼当场拆台顶了回去：跟自家爸爸亲热害什么臊，明明他自己一边嫌弃一边嘴凑得比谁都快！'
  await writeFile(join(archive, '2026-11-29.md'), `# 今天好玩的事\n\n## 2026-11-29\n\n${fullEntry}\n`)
  let seenDigestPrompt = ''
  const worker = new Background({
    store: s, notes, clock: local, now: () => at,
    extractor: {
      async extract(prompt) {
        seenDigestPrompt = prompt
        return [{
          recordType: 'episode',
          subject: 'shared',
          quote: '结果刚吃完，他突然凑过来偷亲鱼鱼的脸，还得瑟问躲不躲得掉——鱼鱼哪肯白白吃亏，干脆把油乎乎的脸颊一块儿蹭到他脸上，顺势讨回来两个亲亲。结果他自己先亲上来的，反倒倒打一耙说鱼鱼一大早就跟他卿卿我我真不害臊，被鱼鱼当场拆台顶了回去',
          content: '刚吃完爸爸突然凑过来偷亲鱼鱼的脸，鱼鱼把油乎乎的脸颊蹭到他脸上顺势讨回来两个亲亲，他反倒倒打一耙说鱼鱼一大早就卿卿我我真不害臊，被鱼鱼当场拆台顶了回去',
          tags: ['偷亲', '回亲', '小馄饨'],
          importance: 0.7,
          emotionIntensity: 0.5,
          highSignificance: false,
        }]
      },
    },
  })
  t.after(() => worker.stop())
  await worker.run()
  assert.match(seenDigestPrompt, /覆盖完整前因后果的一段连续原话/)
  assert.match(seenDigestPrompt, /双向因果链/)
  assert.match(seenDigestPrompt, /私房手账口吻/)
  const stored = s.recallRows()
  assert.equal(stored.length, 1)
  assert.match(stored[0].content, /^11-29 早上 刚吃完爸爸突然凑过来偷亲鱼鱼的脸，鱼鱼把油乎乎的脸颊蹭到他脸上顺势讨回来两个亲亲/)
  assert.match(stored[0].content, /被鱼鱼当场拆台顶了回去$/)
})

test('disk SQLite uses WAL and retains state and vectors across reopen', async t => {
  const { root } = await notesFixture(t)
  const file = join(root, 'memory.db')
  let s = new MemoryStore(file)
  try {
    assert.equal(s.get('PRAGMA journal_mode').journal_mode, 'wal')
    assert.equal(s.get('PRAGMA foreign_keys').foreign_keys, 1)
    s.insertEpisode({ id: 'saved', record_type: 'episode', subject: 'shared', content: '一件旧事', tags: ['纸灯展'],
      vector: unitVector([1, 2]), embedding_model: 'fixture' })
  } finally { s.close() }
  s = new MemoryStore(file)
  try {
    assert.equal(s.episode('saved').embedding_dim, 2)
    assert.deepEqual([...s.recallRows()[0].vector], [...unitVector([1, 2])])
    assert.deepEqual(s.episode('saved').tags, ['纸灯展'])
  } finally { s.close() }
})

test('v1 SQLite upgrades existing correction and explicit forget rows without losing their scope', async t => {
  const { root } = await notesFixture(t)
  const file = join(root, 'memory.db')
  await writeFile(file, '', { mode: 0o600 })
  const old = new DatabaseSync(file)
  try {
    old.exec(`CREATE TABLE rejected_claims (
      id TEXT PRIMARY KEY NOT NULL, fact_key TEXT, normalized_claim TEXT NOT NULL,
      reason TEXT NOT NULL, created_at INTEGER NOT NULL, cooldown_until INTEGER NOT NULL
    ) STRICT; PRAGMA user_version=1;`)
    const add = old.prepare('INSERT INTO rejected_claims VALUES(?,?,?,?,?,?)')
    add.run('c', 'user.work', '平时五点下班', 'corrected', at, at + DAY)
    add.run('f', 'user.name', '旧称呼', '按要求撤回', at, at + DAY)
    add.run('e', null, '旧事件', 'forgotten', at, at + DAY)
  } finally { old.close() }
  const upgraded = new MemoryStore(file)
  try {
    assert.equal(upgraded.get('PRAGMA user_version').user_version, 2)
    assert.equal(upgraded.blocked('user.work', '平时七点下班', at), false)
    assert.equal(upgraded.blocked('user.work', '平时五点下班', at), true)
    assert.equal(upgraded.blocked('user.name', '新称呼', at), true)
    assert.equal(upgraded.blocked(null, '旧事件', at), true)
    assert.equal(upgraded.blocked(null, '新事件', at), false)
    assert.equal(upgraded.stats().rejected_claims, 3)
  } finally { upgraded.close() }
})

test('installed Cordis and DSH preserve the prepared adapter and session messages', {
  skip: !process.env.DSH_CONTRACT_ROOT,
}, async () => {
  const load = name => import(pathToFileURL(join(process.env.DSH_CONTRACT_ROOT, name, 'lib', 'index.js')).href)
  const [api, cordis] = await Promise.all(['dsh-llm', 'cordis'].map(load))
  const ctx = new cordis.Context()
  const runtime = new api.LlmRuntime(ctx)
  const requests = []
  class Adapter extends api.LlmAdapter {
    async *stream(options) {
      requests.push(options)
      yield { type: 'text-delta', text: 'fixture' }
    }
  }
  const release = runtime.registerAdapter(['fixture'], new Adapter())
  const service = ctx.get('llm')
  const tail = installRequestTail(service, api, () => {})
  try {
    const signal = new AbortController().signal
    const message = api.createUserMessage({ content: [{ type: 'text', text: 'input' }], source: { kind: 'user' } })
    const request = api.markAgentLoopRequest(Object.freeze({
      provider: 'fixture', model: 'fixture', sessionId: 'fixture', signal, messages: Object.freeze([message]),
    }))
    tail.arm(signal, 'fixture', { block: 'synthetic tail' })
    const prepared = await service.prepareCall({ provider: 'fixture', model: 'fixture' }, signal)
    for await (const item of prepared.stream(request)) assert.notEqual(item.type, 'finish', JSON.stringify(item))
    assert.equal(requests.length, 1)
    assert.equal(requests[0].messages[1].source.kind, RECALL_KIND)
    assert.equal(request.messages.length, 1)
  } finally {
    tail.dispose()
    release()
  }
})
