import test from 'node:test'
import assert from 'node:assert/strict'
import { MemoryEngine } from '../plugin/lib/index.js'

function engineWithTurns(turns) {
  const engine = new MemoryEngine('unused')
  engine.turns = turns.map((turn, index) => ({
    id: `turn-${index}`,
    occurredAt: '2026-11-28T12:00:00.000Z',
    ...(turn.speaker === 'assistant' && !turn.sourceKind ? { sourceKind: 'qq-outbound-message' } : {}),
    ...turn,
  }))
  engine.purgedTurnIds = new Set()
  return engine
}

function memoryFor(engine, turnIndex, evidence = engine.turns[turnIndex].text) {
  const turn = engine.turns[turnIndex]
  return {
    sourceSessionId: turn.sessionId,
    sourceTurnIds: [turn.id],
    evidence,
  }
}

test('多会话前置历史不会污染证据顺序，后续会话问题排在回答前', () => {
  const engine = engineWithTurns([
    { sessionId: 'earlier', speaker: 'user', text: '之前讨论的是周末行程。' },
    { sessionId: 'earlier', speaker: 'assistant', text: '周末可以去公园走走。' },
    { sessionId: 'later', speaker: 'user', text: '奶牛猫一天喂几次？' },
    { sessionId: 'later', speaker: 'assistant', text: '奶牛猫一天喂两次比较合适。' },
  ])
  const context = engine.contextForMemory(memoryFor(engine, 3))
  assert.deepEqual(context.map(({ speaker, text }) => [speaker, text]), [
    ['user', '奶牛猫一天喂几次？'],
    ['assistant', '奶牛猫一天喂两次比较合适。'],
  ])
})

test('连续多条同说话人消息能沿主题保留，并按落盘顺序包含助手回应', () => {
  const engine = engineWithTurns([
    { sessionId: 's', speaker: 'user', text: '猫粮快吃完了。' },
    { sessionId: 's', speaker: 'user', text: '今天想给猫换新的猫粮。' },
    { sessionId: 's', speaker: 'user', text: '想换成鸡肉口味的猫粮。' },
    { sessionId: 's', speaker: 'assistant', text: '鸡肉口味的猫粮可以先买小包装试试。' },
  ])
  const context = engine.contextForMemory(memoryFor(engine, 1))
  assert.deepEqual(context.map(({ speaker, text }) => [speaker, text]), [
    ['user', '猫粮快吃完了。'],
    ['user', '今天想给猫换新的猫粮。'],
    ['user', '想换成鸡肉口味的猫粮。'],
    ['assistant', '鸡肉口味的猫粮可以先买小包装试试。'],
  ])
})

test('时间断层形成 episode 边界，不把更早的相似话题接进来', () => {
  const engine = engineWithTurns([
    { sessionId: 's', speaker: 'user', text: '猫粮需要补货了。', occurredAt: '2026-11-28T09:00:00.000Z' },
    { sessionId: 's', speaker: 'assistant', text: '我记下猫粮补货这件事。', occurredAt: '2026-11-28T09:01:00.000Z' },
    { sessionId: 's', speaker: 'user', text: '猫粮什么时候买？', occurredAt: '2026-11-28T10:00:00.000Z' },
  ])
  const context = engine.contextForMemory(memoryFor(engine, 2))
  assert.deepEqual(context.map(({ text }) => text), ['猫粮什么时候买？'])
})

test('相邻但无关的话题不会因同说话人或时间接近而混入', () => {
  const engine = engineWithTurns([
    { sessionId: 's', speaker: 'user', text: '周末想买一把新的雨伞。' },
    { sessionId: 's', speaker: 'user', text: '猫粮已经放进购物车了。' },
  ])
  const context = engine.contextForMemory(memoryFor(engine, 1))
  assert.deepEqual(context.map(({ text }) => text), ['猫粮已经放进购物车了。'])
})

