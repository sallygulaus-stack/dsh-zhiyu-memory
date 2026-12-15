import assert from 'node:assert/strict'
import { test } from 'node:test'
import { embeddingClient, QWEN } from '../lib/clients.mjs'
import { clock, count, DAY, factKey, isQuiet, unitVector } from '../lib/domain.mjs'
import { importLegacy, migrationPlan, reembed } from '../lib/migrate.mjs'
import { freshness, Recall } from '../lib/recall.mjs'
import { MemoryStore } from '../lib/store.mjs'

const DAY1 = Date.parse('2026-12-04T01:00:00Z')
const local = clock()
const choice = { subject: 'user', category: 'habit', fact_key: '爸爸/下班时间', content: '我通常七点下班' }
const witness = (at, id, quote = choice.content) => ({ date: local.date(at), at, turn_id: id, speaker: 'user', quote })
const db = t => { const s = new MemoryStore(); t.after(() => s.close()); return s }

function oldEpisode(store, id, values = {}) {
  store.insertEpisode({
    id, subject: 'shared', content: `一起看过独立电影${id}`, tags: ['电影节', '海边'],
    record_type: 'episode', occurred_at: DAY1 - 30 * DAY, ...values,
  }, { at: DAY1 })
}

test('fact keys canonicalize aliases and reject invalid rows at the SQL boundary', t => {
  assert.equal(factKey(' 小鱼 · 习惯/ NAI_版本 ', 'shared'), 'shared.习惯.nai.版本')
  assert.equal(factKey('爸爸 ： 通勤-时间', 'user'), 'user.通勤.时间')
  assert.throws(() => factKey('..爸爸..', 'user'))
  const s = db(t)
  assert.throws(() => s.run(`INSERT INTO core_memories VALUES
    ('a','bad key','user','identity','x','direct_tool','',NULL,1,1,1,'active')`), /CHECK constraint/)
  assert.throws(() => s.remember({ ...choice, content: '我昨天七点下班' }, DAY1), /absolute dates/)
})

test('pure chatter is quiet while short substantive messages are retained', () => {
  for (const query of ['嗯嗯……', '「好的」！', '😂👍', 'ok.', '哈哈哈哈', '草']) assert.equal(isQuiet(query), true, query)
  for (const query of ['别走', '抱一下', '头疼', '猫吐了', 'NAI', '晚上还去吗']) assert.equal(isQuiet(query), false, query)
})

test('two days and strictly more than twelve hours are required, including overrides', t => {
  const s = db(t)
  const h = 3_600_000
  assert.equal(s.observe(choice, witness(DAY1, 'a'), DAY1), 'pending')
  assert.equal(s.observe(choice, witness(DAY1 + 7 * h, 'b'), DAY1 + 7 * h), 'pending')
  assert.equal(s.observe(choice, witness(DAY1 + 14 * h, 'c'), DAY1 + 14 * h), 'pending')
  assert.equal(s.observe(choice, witness(DAY1 + 15 * h, 'd'), DAY1 + 15 * h), 'promoted')
  const newClaim = { ...choice, content: '我通常八点下班' }
  assert.equal(s.observe(newClaim, witness(DAY1 + DAY, 'e'), DAY1 + DAY), 'pending')
  assert.equal(s.activeCore()[0].content, choice.content)
  assert.equal(s.observe(newClaim, witness(DAY1 + 2 * DAY, 'f'), DAY1 + 2 * DAY), 'promoted')
  assert.equal(s.activeCore()[0].content, newClaim.content)
})

test('cross-midnight evidence at exactly twelve hours is still not enough', t => {
  const s = db(t)
  const a = Date.parse('2026-12-04T12:00:00Z')
  const b = a + DAY / 2
  assert.equal(s.observe(choice, witness(a, 'a'), a), 'pending')
  assert.equal(s.observe(choice, witness(b, 'b'), b), 'pending')
  assert.equal(s.observe(choice, witness(b + 1000, 'c'), b + 1000), 'promoted')
})

test('independent claim text, repeated IDs and expired observations never provide another vote', t => {
  const s = db(t)
  const other = { ...choice, content: '我通常六点下班' }
  assert.equal(s.observe(choice, witness(DAY1, 'a'), DAY1), 'pending')
  assert.equal(s.observe(choice, witness(DAY1 + DAY, 'a'), DAY1 + DAY), 'duplicate')
  assert.equal(s.observe(other, witness(DAY1 + DAY, 'b'), DAY1 + DAY), 'pending')
  assert.equal(s.expire(DAY1 + 14 * DAY), 1)
  assert.equal(s.observe(choice, witness(DAY1 + 15 * DAY, 'c'), DAY1 + 15 * DAY), 'pending')
  assert.equal(s.activeCore().length, 0)
})

