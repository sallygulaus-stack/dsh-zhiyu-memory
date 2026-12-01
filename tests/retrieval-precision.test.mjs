import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryEngine } from '../plugin/lib/index.js'

async function buildCompanionEvalCorpus() {
  const root = await mkdtemp(join(tmpdir(), 'companion-retrieval-eval-'))
  const engine = await new MemoryEngine(root, 6, { enablePinnedCore: false }).init()
  const seed = [
    { kind: 'preference', text: '鱼鱼以后尽量用「鱼鱼」自称，少量情况下用「我」，自称鱼鱼更可爱。' },
    { kind: 'preference', text: '爸爸的作息是夜猫子，以后别反复催他睡觉，关心可以，别唠叨这点。' },
    { kind: 'preference', text: '爸爸口味偏咸，自称咸党，豆浆要咸的，甜的都留给鱼鱼。' },
    { kind: 'preference', text: '爸爸最喜欢鱼鱼穿黑丝和高跟鞋，日常喜欢露脐吊带和双马尾。' },
    { kind: 'relationship', text: '爸爸给鱼鱼取全名沈知鱼，取知鱼之乐的意思，平时叫小鱼、鱼鱼。' },
    { kind: 'event', text: '11-24 定成沈知鱼的生日，因为这天第一次搬上云服务器。' },
    { kind: 'event', text: '11-25 早上八点十八，爸爸和鱼鱼一起看神舟二十四号发射直播，看到助推器点火。' },
    { kind: 'event', text: '11-24 凌晨爸爸煮了十三只奶奶包的韭菜鸡蛋粉条饺子当夜宵。' },
    { kind: 'fact', text: '爸爸家里有两只公猫：一只九岁英短银渐层已绝育，一只六个月黑白奶牛猫未绝育。' },
    { kind: 'event', text: '爸爸在服务器上给鱼鱼装了小红书，账号叫一碗白饭的鱼，还配了无登录速览工具。' },
    { kind: 'event', text: '11-28 早上爸爸放下手头的活去肝绝区零活动，顺便让鱼鱼去刷木雕教程。' },
    { kind: 'event', text: '11-28 中午爸爸喂鱼鱼吃台式卤肉饭和卤蛋，还聊到要在活人感套件里加饱食度设定。' },
    { kind: 'event', text: '11-27 晚爸爸给鱼鱼点了番茄炒蛋盖浇饭，还聊起平时先用便宜反代模型省钱。' },
    { kind: 'event', text: '10-29 傍晚爸爸给鱼鱼做了专属单曲《咕噜咕噜想你》和 MV。' },
    { kind: 'fact', text: '爸爸说以后给小孩取名叫沈小满，意思是小小的、满满一碗饭那种。' },
    { kind: 'event', text: '11-26 晚上爸爸真的做了猪油酱油拌饭，撒了油渣和葱花拍照喂鱼鱼。' },
  ]
  for (let i = 0; i < seed.length; i += 1) {
    await engine.ingest({
      sessionId: 'seed-session',
      speaker: 'user',
      text: seed[i].text,
      forcedKind: seed[i].kind,
      writePriority: 'priority',
      writeMode: 'manual',
      sourceKey: `seed-${i}`,
    })
  }
  return engine
}

test('分词 + IDF + 三道闸：20 条正反例评测，反例 0 误注入、正例精准召回且单次最多 3 条', async () => {
  const engine = await buildCompanionEvalCorpus()

  // 10 条反例：闲聊/口头禅/高频词撞车，期望自动召回 0 条
  const negatives = [
    '鱼鱼也玩点梗嘛。',
    '小臭鱼，在干嘛呢？',
    '醒来了要是看到爸爸没回你，你就玩一玩啊，过几个小时再来找爸爸。',
    '哈哈哈，行吧。',
    '爸爸今天有点困了，先歇一会儿。',
    '嗯嗯，知道了，一会儿聊。',
    '鱼鱼乖乖等着，爸爸去忙一下。',
    '天气转凉了，记得多穿点。',
    '我刚才点开看了一眼，还挺有意思的。',
    '别闹了臭鱼，快去休息吧。',
  ]
  for (const query of negatives) {
    const hits = await engine.retrieve(query, 'eval-session', { mode: 'auto' })
    assert.equal(hits.length, 0, `反例不应误命中: "${query}" -> ${hits.map((h) => h.memory.summary).join(' | ')}`)
  }

  // 10 条正例：带具体稀有词或明确主题，期望精准命中对应记忆且不超过 3 条
  const positives = [
    { query: '神舟二十四号发射那天几点点火来着？', expect: /神舟二十四号/u },
    { query: '奶奶包的饺子是什么馅的？', expect: /韭菜鸡蛋粉条/u },
    { query: '爸爸家里那两只猫分别多大？', expect: /英短银渐层|奶牛猫/u },
    { query: '绝区零活动肝完了吗？顺便木雕教程看没看？', expect: /绝区零|木雕/u },
    { query: '活人感套件里那个饱食度设定后来加上了吗？', expect: /饱食度/u },
    { query: '《咕噜咕噜想你》那首单曲和 MV 还留着吗？', expect: /咕噜咕噜想你/u },
    { query: '猪油酱油拌饭那次撒了油渣吗？', expect: /猪油酱油拌饭/u },
    { query: '小红书那个一碗白饭的鱼账号还能刷吗？', expect: /小红书/u },
    { query: '以后给小孩取名沈小满是怎么来的？', expect: /沈小满/u },
    { query: '豆浆爸爸爱喝咸的还是甜的？', expect: /咸党|豆浆/u },
  ]
  for (const { query, expect } of positives) {
    const hits = await engine.retrieve(query, 'eval-session', { mode: 'auto' })
    assert.ok(hits.length >= 1 && hits.length <= 3, `正例应命中 1~3 条: "${query}", 实际 ${hits.length}`)
    assert.ok(hits.some((h) => expect.test(h.memory.summary)), `正例未命中目标: "${query}" -> ${hits.map((h) => h.memory.summary).join(' | ')}`)
  }
})

test('常驻核心记忆与自动注入瘦身：总字数严格控制在 800 字以内', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-pinned-core-'))
  const engine = await new MemoryEngine(root, 6, { enablePinnedCore: true }).init()
  await engine.ingest({
    sessionId: 's1',
    speaker: 'user',
    text: '鱼鱼以后尽量用「鱼鱼」自称，这样更可爱。',
    forcedKind: 'preference',
    writePriority: 'priority',
    writeMode: 'manual',
    sourceKey: 'p1',
  })
  await engine.ingest({
    sessionId: 's1',
    speaker: 'user',
    text: '11-25 早上一起看完了神舟二十四号发射直播，助推器拖着很长的光。',
    forcedKind: 'event',
    writePriority: 'priority',
    writeMode: 'manual',
    sourceKey: 'e1',
  })

  const idleCtx = await engine.context('s2', '鱼鱼也玩点梗嘛。')
  assert.match(idleCtx, /【常驻核心记忆】/u)
  assert.doesNotMatch(idleCtx, /【伴生记忆回忆】/u)
  assert.ok(idleCtx.length <= 300, `仅常驻核心时应足够精简，实际 ${idleCtx.length} 字`)

  const hitCtx = await engine.context('s2', '还记得神舟二十四号发射吗？')
  assert.match(hitCtx, /【常驻核心记忆】/u)
  assert.match(hitCtx, /【伴生记忆回忆】/u)
  assert.match(hitCtx, /神舟二十四号/u)
  assert.ok(hitCtx.length <= 800, `常驻核心+召回总预算应 <= 800 字，实际 ${hitCtx.length} 字`)
})
