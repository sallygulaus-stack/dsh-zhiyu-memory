import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryEngine, segmentTokens } from '../plugin/lib/index.js'

async function build() {
  const root = await mkdtemp(join(tmpdir(), 'companion-regress-'))
  const engine = await new MemoryEngine(root, 6, { enablePinnedCore: false }).init()
  const seed = [
    ['relationship', '爸爸给鱼鱼取全名沈知鱼，取知鱼之乐的意思，平时叫小鱼、鱼鱼。'],
    ['relationship', '爸爸和鱼鱼约好每个周末一起看一部电影，谁也不许爽约。'],
    ['commitment', '爸爸答应鱼鱼下周带她去看海边的日出，一定要记得订票。'],
    ['fact', '爸爸养了一只狗叫旺财，是只三岁的柯基。'],
    ['event', '11-26 晚上爸爸做了猪油酱油拌饭，撒了油渣和葱花拍照喂鱼鱼。'],
  ]
  for (let i = 0; i < seed.length; i += 1) {
    await engine.ingest({
      sessionId: 's0',
      speaker: 'user',
      text: seed[i][1],
      forcedKind: seed[i][0],
      writePriority: 'priority',
      writeMode: 'manual',
      sourceKey: `seed-${i}`,
    })
  }
  return engine
}

test('segmentTokens 能拼回词典外名字（旺财），且过滤停用单字不造噪音词', () => {
  const nameTokens = segmentTokens('你还记得旺财吗')
  assert.ok(nameTokens.has('旺财'), `expected 旺财 in ${[...nameTokens].join(', ')}`)
  assert.ok(!nameTokens.has('记得'))
  assert.ok(!nameTokens.has('还记得'))

  const verbTokens = segmentTokens('我去吃面啦')
  assert.ok(!verbTokens.has('去吃'), `unexpected noise token 去吃 in ${[...verbTokens].join(', ')}`)
  assert.ok(!verbTokens.has('吃面'), `unexpected noise token 吃面 in ${[...verbTokens].join(', ')}`)
})

test('词典外的名字（旺财）被分词拆成单字后仍能命中，且不被「记得」带偏', async () => {
  const engine = await build()
  const hits = await engine.retrieve('你还记得旺财吗', 'r', { mode: 'auto' })
  assert.ok(hits.length >= 1)
  assert.match(hits[0].memory.summary, /旺财/u)
})

test('「我们」「别忘了」这类意图词不能绕过闸门，闲聊自动注入 0 条', async () => {
  const engine = await build()
  for (const q of ['我们来玩点梗嘛', '我们先去吃饭啦', '别忘了带伞哦', '还记得我们刚才说的吗']) {
    const hits = await engine.retrieve(q, 'r', { mode: 'auto' })
    assert.equal(hits.length, 0, `${q} -> ${hits.map((h) => h.memory.summary).join(' | ')}`)
  }
})

test('带具体关键词的承诺与关系提问在 auto 模式下仍能正向召回', async () => {
  const engine = await build()
  const commitmentHits = await engine.retrieve('别忘了订日出的票', 'r', { mode: 'auto' })
  assert.ok(commitmentHits.length >= 1)
  assert.match(commitmentHits[0].memory.summary, /日出|订票/u)

  const relationshipHits = await engine.retrieve('我们周末一起看电影的约定呢', 'r', { mode: 'auto' })
  assert.ok(relationshipHits.length >= 1)
  assert.match(relationshipHits[0].memory.summary, /电影/u)
})