test('correct and forget persist vetoes and explicit remember can clear them', t => {
  const s = db(t)
  const { id } = s.remember(choice, DAY1)
  const key = 'user.下班时间'
  oldEpisode(s, 'wrong', { record_type: 'state', fact_key: key, subject: 'user', content: choice.content })
  s.remember({ ...choice, id, content: '我通常九点下班' }, DAY1 + DAY, { correction: true })
  assert.equal(s.episode('wrong').status, 'recall_blocked')
  assert.equal(s.observe(choice, witness(DAY1 + 2 * DAY, 'a'), DAY1 + 2 * DAY), 'ignored')
  assert.equal(s.forget(id, 'asked', DAY1 + 2 * DAY).ok, true)
  oldEpisode(s, 'again', { record_type: 'state', fact_key: key, subject: 'user', content: choice.content, occurred_at: DAY1 + 3 * DAY })
  assert.equal(s.episode('again').status, 'recall_blocked')
  s.remember(choice, DAY1 + 3 * DAY)
  assert.equal(s.core(id).status, 'active')
  assert.equal(s.blocked(key, choice.content, DAY1 + 3 * DAY), false)
  assert.equal(s.blocked(key, '我通常九点下班', DAY1 + 3 * DAY), true)
  assert.equal(s.blocked(key, '我通常十点下班', DAY1 + 3 * DAY), true)
  assert.equal(s.recallVetoes(DAY1 + 3 * DAY)(key, '我通常七点下班'), false)
  assert.equal(s.recallVetoes(DAY1 + 3 * DAY)(key, '我通常十点下班'), true)
})

test('explicit replacement and correction veto the retired value, not other values or keys', t => {
  const s = db(t)
  const key = 'user.gpu'
  const gpu = { ...choice, fact_key: key, content: '家里有双路3080' }
  const { id } = s.remember(gpu, DAY1)
  const nextDay = DAY1 + DAY
  s.remember({ ...gpu, content: '没有双路3080，在看V100' }, nextDay)
  assert.equal(s.blocked(key, '家里有双路3080。', nextDay), true)
  assert.equal(s.blocked('user.other.gpu', gpu.content, nextDay), false)
  assert.equal(s.blocked(key, '家里改用双路V100', nextDay), false)
  s.remember({ ...gpu, id, content: '家里使用单路V100' }, nextDay + 1, { correction: true })
  assert.equal(s.observe({ ...gpu, content: '家里改用双路V100' }, witness(nextDay + 2, 'u'), nextDay + 2), 'pending')
  assert.equal(s.blocked(key, '没有双路3080，在看V100', nextDay + 2), true)
  assert.equal(s.blocked(key, gpu.content, nextDay + 2), true)
  s.remember(gpu, nextDay + 3)
  assert.equal(s.blocked(key, gpu.content, nextDay + 3), false)
  assert.equal(s.blocked(key, '没有双路3080，在看V100', nextDay + 3), true)
})

test('explicit remember vetoes a conflicting episodic state even when no core exists', t => {
  const s = db(t)
  const key = 'user.gpu'
  const old = '家里有双路3080'
  oldEpisode(s, 'legacy-gpu', { record_type: 'state', fact_key: key, subject: 'user', content: old })
  s.remember({ ...choice, fact_key: key, content: '家里只用单路V100' }, DAY1)
  assert.equal(s.episode('legacy-gpu').status, 'recall_blocked')
  assert.equal(s.blocked(key, old, DAY1), true)
  assert.equal(s.blocked(key, '家里使用双路V100', DAY1), false)
})