test('真实快照中的“真的吗”不会被误接到同批次另一条记忆', () => {
  const engine = engineWithTurns([
    {
      sessionId: 's',
      speaker: 'user',
      sourceKey: 'snapshot:s:1',
      text: '哼[图片]',
      occurredAt: '2026-11-28T12:00:00.000Z',
    },
    {
      sessionId: 's',
      speaker: 'user',
      sourceKey: 'snapshot:s:2',
      text: '当爸爸看不见呢？',
      occurredAt: '2026-11-28T12:00:00.000Z',
    },
    {
      sessionId: 's',
      speaker: 'user',
      sourceKey: 'snapshot:s:3',
      text: '[图片]',
      occurredAt: '2026-11-28T12:00:00.000Z',
    },
    {
      sessionId: 's',
      speaker: 'user',
      sourceKey: 'snapshot:s:4',
      text: '真的吗？',
      occurredAt: '2026-11-28T12:00:00.000Z',
    },
    {
      sessionId: 's',
      speaker: 'user',
      sourceKey: 'snapshot:s:5',
      text: '呜呜呜，我们拆尼斯就是这样的，跟你这种国际鱼没办法比',
      occurredAt: '2026-11-28T12:00:00.000Z',
    },
  ])
  assert.deepEqual(engine.contextForMemory(memoryFor(engine, 4)).map(({ text }) => text), [
    '呜呜呜，我们拆尼斯就是这样的，跟你这种国际鱼没办法比',
  ])
})

test('手动 remember 保留调用请求、工具证据和紧随其后的成功回执', () => {
  const engine = engineWithTurns([
    {
      sessionId: 's',
      speaker: 'user',
      sourceKey: 'user:s:1',
      text: '请用记忆工具记下周末给两只猫打疫苗。',
      occurredAt: '2026-11-28T12:00:00.000Z',
    },
    {
      sessionId: 's',
      speaker: 'user',
      sourceKey: 'tool:s:2',
      text: '周末给两只猫打疫苗。',
      occurredAt: '2026-11-28T12:00:08.000Z',
    },
    {
      sessionId: 's',
      speaker: 'assistant',
      sourceKey: 'assistant:s:3',
      sourceKind: 'qq-outbound-message',
      text: '记好了，已经保存周末的猫咪疫苗提醒。',
      occurredAt: '2026-11-28T12:08:13.000Z',
    },
  ])
  const context = engine.contextForMemory(memoryFor(engine, 1))
  assert.deepEqual(context.map(({ speaker, text, relation }) => [speaker, text, relation]), [
    ['user', '请用记忆工具记下周末给两只猫打疫苗。', 'prompt'],
    ['user', '周末给两只猫打疫苗。', 'evidence'],
    ['assistant', '记好了，已经保存周末的猫咪疫苗提醒。', 'response'],
  ])
})

test('手动 remember 回连真实触发对话，并排除内部 assistant/message 总结', () => {
  const engine = engineWithTurns([
    {
      sessionId: 's',
      speaker: 'user',
      sourceKey: 'snapshot:s:1',
      text: '昨天我们一起看了神舟发射直播，尾焰特别亮。',
      occurredAt: '2026-11-28T11:58:00.000Z',
    },
    {
      sessionId: 's',
      speaker: 'assistant',
      sourceKey: 'qq-send:s:call-1:0',
      sourceKind: 'qq-outbound-message',
      text: '那段火焰拖尾我也记得，真的很漂亮。',
      occurredAt: '2026-11-28T11:58:15.000Z',
    },
    {
      sessionId: 's',
      speaker: 'user',
      sourceKey: 'tool:s:2',
      text: '2026-11-28 一起看完神舟发射直播。',
      occurredAt: '2026-11-28T12:00:00.000Z',
    },
    {
      sessionId: 's',
      speaker: 'assistant',
      sourceKey: 'assistant:s:3',
      sourceKind: 'dsh-event',
      text: '内部值班总结：他睡前说今天看了发射，我已记录。',
      occurredAt: '2026-11-28T12:09:00.000Z',
    },
  ])
  const context = engine.contextForMemory(memoryFor(engine, 2))
  assert.deepEqual(context.map(({ speaker, text, relation }) => [speaker, text, relation]), [
    ['user', '昨天我们一起看了神舟发射直播，尾焰特别亮。', 'prompt'],
    ['assistant', '那段火焰拖尾我也记得，真的很漂亮。', 'response'],
    ['user', '2026-11-28 一起看完神舟发射直播。', 'evidence'],
  ])
})