test('semantic observation merging keeps actual quotes and rejects mixed polarity or different values', t => {
  const s = db(t)
  const nextDay = DAY1 + DAY
  const c = { ...choice, content: '我通常晚上七点下班' }
  assert.equal(s.observe(c, witness(DAY1, 'a', c.content), DAY1), 'pending')
  const old = s.hints(nextDay).pending[0]
  for (const [idx, content] of ['我通常晚上八点下班', '我通常早上七点下班', '我通常不在晚上七点下班'].entries()) {
    assert.equal(s.observe({ ...c, content, pending_id: old.id }, witness(nextDay, `bad${idx}`, content), nextDay), 'pending')
    assert.equal(s.activeCore().length, 0)
  }
  const good = '我大多数时候是晚上7点下班'
  assert.equal(s.observe({ ...c, content: good, pending_id: old.id }, witness(nextDay, 'b', good), nextDay), 'promoted')
  assert.equal(s.activeCore()[0].content, c.content)
  const stored = s.get('SELECT evidence_items_json FROM observation_pool WHERE id=?', old.id)
  assert.deepEqual(JSON.parse(stored.evidence_items_json).map(item => item.quote), [c.content, good])

  const dish = { ...choice, fact_key: 'user.dish', content: '我平时吃面条不吃炒饭' }
  assert.equal(s.observe(dish, witness(DAY1, 'dish-1', dish.content), DAY1), 'pending')
  const inverse = '我平时不吃面条吃炒饭'
  const dishId = s.hints(nextDay).pending.find(row => row.fact_key === 'user.dish').id
  assert.equal(s.observe({ ...dish, pending_id: dishId, content: inverse }, witness(nextDay, 'dish-2', inverse), nextDay), 'pending')
  assert.equal(s.coreByKey('user.dish'), undefined)

  const sleep = { ...choice, fact_key: 'user.sleep', content: '我平时下午一两点起床' }
  assert.equal(s.observe(sleep, witness(DAY1, 'sleep-1', sleep.content), DAY1), 'pending')
  const noon = '我平时下午12点起床'
  const sleepId = s.hints(nextDay).pending.find(row => row.fact_key === 'user.sleep').id
  assert.equal(s.observe({ ...sleep, pending_id: sleepId, content: noon }, witness(nextDay, 'sleep-2', noon), nextDay), 'pending')
  assert.equal(s.coreByKey('user.sleep'), undefined)
})

test('capacity demotes the oldest unconfirmed row without deleting it', t => {
  const s = db(t)
  const rows = Array.from({ length: 36 }, (_, i) => s.remember({
    ...choice, fact_key: `user.topic.${i}`, content: `内容${i}`,
  }, DAY1 + i))
  assert.equal(s.activeCore().length, 35)
  assert.equal(s.core(rows[0].id).status, 'demoted')
  assert.equal(s.stats().episodic_memories, 1)
  s.remember({ ...choice, fact_key: 'user.big1', content: '稳定'.repeat(274) }, DAY1 + 100)
  s.remember({ ...choice, fact_key: 'user.big2', content: '常驻'.repeat(273) }, DAY1 + 101)
  assert.equal(s.activeCore().length, 2)
  assert.match(s.coreBlock(), /^【鱼鱼眼里的爸爸】\n/)
  assert.equal(s.stats().episodic_memories, 36)
})

test('core confirmation leaves the rendered block byte-identical', t => {
  const s = db(t)
  const old = s.remember(choice, DAY1)
  const bytes = s.coreBlock()
  assert.equal(s.observe(choice, witness(DAY1 + DAY, 'x'), DAY1 + DAY), 'confirmed')
  assert.equal(s.core(old.id).last_confirmed_at, DAY1 + DAY)
  assert.equal(s.coreBlock(), bytes)
})

test('state updates do not let an older note supersede a newer state or contradict core', t => {
  const s = db(t)
  const values = { subject: 'zhiyu', record_type: 'state', fact_key: 'zhiyu.项目', tags: ['手作', '成品'] }
  oldEpisode(s, 'new', { ...values, occurred_at: DAY1, content: '做纸灯' })
  oldEpisode(s, 'early', { ...values, occurred_at: DAY1 - DAY, content: '做纸花' })
  assert.equal(s.episode('early').superseded_by, 'new')
  s.remember({ ...values, category: 'preference', content: '做纸灯' }, DAY1)
  oldEpisode(s, 'diary', { ...values, source_date: '2026-12-01', content: '只做纸伞' })
  assert.equal(s.episode('diary').status, 'recall_blocked')
})

test('embedding adapter reorders rows and falls back from unsupported dimensions', async () => {
  const calls = []
  const client = embeddingClient({ baseUrl: 'http://localhost:9999/v1', model: 'custom', queryInstruction: 'Find memories' }, async (url, options) => {
    const body = JSON.parse(options.body)
    calls.push({ url: url.href, body })
    if (body.dimensions) return new Response('unsupported dimensions', { status: 400 })
    const data = body.input.map((_item, index) => ({ index, embedding: index ? [0, 2] : [3, 0] })).reverse()
    return Response.json({ data })
  })
  const vectors = await client.embed(['a', 'b'], { query: true })
  assert.deepEqual(vectors.map(vector => [...vector]), [[1, 0], [0, 1]])
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, 'http://localhost:9999/v1/embeddings')
  assert.equal(calls[0].body.dimensions, 1024)
  assert.deepEqual(calls[1].body.input, ['Find memories\na', 'Find memories\nb'])
  await client.embed(['c'])
  assert.equal(calls[2].body.dimensions, undefined)
  assert.equal(calls[2].body.input[0], 'c')
})