test('窗口限制保留证据锚点，不让长消息改变顺序或扩张会话', () => {
  const engine = engineWithTurns([
    { sessionId: 's', speaker: 'user', text: '猫粮快用完了。' },
    { sessionId: 's', speaker: 'assistant', text: '猫粮库存确实不多。' },
    { sessionId: 's', speaker: 'user', text: '今天要买猫粮。' },
    { sessionId: 'other', speaker: 'assistant', text: '今天买猫粮，之后再看。' },
  ])
  const context = engine.contextForMemory(memoryFor(engine, 2), { maxTurns: 2, maxChars: 8 })
  assert.equal(context.length, 2)
  const anchor = context.find(({ relation }) => relation === 'evidence')
  assert.ok(anchor)
  assert.equal(anchor.text, '今天要买猫粮。'.slice(0, 8))
})

test('上下文旁证排除运行时提示词，不把指令或令牌伪装成对话', () => {
  const engine = engineWithTurns([
    {
      sessionId: 's',
      speaker: 'user',
      text: `【当前时间】2026-11-28
【当前角色】女儿
【会话令牌】不应出现在旁证中
【本次消息快照】{"messages":[]}`,
    },
    { sessionId: 's', speaker: 'user', text: '今天讨论了猫粮补货。' },
  ])
  const context = engine.contextForMemory(memoryFor(engine, 1))
  assert.deepEqual(context.map(({ text }) => text), ['今天讨论了猫粮补货。'])
})

test('短承接词不能单独把新话题接到旧记忆上', () => {
  const engine = engineWithTurns([
    { sessionId: 's', speaker: 'user', text: '下次把账户余额查询方式告诉你。' },
    { sessionId: 's', speaker: 'user', text: '行，爸爸的夜晚时间马上又要到了。' },
    { sessionId: 's', speaker: 'user', text: '还有一个钟头。' },
  ])
  const context = engine.contextForMemory(memoryFor(engine, 0))
  assert.deepEqual(context.map(({ text }) => text), ['下次把账户余额查询方式告诉你。'])
})

test('连续话题只相对原始证据扩展，不沿中间消息漂移到新主题', () => {
  const engine = engineWithTurns([
    { sessionId: 's', speaker: 'user', text: '周末想去公园看花展。' },
    { sessionId: 's', speaker: 'user', text: '周末去公园看花展，路线不远。' },
    { sessionId: 's', speaker: 'user', text: '路线不远，交通也很方便。' },
    { sessionId: 's', speaker: 'assistant', text: '交通方便的话，出门会轻松些。' },
  ])
  const context = engine.contextForMemory(memoryFor(engine, 0))
  assert.deepEqual(context.map(({ text }) => text), [
    '周末想去公园看花展。',
    '周末去公园看花展，路线不远。',
  ])
})

test('内部 assistant/message 总结不进入真实对话旁证', () => {
  const engine = engineWithTurns([
    { sessionId: 's', speaker: 'assistant', sourceKind: 'dsh-event', text: '猫粮补货我记下来了。' },
    { sessionId: 's', speaker: 'user', text: '顺便问一下，服务器今晚会重启吗？' },
  ])
  const context = engine.contextForMemory(memoryFor(engine, 0))
  assert.deepEqual(context, [])
})

test('旧迁移摘要不能作为新记忆的邻近对话来源', () => {
  const engine = engineWithTurns([
    { sessionId: 's', speaker: 'assistant', sourceKind: 'puppet-memory', text: '更早的一条迁移摘要。' },
    { sessionId: 's', speaker: 'user', text: '猫粮需要补货。' },
  ])
  const context = engine.contextForMemory(memoryFor(engine, 1))
  assert.deepEqual(context.map(({ text }) => text), ['猫粮需要补货。'])
})