test('known MRL provider truncates a 4096 response; unknown high dimensions fail closed', async () => {
  const fetcher = async () => Response.json({ data: [{ index: 0, embedding: Array(4096).fill(1) }] })
  const known = embeddingClient({ enabled: true }, fetcher)
  assert.equal((await known.embed(['a']))[0].length, 1024)
  const unknown = embeddingClient({ model: 'not-mrl', enabled: true }, fetcher)
  await assert.rejects(unknown.embed(['a']), /storage budget/)
  assert.throws(() => embeddingClient({ baseUrl: 'http://example.test' }), /HTTPS/)
})

test('recall is bounded, excludes the diary window, preserves strong repeats and does not affect freshness', async t => {
  const s = db(t)
  const options = { vector: unitVector([1, 0]), embedding_model: 'fixture' }
  oldEpisode(s, 'seed', options)
  oldEpisode(s, 'hop', { ...options, vector: unitVector([0, 1]) })
  oldEpisode(s, 'near', { ...options, source_date: '2026-12-02' })
  oldEpisode(s, 'long', { ...options, content: '重要线索'.repeat(200), importance: 1, emotion_intensity: 1 })
  let hits = 0
  const provider = { enabled: true, model: 'fixture', async embed() { hits++; return [unitVector([1, 0])] } }
  const recall = new Recall(s, provider, { date: local.date })
  const quiet = await recall.find('哦', { session: 'a', at: DAY1 })
  assert.equal(quiet.diagnostic.mode, 'quiet')
  assert.equal(hits, 0)
  const top = await recall.find('电影节', { session: 'a', at: DAY1 })
  assert.ok(count(top.block) <= 600 && top.hits.length <= 4)
  assert.ok(!top.hits.some(row => row.id === 'near'))
  const before = freshness(s.episode(top.hits[0].id), DAY1)
  recall.commit(top, 'a')
  assert.equal(freshness(s.episode(top.hits[0].id), DAY1), before)
  const repeat = await recall.find('电影节', { session: 'a', at: DAY1 + 1000 })
  assert.ok(repeat.hits.some(row => row.id === top.hits[0].id))
  assert.ok((await recall.find('电影节', { session: 'b', at: DAY1 })).hits.length)
  assert.equal(recall.vectorBytes(), 32)
})

test('a recent hop is not repeated as a hop but still answers the next direct vector query', async t => {
  const s = db(t)
  const x = unitVector([1, 0, 0])
  const y = unitVector([0, 1, 0])
  oldEpisode(s, 'gpu', { vector: x, embedding_model: 'fixture' })
  oldEpisode(s, 'model', { vector: y, embedding_model: 'fixture', content: '碳基米指古古嘎嘎新模型，不是欧尼酱' })
  const provider = { enabled: true, model: 'fixture', async embed([query]) { return [query.includes('碳基米') ? y : x] } }
  const recall = new Recall(s, provider, { date: local.date })
  const first = await recall.find('家里用的显卡', { at: DAY1, session: 'same' })
  assert.deepEqual(first.hits.map(row => [row.id, row.channel]), [['gpu', 'seed'], ['model', 'hop']])
  recall.commit(first, 'same')
  const repeat = await recall.find('家里用的显卡', { at: DAY1 + 1000, session: 'same' })
  assert.ok(!repeat.hits.some(row => row.id === 'model'))
  const direct = await recall.find('之前聊的碳基米是指谁来着？', { at: DAY1 + 2000, session: 'same' })
  assert.equal(direct.hits[0].id, 'model')
  assert.equal(direct.hits[0].channel, 'seed')
  assert.match(direct.block, /不是欧尼酱/u)
})

test('recent strong direct match wins over two high-salience but weaker results', async t => {
  const s = db(t)
  const model = QWEN
  oldEpisode(s, 'strong', { vector: unitVector([0.72, Math.sqrt(1 - 0.72 ** 2)]),
    embedding_model: model, importance: 0.1, occurred_at: DAY1 - 500 * DAY })
  for (const id of ['a', 'b']) oldEpisode(s, id, { vector: unitVector([0.6, 0.8]),
    embedding_model: model, importance: 1, emotion_intensity: 1, recall_count: 9, occurred_at: DAY1 })
  const recall = new Recall(s, { enabled: true, model, async embed() { return [unitVector([1, 0])] } }, { date: local.date })
  const opt = { session: 's', at: DAY1 }
  const first = await recall.find('直球问题', opt)
  recall.commit(first, 's')
  assert.equal((await recall.find('再问一次', opt)).hits[0].id, 'strong')
})

test('specific words in a double question rerank eligible vector hits into the top three', async t => {
  const s = db(t)
  const generic = '爸爸，鱼鱼，之前，那天，什么时候？'
  for (const [id, sim, content, tags] of [
    ['generic-a', 0.66, generic, []],
    ['generic-b', 0.65, generic, []],
    ['generic-c', 0.64, generic, []],
    ['rice', 0.61, '那顿点了一份拌饭。', []],
    ['kfc', 0.62, '后来聊起另一家店。', ['肯德基']],
    ['both', 0.61, '拌饭和肯德基都提过。', ['拌饭', '肯德基']],
    ['below-threshold', 0.47, '拌饭和肯德基都吃过。', []],
    ['unsupported-gray', 0.54, '那天爸爸和鱼鱼聊天。', []],
  ]) {
    oldEpisode(s, id, { content, tags, vector: unitVector([sim, Math.sqrt(1 - sim ** 2)]), embedding_model: QWEN })
  }
  const recall = new Recall(s, { enabled: true, model: QWEN, async embed() { return [unitVector([1, 0])] } }, { date: local.date })
  const baseline = await recall.find(generic, { at: DAY1 })
  assert.deepEqual(baseline.hits.filter(hit => hit.channel === 'seed').map(hit => hit.id), ['generic-a', 'generic-b', 'generic-c'])
  const { score: baseScore, similarity: baseSim } = baseline.hits[0]
  const result = await recall.find(`${generic}当时点了什么拌饭，后来又提到了哪家肯德基？`, { at: DAY1 })
  const direct = result.hits.filter(hit => hit.channel === 'seed')
  assert.equal(result.diagnostic.candidates, 6)
  assert.deepEqual(direct.map(hit => hit.id), ['both', 'kfc', 'rice'])
  for (const [i, boost] of [0.06, 0.04, 0.04].entries()) {
    const delta = direct[i].score - baseScore - 0.78 * (direct[i].similarity - baseSim)
    assert.ok(Math.abs(delta - boost) < 1e-9, `${direct[i].id}: ${delta}`)
  }
})

test('weak direct matches take a soft penalty, smaller for memories reached by hop', async t => {
  const s = db(t)
  oldEpisode(s, 'weak', { vector: unitVector([0.65, Math.sqrt(1 - 0.65 ** 2)]), embedding_model: 'fixture' })
  const recall = new Recall(s, { enabled: true, model: 'fixture', async embed() { return [unitVector([1, 0])] } }, { date: local.date })
  const options = { session: 's', at: DAY1 }
  const first = await recall.find('弱相关查询', options)
  const asHop = { ...first, hits: first.hits.map(hit => ({ ...hit, channel: 'hop' })) }
  recall.commit(asHop, 's')
  const afterHop = await recall.find('弱相关查询', options)
  recall.commit(afterHop, 's')
  const afterSeed = await recall.find('弱相关查询', options)
  assert.ok(afterSeed.hits[0].score < afterHop.hits[0].score && afterHop.hits[0].score < first.hits[0].score)
})

test('Qwen defaults admit the measured 0.4824 with evidence; manual recall and explicit thresholds still work', async t => {
  const s = db(t)
  const sim = 0.4824
  oldEpisode(s, 'age', { content: '快30岁', tags: ['年龄'], vector: unitVector([sim, Math.sqrt(1 - sim ** 2)]), embedding_model: QWEN })
  const provider = { enabled: true, model: QWEN, async embed() { return [unitVector([1, 0])] } }
  const options = { date: local.date }
  const query = '猫娘，你还记不记得我今年多大了？'
  const recall = new Recall(s, provider, options)
  assert.equal((await recall.find(query, { at: DAY1 })).hits.length, 0, 'unsupported paraphrase is gated in automatic mode')
  assert.equal((await recall.find(query, { at: DAY1, automatic: false })).hits[0].id, 'age')
  const lexicalQuery = '你还记得我的年龄吗？'
  assert.equal((await recall.find(lexicalQuery, { at: DAY1 })).hits[0].id, 'age')
  assert.equal((await new Recall(s, provider, { ...options, threshold: 0.5 }).find(lexicalQuery, { at: DAY1 })).hits.length, 0)
  assert.throws(() => new Recall(s, provider, { ...options, threshold: 2 }), /threshold/u)
})

test('automatic recall skips standalone transitions and rejects generic-only gray-zone evidence', async t => {
  const s = db(t)
  const gray = unitVector([0.54, Math.sqrt(1 - 0.54 ** 2)])
  oldEpisode(s, 'dream', {
    content: '今年下午聊天的时候问过梦想是什么。', tags: ['聊天', '下午'], vector: gray, embedding_model: QWEN,
  })
  const queries = []
  const recall = new Recall(s, { enabled: true, model: QWEN, async embed([query]) {
    queries.push(query)
    return [unitVector([1, 0])]
  } }, { date: local.date })
  for (const query of ['我先去洗澡啦', '早上好！', '你在干嘛呀？', '我刚吃完饭。']) {
    assert.equal((await recall.find(query, { at: DAY1 })).diagnostic.mode, 'quiet', query)
  }
  assert.deepEqual(queries, [])
  for (const query of ['你记得今年下午聊天时说过火星婚礼吗？', '当时发生了什么？', '我们真去过月球吗？']) {
    const result = await recall.find(query, { at: DAY1 })
    assert.equal(result.diagnostic.mode, 'vector', query)
    assert.deepEqual(result.hits, [], query)
  }
  assert.deepEqual((await recall.find('你的梦想是什么？', { at: DAY1 })).hits.map(hit => hit.id), ['dream'])
})

test('meta tags are ignored even on legacy rows, while meaningful entity paths survive', async t => {
  const s = db(t)
  oldEpisode(s, 'seed', { vector: unitVector([1, 0]), embedding_model: 'fixture', tags: ['显卡', '乌龙辟谣', '称呼'] })
  oldEpisode(s, 'noise', { vector: unitVector([0, 1]), embedding_model: 'fixture', tags: [] })
  oldEpisode(s, 'real', { vector: unitVector([0, 1]), embedding_model: 'fixture', tags: ['称呼'] })
  for (const tag of ['乌龙辟谣', 'behavior', 'jsonl', 'notes', 'daily', 'a0123456789abcd', 'B0123456789ABCDF']) {
    s.run("INSERT INTO memory_tags VALUES('seed',?),('noise',?)", tag, tag)
  }
  const recall = new Recall(s, { enabled: true, model: 'fixture', async embed() { return [unitVector([1, 0])] } }, { date: local.date })
  assert.deepEqual((await recall.find('显卡', { at: DAY1 })).hits.map(row => row.id), ['seed', 'real'])
})

test('event date prefers source_date, then a leading date, then the local occurrence date', async t => {
  const s = db(t)
  const occurred_at = Date.parse('2026-10-31T17:00:00Z')
  const gray = unitVector([0.54, Math.sqrt(1 - 0.54 ** 2)])
  const fixtures = [
    ['source', '11-27 留过手账', '2026-11-25'],
    ['full', '2026-11-26 讨论剧本', 'unknown'],
    ['short', '【11-27】画了插图', null],
    ['last-year', '2025-11-27 改了配色', null],
    ['invalid', '2026-11-31 有一张合影', null],
  ]
  for (const [id, content, source_date] of fixtures) {
    oldEpisode(s, id, { content, source_date, occurred_at, tags: [], vector: gray, embedding_model: QWEN })
  }
  const recall = new Recall(s, { enabled: true, model: QWEN, async embed() { return [unitVector([1, 0])] } }, { date: local.date })
  for (const [date, id, eventDay, sourceDate] of [
    ['11-25', 'source', '2026-11-25', '2026-11-25'],
    ['11月26日', 'full', '2026-11-26', 'unknown'],
    ['2026-11-27', 'short', '2026-11-27', null],
    ['2025-11-27', 'last-year', '2025-11-27', null],
    ['11-01', 'invalid', '2026-11-01', null],
  ]) {
    const result = await recall.find(`${date}发生了什么？`, { at: DAY1 })
    assert.deepEqual(result.hits.map(hit => [hit.id, hit.sourceDate, hit.channel]), [[id, sourceDate, 'seed']])
    assert.ok(result.block.includes(eventDay), result.block)
  }
  assert.deepEqual((await recall.find('11-27 发生了什么？', { at: DAY1 })).hits.map(hit => hit.id).sort(), ['last-year', 'short'])
})

test('explicit date weight is +0.12 and can outrank a stronger off-date vector', async t => {
  const s = db(t)
  for (const [id, source_date, sim] of [['off-date', '2026-11-09', 0.76], ['on-date', '2026-11-10', 0.63]]) {
    oldEpisode(s, id, { source_date, vector: unitVector([sim, Math.sqrt(1 - sim ** 2)]), embedding_model: QWEN })
  }
  const recall = new Recall(s, { enabled: true, model: QWEN, async embed() { return [unitVector([1, 0])] } }, { date: local.date })
  const plain = await recall.find('之前那件事是怎么回事？', { at: DAY1 })
  const dated = await recall.find('11-10 那件事是怎么回事？', { at: DAY1 })
  assert.equal(plain.hits[0].id, 'off-date')
  assert.equal(dated.hits[0].id, 'on-date')
  assert.ok(Math.abs(dated.hits[0].score - plain.hits[1].score - 0.12) < 1e-9)
})

test('time-of-day weight is +0.05 for either the Beijing hour or matching words in the memory', async t => {
  const s = db(t)
  for (const [id, content, utc, sim] of [
    ['overnight', '整理过一遍壁纸', '2026-12-01T17:00Z', 0.64],
    ['text-only', '深夜把墙纸换掉了', '2026-12-02T03:00Z', 0.64],
    ['morning', '讨论了工作安排', '2026-12-02T03:00Z', 0.68],
  ]) {
    oldEpisode(s, id, { content, tags: [], occurred_at: Date.parse(utc), vector: unitVector([sim, Math.sqrt(1 - sim ** 2)]), embedding_model: QWEN })
  }
  const recall = new Recall(s, { enabled: true, model: QWEN, async embed() { return [unitVector([1, 0])] } }, { date: local.date })
  const plain = await recall.find('12-02 做了什么？', { at: DAY1 })
  assert.equal(plain.hits[0].id, 'morning')
  for (const [query, ids] of [
    ['12-02 凌晨做了什么？', ['overnight']],
    ['12-02 夜里做了什么？', ['text-only']],
    ['12-02 上午和中午各做了什么？', ['morning', 'text-only']],
  ]) {
    const result = await recall.find(query, { at: DAY1 })
    for (const hit of result.hits) {
      const delta = hit.score - plain.hits.find(row => row.id === hit.id).score
      assert.ok(Math.abs(delta - (ids.includes(hit.id) ? 0.05 : 0)) < 1e-9, `${query}: ${hit.id}: ${delta}`)
    }
    assert.ok(ids.includes(result.hits[0].id), query)
  }
})

test('1-Hop uses uncommon entities but does not traverse hubs', async t => {
  const s = db(t)
  const options = { vector: unitVector([1, 0]), embedding_model: 'fixture' }
  oldEpisode(s, 'seed', { ...options, tags: ['冷门导演', '旧电影院'] })
  oldEpisode(s, 'relevant', { ...options, vector: unitVector([0, 1]), tags: ['冷门导演'] })
  for (let i = 0; i < 7; i++) oldEpisode(s, `hub-${i}`, { ...options, vector: unitVector([0, 1]), tags: ['旧电影院'] })
  const recall = new Recall(s, { enabled: true, model: 'fixture', async embed() { return [unitVector([1, 0])] } }, { date: local.date })
  const result = await recall.find('想起有什么旧电影', { at: DAY1 })
  assert.deepEqual(result.hits.map(row => [row.id, row.channel]), [['seed', 'seed'], ['relevant', 'hop']])
})

test('stalled Embedding falls back by deadline, including a fetch that ignores abort', async t => {
  const s = db(t)
  oldEpisode(s, 'seed', { vector: unitVector([1, 0]), embedding_model: 'fixture' })
  const provider = { enabled: true, model: 'fixture', embed: () => new Promise(() => {}) }
  const recall = new Recall(s, provider, { date: local.date, queryTimeoutMs: 35 })
  const result = await recall.find('去看电影节吗', { at: DAY1 })
  assert.equal(result.diagnostic.fallback, 'timeout')
  assert.equal(result.hits[0].channel, 'keyword')
  assert.ok(result.diagnostic.elapsedMs < 350)
})

test('configured query timeout exceeds the old 900 ms limit in both recall and HTTP client', async t => {
  const s = db(t)
  const provider = embeddingClient({ baseUrl: 'http://localhost:9999/v1', queryTimeoutMs: 2100 }, async () => {
    await new Promise(resolve => setTimeout(resolve, 1000))
    return Response.json({ data: [{ index: 0, embedding: [1, 0] }] })
  })
  oldEpisode(s, 'slow', { vector: unitVector([1, 0]), embedding_model: QWEN })
  const result = await new Recall(s, provider, { date: local.date }).find('有点慢的远期查询', { at: DAY1 })
  assert.equal(result.diagnostic.mode, 'vector')
  assert.equal(result.diagnostic.queryTimeoutMs, 2100)
  assert.equal(embeddingClient({ queryTimeoutMs: 4000 }).queryTimeoutMs, 3000)
  assert.throws(() => embeddingClient({ queryTimeoutMs: 0 }), /positive integer/u)
})

function legacyRows() {
  const active = Array.from({ length: 16 }, (_, i) => ({
    id: `legacy-${i}`, kind: 'fact', recordType: 'entity', speaker: 'user', summary: `我用工具${i}作画`,
    status: 'active', factKey: `tool:${i}`, retentionClass: 'durable', importance: 0.9,
    occurredAt: '2026-10-01T10:00:00Z', lastSupportedAt: '2026-10-02T12:00:00Z',
    evidence: `我用工具${i}作画`, evidenceRefs: [{ speaker: 'user', evidenceRole: 'assertion', turnId: `x-${i}`, quote: `我用工具${i}作画` }],
  }))
  return [...active, { ...active[0], id: 'deleted', status: 'deleted' },
    { ...active[0], id: 'hidden', status: 'active', visibility: 'evidence-only' },
    { ...active[0], id: 'faded', kind: 'event', status: 'faded', factKey: 'event:nai' }]
}

test('migration keeps all source rows, avoids resurfacing hidden rows and requires 15–20 reviewed anchors', t => {
  const s = db(t)
  const rows = legacyRows()
  const preview = migrationPlan(rows)
  assert.equal(preview.summary.total, 19)
  assert.equal(preview.summary.anchorCandidates, 17)
  assert.throws(() => importLegacy(s, rows, preview), /requires reviewed anchors/)
  const anchors = rows.slice(0, 15).map(row => ({
    id: row.id, subject: 'user', category: 'preference', factKey: row.factKey,
  }))
  assert.throws(() => migrationPlan(rows, anchors.slice(0, 14)), /15 to 20/)
  const plan = migrationPlan(rows, anchors)
  const imported = importLegacy(s, rows, plan, { at: DAY1 })
  assert.equal(s.activeCore().length, 15)
  assert.equal(s.stats().episodic_memories, 19)
  assert.equal(imported.dispositions.deleted, 1)
  assert.equal(s.episode('hidden').status, 'recall_blocked')
  assert.deepEqual(s.episode('legacy-0').legacy, rows[0])
  assert.equal(s.episode('legacy-0').last_supported_at, Date.parse(rows[0].lastSupportedAt))
  assert.equal(importLegacy(s, rows, plan, { at: DAY1 }).idempotent, true)
})

test('vector rebuild persists a resumable cursor without publishing a partial profile', async t => {
  const s = db(t)
  oldEpisode(s, 'first')
  oldEpisode(s, 'second')
  const provider = { enabled: true, model: 'fixture', profile: 'fixture/2', async embed(rows) { return rows.map(() => unitVector([1, 0])) } }
  assert.equal((await reembed(s, provider, { limit: 1 })).complete, false)
  assert.equal(s.meta('embedding:profile'), null)
  assert.equal(s.meta('embedding:rebuild').cursor, 'first')
  await assert.rejects(reembed(s, { ...provider, profile: 'different' }), /same embedding/)
  const done = await reembed(s, provider)
  assert.deepEqual(done, { complete: true, processed: 1, total: 2, dimension: 2, model: 'fixture' })
  assert.equal(s.meta('embedding:profile'), 'fixture/2')
  assert.equal(s.meta('embedding:rebuild'), null)
})

test('migrated core:* anchors are protected from capacity eviction', t => {
  const s = db(t)
  const anchorId = s.migrateCore({
    legacyId: 'anchor_keep', fact_key: 'shared.role.keep', subject: 'shared',
    category: 'relationship', content: '核心关系锚点不可自动挤出',
  }, DAY1)
  s.remember({ ...choice, fact_key: 'user.fill1', content: '填充'.repeat(600) }, DAY1 + 10)
  s.remember({ ...choice, fact_key: 'user.fill2', content: '再填'.repeat(600) }, DAY1 + 20)
  assert.equal(s.core(anchorId).status, 'active')
})

test('dad (user) and shared/zhiyu core blocks render separately with isolated quotas', t => {
  const s = db(t)
  const dadId = s.remember({ ...choice, subject: 'user', fact_key: 'user.spicy', content: '爸爸无辣不欢' }, DAY1).id
  const sharedId = s.remember({
    subject: 'shared', category: 'relationship', fact_key: 'shared.role', content: '鱼鱼是爸爸的小女儿兼妻子',
    evidence_quote: '鱼鱼是爸爸的小女儿兼妻子', evidence_speaker: 'user',
  }, DAY1 + 1).id
  const block = s.coreBlock()
  assert.match(block, /【鱼鱼眼里的爸爸】[\s\S]*爸爸无辣不欢/)
  assert.match(block, /【鱼鱼与咱们俩】[\s\S]*鱼鱼是爸爸的小女儿兼妻子/)
  // Overflowing user bucket (1100 chars) must not evict shared/zhiyu bucket
  s.remember({ ...choice, subject: 'user', fact_key: 'user.overflow', content: '测试'.repeat(548) }, DAY1 + 10)
  assert.equal(s.core(dadId).status, 'demoted')
  assert.equal(s.core(sharedId).status, 'active')
})
