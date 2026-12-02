import { appendFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { registerMemoryConsoleRoutes } from './console.js'
import { calculateDeepSeekCost } from './pricing.js'

const name = 'companion-memory'
const inject = ['tools', 'systemPrompt', 'llm']
const QQ_WAIT_TOOL = 'mcp__snowluma__qq_wait_for_messages'
const QQ_SEND_MESSAGE_TOOL = 'mcp__snowluma__qq_send_message'
const LOW_VALUE = /^(你好|嗨|哈[哈呵]+|嗯+|哦+|好的?|好呀|收到|谢谢|谢了|晚安|早安|ok|okay)$/iu
const MEMORY_META_QUERY = /(你还记得|你记得|记忆里|长期偏好|有什么.*偏好|只根据已有记忆|只根据.*记忆|不要猜|新开.*聊天|翻阅.*记忆|记忆插件|companion_memory|使用.*(记忆|recall|remember|consolidate)|测试数据|不要编造)/iu
const HALF_LIFE_HOURS = {
  relationship: 24 * 180,
  preference: 24 * 90,
  fact: 24 * 45,
  commitment: 24 * 60,
  event: 24 * 21,
  emotion: 24 * 14,
}
const MILESTONE_HALF_LIFE_HOURS = 24 * 365
const DAILY_MEMORY_HALF_LIFE_HOURS = 48
const DAILY_MEMORY_RETENTION_DAYS = 7
const DEFAULT_DAILY_WRITE_BUDGET = 24
const DEFAULT_SEMANTIC_THRESHOLD = 0.18
const PARENT_WINDOW_MAX_AGE_MS = 72 * 3600000
const LEXICAL_STOP_CHARS = new Set('的了是我你他她它我们你们他们和与在于从到这那个也都一有没不要请记住什么哪吗呢吧会能可以已经还就按把为并且'.split(''))
const SEMANTIC_HISTORY_QUERY = /(上次|以前|之前|那次|记得|共同|经历|当时|曾经|换个说法|有关)/u
const DAILY_EVENT = /(?:(?:今天|今晚|明天|刚才|待会|这两天|最近).{0,24}(?:一起|我们|咱们|看|吃|喝|聊|玩|等|追|做|发射|比赛|直播|电影|饭|饺子))|(?:(?:一起|我们|咱们).{0,18}(?:看|吃|喝|聊|玩|等|追|做|去|守着|等着))/u
const CONTINUATION_CUE = /刚才|刚刚|上一(?:轮|个对话|个会话)|前面|之前说的|我们聊到|还没说完|(?:接着|继续)(?:说|聊|吧|下去|就|做)|上(?:回|次)(?:那|的)|那个|那样|那份|那套|这种|这样|一样|照旧|原样|照原来|老样子/u
const CONTEXT_CONTINUATION_CUE = /^(?:继续|接着|刚才|上面|这个|那个|这样|那样|这件|这条|这次|下次|它)|(?:也就是说|我的意思是|接着说|继续说|再补充|具体来说|说回|刚才说的|前面提到)/u
const CONTEXT_STOP_TERMS = new Set('爸爸 鱼鱼 小鱼 知鱼 记得 记忆 这个 那个 今天 明天 昨天 现在 刚才 下次 上次 事情 东西 说了 说的 图片 照片 链接 吃了 吃过 饭菜'.split(' '))
const CONTEXT_MAX_GAP_MS = 12 * 60 * 1000
const CONTEXT_MAX_SPAN_MS = 30 * 60 * 1000
const CONTEXT_MAX_TURNS = 8
const CONTEXT_MIN_SHARED_TERMS = 1
const SHORT_CONTINUATION = /^(?:嗯|好|那|就|还|用|按|还是|再来|继续|老规矩|照旧|原样|照原来|老样子|不改了|不换了|那样|这样|那份|那套|那个|刚(?:才|刚)(?:说的)?|也|来吧|行吗|可以吗|吗|吧|呢|[，、,.。！!？?\s])+$/u
const OPEN_MEAL_QUERY = /^(?:现在|今天(?:晚上)?|今晚|中午|晚上|明天|早上|早餐|午餐|晚餐|夜宵)?[，、,\s]*(?:我们|咱们)?(?:想|要|该|可以|应该)?吃(?:点儿?|些)?什么(?:好|呢|呀|啊|吧|合适)?[。！!？?\s]*$/u
const MEAL_WORD = /吃|饭|菜|点餐|夜宵/u
const PAST_MEAL = /(?:吃了|吃过|点了|点过|那顿饭|昨晚的(?:饭|菜)|昨天的(?:饭|菜))/u
const REVIEWED_HISTORY_QUERY = /上(?:回|次)|以前|之前|曾经|当时|那天|那次|还?记得|说过|发过|送过|聊过|做过|提过/u
const FOCAL_STOP_WORDS = new Set('还是 希望 想要 喜欢 偏好 习惯 不要 知道 可以 这个 那个 这个事 这样 那样 那份 那套 那顿 那天 一样 原样 照旧 继续 接着 上次 上回 今天 今晚 最近 昨天 刚才 那次 搭配 记住 记得 内容 怎么 什么 当然 然后 我们 以前 之后 当时 晚餐 午餐 早餐 晚饭 吃饭 饭菜 夜宵 吃法'.split(' '))
const FADED_MEMORY_STRENGTH = 0.08
const RUNTIME_INJECTION_MARKERS = Object.freeze([
  /【角色卡(?:\s*——|已在本会话|请调用)/u,
  /【当前角色】[\s\S]{0,160}【(?:你的身份|会话令牌)】/u,
  /【会话令牌】[\s\S]{0,240}(?:qq_|readThroughSeq|调用二代状态工具)/u,
  /【此刻状态】[\s\S]{0,240}【当前唤醒】/u,
  /【当前唤醒】[\s\S]{0,240}【行动前】/u,
  /完整角色卡(?:请调用|已在本会话前面完整给过)/u,
])
const SUBCATEGORY_RULES = Object.freeze({
  fact: [
    ['residence', /(住在|居住|搬到|搬家|地址|城市|来自)/u],
    ['identity', /(我叫|我的名字|我是|身份|生日)/u],
    ['work', /(工作|公司|职业|上班|学习|学校|专业)/u],
    ['health', /(身体|生病|健康|过敏|吃药|看医生)/u],
    ['schedule', /(今天|昨天|明天|最近|正在|日程|安排)/u],
  ],
  preference: [
    ['response-format', /(回答|答复|顺序|结论|理由|细节|组织|表达|格式|先说|先看)/u],
    ['address', /(称呼|叫我|名字)/u],
    ['taste', /(吃|喝|菜|食物|口味|搭配|颜色|音乐|游戏|四格|盘)/u],
    ['routine', /(习惯|通常|每天|默认|喜欢.*方式)/u],
    ['media', /(书|电影|电视剧|动漫|音乐|游戏|作品)/u],
  ],
  relationship: [
    ['shared-experience', /(一起|共同|那天|上次|第一次|纪念|回忆|经历)/u],
    ['relationship-state', /(关系|家人|恋人|夫妻|朋友|亲近|信任)/u],
  ],
  emotion: [
    ['stress', /(焦虑|压力|紧张|担心|害怕|恐惧)/u],
    ['sleep', /(失眠|睡不着|做梦|疲惫|累)/u],
    ['affection', /(想你|想念|委屈|孤单|依赖)/u],
    ['mood', /(难过|开心|生气|烦|郁闷|高兴)/u],
  ],
  commitment: [
    ['reminder', /(请记得|别忘|提醒|回来告诉|约定)/u],
    ['promise', /(答应|承诺|保证)/u],
    ['plan', /(准备|计划|打算|明天要|今晚会|下次|我会|将要)/u],
    ['task', /(要做|完成|发给|处理|测试|修复|提交)/u],
  ],
  event: [
    ['travel', /(旅行|旅游|出发|回来|去了|到过|景点|海边|机场)/u],
    ['milestone', /(生日|纪念日|第一次|完成|上线|发布|搬迁|毕业)/u],
    ['conflict', /(争吵|吵架|冲突|误会|道歉|和好)/u],
    ['meal', /(吃了|饭菜|早餐|午餐|晚餐|点餐|菜盘)/u],
    ['conversation', /(聊天|谈到|说过|讨论|提起|对话)/u],
  ],
})
const CATEGORY_LABELS = Object.freeze({
  fact: '事实',
  preference: '偏好',
  relationship: '关系',
  emotion: '情绪',
  commitment: '承诺',
  event: '事件',
})

function now() {
  return new Date().toISOString()
}

function sha256(value) {
  return createHash('sha256').update(String(value)).digest('hex')
}

function semanticState(text) {
  const value = String(text || '').trim()
  if (/^(请记得|请记住|记得|记住|别忘(?:了)?|不要忘(?:了)?)/u.test(value)) {
    return { polarity: 'affirmed', modality: 'assertion', epistemicStatus: 'supported' }
  }
  if (/[?？]\s*$/u.test(value) || /^(是不是|是否|难道|你觉得)/u.test(value)) {
    return { polarity: 'uncertain', modality: 'question', epistemicStatus: 'candidate' }
  }
  if (/(如果|假如|要是|希望|想要|但愿|就好了)/u.test(value)) {
    return { polarity: 'hypothetical', modality: /(希望|想要|但愿|就好了)/u.test(value) ? 'wish' : 'assertion', epistemicStatus: 'candidate' }
  }
  if (/(听说|聽說|据说|據說|有人说|有人說|传闻|傳聞)/u.test(value)) {
    return { polarity: 'reported', modality: 'reported', epistemicStatus: 'candidate' }
  }
  if (/(可能|也许|大概|似乎|不确定)/u.test(value)) {
    return { polarity: 'uncertain', modality: 'assertion', epistemicStatus: 'candidate' }
  }
  if (/(答应|承诺)/u.test(value)) return { polarity: 'affirmed', modality: 'promise', epistemicStatus: 'supported' }
  if (/(准备|準備|计划|計畫|打算|明天要|今晚会|下次|会继续|會繼續|将要|將要|我会|我會|会在|會在|将会|將會)/u.test(value)) {
    return { polarity: 'affirmed', modality: 'plan', epistemicStatus: 'supported' }
  }
  if (/(不|没|没有|从不|从来没有|未曾|不是|并非|别)/u.test(value)) {
    return { polarity: 'negated', modality: 'assertion', epistemicStatus: 'supported' }
  }
  return { polarity: 'affirmed', modality: 'assertion', epistemicStatus: 'supported' }
}

function claimTypeFor(text, fallback, authority = null) {
  const value = String(text || '')
  if (/(我们(一直|仍然|就是|是).*(关系|家人|恋人|夫妻|朋友))/u.test(value)) return 'relationship_state'
  if (/(一直|通常|总是).*(喜欢|偏好|习惯)/u.test(value)) return 'trait'
  if (/(答应|承诺|请记得|别忘|回来告诉|提醒我)/u.test(value)) return 'commitment'
  if (/(准备|计划|打算|明天要|今晚会|下次|会继续|将要|我会|我会在)/u.test(value)) {
    return authority === 'assistant' ? 'commitment' : 'plan'
  }
  if (/(难过|开心|生气|焦虑|累|害怕|失眠|委屈|想你|想念)/u.test(value)) return 'affect'
  if (/(我们|一起|那天|上次|第一次|纪念|发生)/u.test(value)) return 'episode'
  return fallback
}

function evidenceRef(turn, quote) {
  const start = String(turn.text).indexOf(String(quote))
  if (start < 0 || [...String(quote).replace(/[\s\p{P}\p{S}]/gu, '')].length < 2) return null
  return {
    turnId: turn.id,
    start,
    end: start + String(quote).length,
    quote: String(quote),
    quoteHash: sha256(quote),
    speaker: turn.speaker,
    evidenceRole: 'assertion',
  }
}

function anchoredPuppetSource(memory, turns) {
  if (memory.sourceKind !== 'puppet-memory'
    || memory.visibility !== 'evidence-only'
    || memory.epistemicStatus !== 'candidate'
    || memory.migrationStatus !== 'quarantined'
    || memory.migrationReason !== 'legacy-span-speaker-polarity-unverified'
    || memory.speaker !== 'user'
    || !/^behavior\/diary\/\d{4}-\d{2}\.jsonl$/u.test(memory.sourceFile ?? '')) return false
  const quote = String(memory.evidence || '').trim()
  const summary = String(memory.summary || '').trim()
  if (quote.length < 4 || !summary || !quote.startsWith(summary) || !Array.isArray(memory.sourceTurnIds)
    || /[?？]|(?:如果|要是|假如|可能|也许|听说|据说)/u.test(quote)) return false
  return memory.sourceTurnIds.find((id) => {
    const source = turns.get(id)
    return source?.speaker === 'user'
      && source.sourceKind === 'puppet-memory'
      && source.sourceFile === memory.sourceFile
      && source.sessionId === memory.sourceSessionId
      && String(source.text ?? '').includes(quote)
  }) || false
}

function candidateIsRecallable(memory, verifiedLegacy = false) {
  // `recall-block` 只把 visibility 改成 'hidden'，原来这里只比对 'evidence-only'，
  // 于是「已阻断召回」的记忆照样被检索出来。deletionState 与 visibility 任一处标记都算阻断。
  return (memory?.visibility !== 'evidence-only' || verifiedLegacy)
    && memory?.visibility !== 'hidden'
    && !['deleted', 'superseded', 'hidden', 'review'].includes(memory?.status)
    && memory?.deletionState !== 'purged'
    && memory?.deletionState !== 'recall-blocked'
    && (['accepted', 'supported', undefined, null].includes(memory?.epistemicStatus)
      || verifiedLegacy)
}

function localEndOfDay(iso, timeZone = 'UTC', dayOffset = 0) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date).map((part) => [part.type, Number(part.value)]))
  const calendar = new Date(Date.UTC(values.year, values.month - 1, values.day + dayOffset))
  const target = Date.UTC(calendar.getUTCFullYear(), calendar.getUTCMonth(), calendar.getUTCDate(), 23, 59, 59, 999)
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  let guess = target
  for (let index = 0; index < 4; index += 1) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(guess))
      .map((part) => [part.type, Number(part.value)]))
    const localAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, new Date(guess).getUTCMilliseconds())
    const correction = target - localAsUtc
    guess += correction
    if (!correction) break
  }
  return new Date(guess).toISOString()
}

function clamp(value, min = 0, max = 1) {
  return Math.min(max, Math.max(min, Number(value) || 0))
}

function normalize(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

function terms(text) {
  const value = normalize(text)
  const result = new Set()
  for (const token of value.match(/[\p{L}\p{N}_]+/gu) ?? []) {
    if (token.length > 1) result.add(token)
    if (/[\u3400-\u9fff]/u.test(token)) {
      for (const char of token) if (!LEXICAL_STOP_CHARS.has(char)) result.add(char)
      for (let i = 0; i < token.length - 1; i++) result.add(token.slice(i, i + 2))
    }
  }
  return result
}

function isContextTopicTerm(term) {
  return term.length > 1
    && !/^\p{N}+$/u.test(term)
    && ![...term].some((char) => LEXICAL_STOP_CHARS.has(char))
}

function lexicalScore(query, text) {
  const q = terms(query)
  if (!q.size) return 0
  const t = terms(text)
  let hits = 0
  for (const token of q) if (t.has(token)) hits++
  return hits / q.size
}

function puppetQueryAnchors(query) {
  const focused = normalize(query).replace(
    /你还记得|你记得|还记得|记不记得|接着|继续|之前|以前|上次|那次|关于|事情|怎么样|什么|怎样|怎么|哪些|我们|爸爸|今天|刚才|聊吧|(?<=[\p{Script=Han}])(?:吗|呢|吧)(?=[\p{P}\s]|$)/gu,
    ' ',
  )
  return puppetWords(focused)
}

const PUPPET_SEGMENTER = new Intl.Segmenter('zh-Hans', { granularity: 'word' })
const RETRIEVAL_STOP_WORDS = new Set(
  '记得 还记得 记住 爸爸 鱼鱼 小鱼 知鱼 臭鱼 小臭鱼 大肥鱼 沈知鱼 我 你 他 她 它 我们 咱们 这个 那个 这样 那样 怎么 什么 为什么 哪一个 哪些 一下 一点 刚才 刚刚 今天 明天 昨天 现在 时候 事情 东西 觉得 可以 应该 已经 还是 就是 只是 如果 要是 好像 然后 因为 所以 但是 不过 还有 或者 而且 真的 确实 哈哈 哈哈哈 嗯嗯 好的 行吧 嘛 呀 啊 呢 吧 哦 啦 了 的 地 得 着 过 是 在 有 和 跟 给 把 被 让 要 会 能 去 来 说 听 看 想 做 弄 搞 写 改 换 玩 吃 喝 睡 起来 过来 过去 一下 看看 聊聊'.split(' '),
)

function segmentTokens(text) {
  const result = new Set()
  const norm = normalize(text)
  if (!norm) return result
  const isHan = (value) => /^\p{Script=Han}+$/u.test(value)
  const addToken = (token) => {
    if (token && !RETRIEVAL_STOP_WORDS.has(token)) result.add(token)
  }
  let singleRun = []
  const flushRun = () => {
    // 词典外的人名/昵称/宠物名会被切成单字（旺财→旺/财），把连续非停用单字拼回去并补二字组
    if (singleRun.length >= 2) {
      const joined = singleRun.join('')
      if (joined.length <= 4) addToken(joined)
      for (let i = 0; i <= singleRun.length - 2; i += 1) addToken(singleRun[i] + singleRun[i + 1])
    }
    singleRun = []
  }
  for (const { isWordLike, segment } of PUPPET_SEGMENTER.segment(norm)) {
    if (!isWordLike) {
      flushRun()
      continue
    }
    const token = segment.trim()
    if (!token) continue
    const chars = [...token]
    if (chars.length === 1 && isHan(token) && !LEXICAL_STOP_CHARS.has(token) && !RETRIEVAL_STOP_WORDS.has(token)) {
      singleRun.push(token)
      continue
    }
    flushRun()
    if (chars.length >= 2 && /[\p{L}\p{N}]/u.test(token)) {
      addToken(token)
      if (chars.length >= 4 && isHan(token)) {
        for (let i = 0; i <= chars.length - 2; i += 1) addToken(chars.slice(i, i + 2).join(''))
      }
    }
  }
  flushRun()
  return result
}

function buildIdfStats(docs) {
  const docCount = Math.max(1, docs.length)
  const df = new Map()
  for (const tokenSet of docs) {
    for (const token of tokenSet) df.set(token, (df.get(token) || 0) + 1)
  }
  const idf = (token) => Math.log((docCount + 1) / ((df.get(token) || 0) + 1)) + 1
  const rareMaxDf = docCount < 8 ? 2 : Math.max(2, Math.floor(docCount * 0.1))
  const distinctiveMaxDf = docCount < 8 ? Math.max(2, docCount) : Math.max(3, Math.floor(docCount * 0.28))
  return { docCount, df, idf, rareMaxDf, distinctiveMaxDf }
}

function scoreSegmentedMatch(queryTokens, docTokens, stats) {
  if (!queryTokens.size || !docTokens.size) {
    return { idfCoverage: 0, matchedCount: 0, distinctiveHits: 0, hasRareHit: false }
  }
  let queryIdfSum = 0
  let matchedIdfSum = 0
  let matchedCount = 0
  let distinctiveHits = 0
  let hasRareHit = false
  for (const token of queryTokens) {
    const weight = stats.idf(token)
    queryIdfSum += weight
    if (!docTokens.has(token)) continue
    matchedCount += 1
    matchedIdfSum += weight
    const freq = stats.df.get(token) || 1
    if (freq <= stats.distinctiveMaxDf) distinctiveHits += 1
    if (freq <= stats.rareMaxDf) hasRareHit = true
  }
  return {
    idfCoverage: queryIdfSum > 0 ? matchedIdfSum / queryIdfSum : 0,
    matchedCount,
    distinctiveHits,
    hasRareHit,
  }
}

function puppetWords(text) {
  return new Set([...PUPPET_SEGMENTER.segment(normalize(text))]
    .filter(({ isWordLike, segment }) => isWordLike && [...segment].length >= 2 && /\p{L}/u.test(segment))
    .map(({ segment }) => segment))
}

function focalWords(text) {
  return new Set([...puppetQueryAnchors(text)].filter((word) => !FOCAL_STOP_WORDS.has(word)))
}

function overlapCount(left, right) {
  let count = 0
  for (const word of left) if (right.has(word)) count++
  return count
}

function shortContinuation(text) {
  return text.length <= 32 && (CONTINUATION_CUE.test(text) || /再来|继续|老规矩|不改了|不换了/u.test(text))
    && SHORT_CONTINUATION.test(text)
}

function pastMealQuery(text) {
  return MEAL_WORD.test(text) && /上(?:次|回)|那顿|以前|之前|当时|那天|昨(?:天|晚)/u.test(text)
    && (PAST_MEAL.test(text) || (!/喜欢|偏好|习惯/u.test(text)
      && /(?:吃|点)上(?:次|回)|(?:上(?:次|回)|那天|当时).{0,8}(?:吃|点了)|那顿/u.test(text)))
}

function queryTopic(text) {
  const value = String(text || '')
  if (/(回答|答复|顺序|结论|理由|细节|组织|表达|格式|先说|先看)/u.test(value)
    && /(偏好|喜欢|顺序|结论|理由|细节|先说|先看)/u.test(value)) return 'preference:response-format'
  if (/(称呼|叫我|名字)/u.test(value)) return 'preference:address'
  if (/(吃|喝|菜|食物|口味|搭配|颜色|音乐|游戏|四格|盘)/u.test(value)) return 'preference:taste'
  if (/(住在|居住|搬家|地址|城市|来自)/u.test(value)) return 'fact:residence'
  if (/(焦虑|压力|紧张|担心|害怕|恐惧)/u.test(value)) return 'emotion:stress'
  if (/(失眠|睡不着|做梦|疲惫|累)/u.test(value)) return 'emotion:sleep'
  if (/(想你|想念|委屈|孤单|依赖)/u.test(value)) return 'emotion:affection'
  if (/(难过|开心|生气|烦|郁闷|高兴)/u.test(value)) return 'emotion:mood'
  if (/(承诺|答应|要求.*记住|请记得|别忘|周五|约定|提醒|要做|未完成|还没完成)/u.test(value)) return 'commitment'
  if (/(旅行|旅游|出发|回来|去了|到过|景点|海边|机场)/u.test(value)) return 'event:travel'
  if (/(生日|纪念日|第一次|完成|上线|发布|搬迁|毕业)/u.test(value)) return 'event:milestone'
  if (/(争吵|吵架|冲突|误会|道歉|和好)/u.test(value)) return 'event:conflict'
  if (/(吃了|饭菜|早餐|午餐|晚餐|点餐|菜盘)/u.test(value)) return 'event:meal'
  if (/(一起|海边|贝壳|共同|关系|那天|经历|发生)/u.test(value)) return 'relationship'
  return null
}

function stripRetrievalWrapper(text) {
  return String(text || '')
    .replace(/^不要调用记忆工具[，, ]*只依据系统上下文回答[；;，, ]*没有依据就明确说不知道[。.!！]*/u, '')
    .trim()
}

function topicMatches(memory, topic) {
  if (!topic || !memory) return false
  if (memory.factKey === topic || memory.claimKey === topic
    || memory.kind === topic
    || `${memory.kind}:${memory.subcategory || ''}` === topic) return true
  const text = `${memory.summary || ''} ${memory.evidence || ''}`
  if (topic === 'preference:response-format') return memory.kind === 'preference' && /(回答|答复|顺序|结论|理由|细节|组织|表达|格式|先说|先看)/u.test(text)
  if (topic === 'preference:address') return memory.kind === 'preference' && /(称呼|叫我|名字)/u.test(text)
  if (topic === 'preference:taste') return memory.kind === 'preference' && /(吃|喝|菜|食物|口味|搭配|颜色|音乐|游戏|四格|盘)/u.test(text)
  if (topic === 'fact:residence') return memory.kind === 'fact' && /(住在|居住|搬家|地址|城市|来自)/u.test(text)
  if (topic === 'commitment') return memory.kind === 'commitment'
  if (topic === 'relationship') return memory.kind === 'relationship'
  return false
}

function subcategoryFor(kind, text) {
  const value = String(text || '')
  const rules = SUBCATEGORY_RULES[kind] || []
  return rules.find(([, pattern]) => pattern.test(value))?.[0] || 'other'
}

function parseJsonLoose(text) {
  const raw = String(text ?? '').trim()
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/iu)
  const candidate = fenced ? fenced[1].trim() : raw
  try {
    return JSON.parse(candidate)
  } catch {
    const starts = ['{', '['].map((mark) => candidate.indexOf(mark)).filter((index) => index >= 0)
    const start = starts.length ? Math.min(...starts) : -1
    const end = Math.max(candidate.lastIndexOf('}'), candidate.lastIndexOf(']'))
    if (start < 0 || end <= start) throw new Error('模型没有返回可解析的 JSON')
    return JSON.parse(candidate.slice(start, end + 1))
  }
}

function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((block) => {
    if (typeof block === 'string') return block
    return block?.type === 'text' ? String(block.text ?? '') : ''
  }).filter(Boolean).join('\n')
}

function messageText(message) {
  return textOfContent(message?.content)
}

function qqSendMessages(value) {
  let messages = value
  if (typeof messages === 'string') {
    const trimmed = messages.trim()
    if (trimmed.startsWith('[') || trimmed.startsWith('"')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (Array.isArray(parsed)) messages = parsed.map(String)
        else if (typeof parsed === 'string') messages = parsed
      } catch {
        // The bridge treats malformed JSON-looking text as a literal message too.
      }
    }
  }
  return (Array.isArray(messages) ? messages : [messages])
    .map((text) => String(text ?? '').trim())
    .filter(Boolean)
}

function message(id, text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
}

function keyFor(kind, text) {
  if (kind === 'preference') {
    if (/(结论|证据|报告|背景|格式|组织|呈现|先看)/u.test(text)) return 'preference:response-format'
    if (/(称呼|叫我|名字)/u.test(text)) return 'preference:address'
    if (/(喜欢|不喜欢|讨厌).*(吃|喝|食物|颜色|音乐|游戏)/u.test(text)) return 'preference:taste'
  }
  if (kind === 'fact' && /(住在|居住|搬到|搬家|地址|城市|来自)/u.test(text)) return 'fact:residence'
  return `${kind}:${normalize(text)
    .replace(/(我|你|她|他|我们|以后|现在|今天|最近|请|希望|记得|别忘了)/gu, '')
    .replace(/[，。！？、,.!?：:；;]/gu, ' ')
    .trim().slice(0, 100)}`
}

function classify(text, speaker) {
  const value = String(text)
  if (!value.trim() || value.trim().length < 4 || LOW_VALUE.test(value.trim())) return null
  if (speaker === 'user' && MEMORY_META_QUERY.test(value)) return null
  if (/[?？]\s*$/u.test(value) || /^(你还记得|你记得|是什么|是否|能不能|可以吗|为什么|什么时候|哪一个|哪些)/u.test(value.trim())) return null
  if (speaker === 'assistant' && isAssistantAcknowledgement(value)) return null
  if (speaker === 'user'
    && DAILY_EVENT.test(value)
    && !/(请记得|请记住|记得|别忘|答应|承诺|提醒)/u.test(value)) return 'event'
  if (speaker === 'assistant' && /(我会|我答应|下次我|我会把)/u.test(value)) return 'commitment'
  if (speaker === 'assistant') return null
  if (speaker === 'user' && /(答应|承诺|请记得|别忘|下次|要不要提醒|回来告诉|我会|我准备|计划|今晚会|明天要)/u.test(value)) return 'commitment'
  if (/(喜欢|不喜欢|讨厌|偏好|习惯|称呼|叫我|希望你|不要叫)/u.test(value)
    || (/(改了|改成|现在)/u.test(value) && /(结论|证据|报告|背景|格式|称呼|喜欢|偏好)/u.test(value))) return 'preference'
  if (/(难过|开心|生气|焦虑|累|害怕|失眠|委屈|想你|想念)/u.test(value)) return 'emotion'
  if (/(我们|一起|那天|上次|第一次|纪念|发生)/u.test(value)) return 'relationship'
  if (/(昨天|昨晚|刚才|后来|当时|结果|遇到|去了|旅行|旅游|吃了|看了|完成了|结束了|开始了|发生了)/u.test(value)) return 'event'
  if (speaker === 'user' && /(我|我的|我叫|我是|今天|昨天|明天|最近|正在|已经|准备|计划|住在|来自|工作|学习|发生)/u.test(value)) return 'fact'
  return null
}

function isRuntimeInjection(text, speaker, forcedKind = null) {
  // DSH may prepend a large runtime prompt as a user-sourced message. It is
  // context for the current turn, not a user claim, so do not persist it.
  if (speaker !== 'user' || forcedKind) return false
  const value = String(text || '').trim()
  if (value.length < 80) return false
  const header = /^【当前时间】/u.test(value) || /^【当前角色】/u.test(value)
  return header && RUNTIME_INJECTION_MARKERS.some((pattern) => pattern.test(value))
}

function ownerQqMessages(messages) {
  if (!Array.isArray(messages)) return []
  return messages.flatMap((message) => {
    if (message?.isOwner !== true || message.isSelf === true) return []
    const id = message.messageId
    const messageId = (typeof id === 'string' || Number.isSafeInteger(id)) ? String(id).trim() : ''
    const text = typeof message.text === 'string' ? message.text.trim() : ''
    return messageId && text ? [{ messageId, text }] : []
  })
}

function qqWaitResultMessages(message) {
  if (message?.role !== 'tool' || message.isError === true
    || !Array.isArray(message.content) || message.content.length !== 1) return []
  const [part] = message.content
  if (part?.type !== 'text' || typeof part.text !== 'string') return []
  try {
    const result = JSON.parse(part.text)
    return result?.ok === true ? ownerQqMessages(result.newMessages) : []
  } catch {
    return []
  }
}

function runtimeSnapshotMessages(text, speaker = 'user') {
  if (!isRuntimeInjection(text, speaker)) return null
  const value = String(text || '')
  const marker = '【本次消息快照】'
  const markerIndex = value.indexOf(marker)
  if (markerIndex < 0) return []
  const start = value.indexOf('{', markerIndex + marker.length)
  if (start < 0) return []

  let depth = 0
  let quoted = false
  let escaped = false
  let end = -1
  for (let index = start; index < value.length; index += 1) {
    const char = value[index]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
      continue
    }
    if (char === '"') quoted = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        end = index + 1
        break
      }
    }
  }
  if (end < 0) return []

  try {
    return ownerQqMessages(JSON.parse(value.slice(start, end))?.messages)
  } catch {
    return []
  }
}

function isAssistantAcknowledgement(text) {
  const value = String(text || '').trim()
  return /(?:好的?[，, ]*)?(?:收到|明白|了解|我)?(?:已经|已)?(?:记住了|记下了|记录好了|存好了)/u.test(value)
    || /^(?:好的?[，, ]*)?(?:我会|以后我会|我将会|我会照着)(?:按|按照|照着).*(?:回答|记|执行)/u.test(value)
    || /^(?:这条|这个)(?:偏好|约定|记忆).*(?:记住|记录|存下)/u.test(value)
    || /(?:以后|默认)(?:我)?(?:按|会按|照着).*(?:回答|顺序|结论|理由|细节)/u.test(value)
    || /(?:自动检索到|自动注入.*记忆|本会话.*记忆|当前.*上下文.*记忆|根据.*上下文.*记忆|系统上下文里.*记忆|这条记录|我没有调用.*记忆工具)/u.test(value)
}

function recordType(kind) {
  return kind === 'commitment' ? 'commitment' : ['relationship', 'emotion', 'event'].includes(kind) ? 'event' : 'entity'
}

function subjectType(kind) {
  if (kind === 'relationship') return 'relationship'
  if (kind === 'emotion') return 'person-state'
  if (kind === 'commitment') return 'agreement'
  return 'person'
}

function importance(kind, text) {
  let value = kind === 'commitment' || kind === 'relationship' ? 0.85 : 0.55
  if (/(重要|一直|永远|最|第一次|答应|不能忘)/u.test(text)) value += 0.1
  if (text.length > 80) value += 0.05
  return clamp(value)
}

function isDailyMemory(kind, text) {
  return kind === 'event' && DAILY_EVENT.test(String(text))
}

function dailyExpiresAt(occurredAt) {
  const value = new Date(occurredAt)
  if (Number.isNaN(value.getTime())) return null
  value.setUTCDate(value.getUTCDate() + DAILY_MEMORY_RETENTION_DAYS)
  return value.toISOString()
}

function shouldPromoteDaily(memory, candidate) {
  if (memory.retentionClass !== 'daily') return false
  if (candidate.retentionClass !== 'daily') return true
  const sessions = new Set([
    ...(memory.supportSessionIds || []),
    memory.sourceSessionId,
    candidate.sourceSessionId,
  ].filter(Boolean))
  const dates = new Set([
    ...(memory.supportDates || []),
    dayKey(memory.occurredAt),
    dayKey(candidate.occurredAt),
  ].filter(Boolean))
  return sessions.size >= 2 || (dates.size >= 2 && Number(memory.reinforcementCount || 0) >= 2)
}

function halfLifeHours(memory) {
  if (memory.retentionClass === 'daily') return DAILY_MEMORY_HALF_LIFE_HOURS
  if (memory.kind === 'event' && memory.subcategory === 'milestone') return MILESTONE_HALF_LIFE_HOURS
  return HALF_LIFE_HOURS[memory.kind] ?? HALF_LIFE_HOURS.fact
}

function strength(memory, at) {
  const seen = new Date(memory.lastReinforcedAt || memory.lastSupportedAt || memory.lastSeenAt || memory.occurredAt).getTime()
  const ageHours = Math.max(0, (new Date(at).getTime() - seen) / 3600000)
  const base = clamp(memory.strength ?? memory.importance, 0.05, 1)
  const confirmedRecalls = Number(memory.confirmedRecallCount ?? memory.recallCount ?? 0)
  const rehearsals = confirmedRecalls + Number(memory.reinforcementCount || 0)
  const boost = Math.min(0.35, Math.log2(rehearsals + 1) * 0.08)
  const halfLife = halfLifeHours(memory)
  return clamp((base + boost) * Math.pow(0.5, ageHours / halfLife))
}

function freshness(memory, at) {
  const seen = new Date(memory.lastReinforcedAt || memory.lastSupportedAt || memory.lastSeenAt || memory.occurredAt || memory.recordedAt).getTime()
  const ageHours = Math.max(0, (new Date(at).getTime() - seen) / 3600000)
  const halfLife = halfLifeHours(memory)
  return clamp(Math.pow(0.5, ageHours / halfLife), 0.02, 1)
}

function dayKey(value) {
  return new Date(value).toISOString().slice(0, 10)
}

function normalizeMemoryRow(row) {
  const recordedAt = row.recordedAt || row.createdAt || row.occurredAt || now()
  return {
    ...row,
    subcategory: row.subcategory || subcategoryFor(row.kind, `${row.summary || ''} ${row.evidence || ''}`),
    retentionClass: row.retentionClass || 'durable',
    dailyExpiresAt: row.dailyExpiresAt || null,
    promotionScore: Number(row.promotionScore ?? (row.retentionClass === 'daily' ? 0.25 : 1)),
    promotionState: row.promotionState || (row.retentionClass === 'daily' ? 'watching' : 'durable'),
    supportSessionIds: [...new Set([
      ...(Array.isArray(row.supportSessionIds) ? row.supportSessionIds : []),
      row.sourceSessionId,
    ].filter(Boolean))],
    supportDates: [...new Set([
      ...(Array.isArray(row.supportDates) ? row.supportDates : []),
      row.occurredAt ? dayKey(row.occurredAt) : null,
    ].filter(Boolean))],
    occurredAt: row.occurredAt || recordedAt,
    recordedAt,
    lastSeenAt: row.lastSeenAt || row.occurredAt || recordedAt,
    lastSupportedAt: row.lastSupportedAt || row.lastSeenAt || row.occurredAt || recordedAt,
    lastReinforcedAt: row.lastReinforcedAt || null,
    lastRecalledAt: row.lastRecalledAt || null,
    recallCount: Number(row.recallCount || 0),
    confirmedRecallCount: Number(row.confirmedRecallCount ?? row.recallCount ?? 0),
    reinforcementCount: Number(row.reinforcementCount || 0),
  }
}

function normalizeTurnRow(row) {
  const occurredAt = row.occurredAt || row.createdAt || row.recordedAt || now()
  const recordedAt = row.recordedAt || row.createdAt || occurredAt
  return {
    ...row,
    occurredAt,
    recordedAt,
    createdAt: row.createdAt || occurredAt,
  }
}

class MemoryEngine {
  constructor(root, maxRecall = 6, options = {}) {
    this.root = resolve(root)
    this.maxRecall = maxRecall
    this.dailyWriteBudget = Number(options.dailyWriteBudget ?? DEFAULT_DAILY_WRITE_BUDGET)
    this.semanticThreshold = Number(options.semanticThreshold ?? DEFAULT_SEMANTIC_THRESHOLD)
    this.timezone = options.timezone || 'UTC'
    this.llm = options.llm ?? null
    this.followLlm = options.followLlm ?? options.llm ?? null
    this.llmConfig = { mode: 'follow', baseUrl: '', apiKey: '', model: '' }
    this.llmEveryTurns = Math.max(1, Number(options.llmEveryTurns ?? 8))
    this.llmDailyOnly = Boolean(options.llmDailyOnly)
    this.autoSessionHandoff = Boolean(options.autoSessionHandoff)
    this.enablePinnedCore = Boolean(options.enablePinnedCore)
    this.dailyNotePath = options.dailyNotePath ? resolve(options.dailyNotePath) : ''
    this.dailyNotesArchiveDir = options.dailyNotesArchiveDir ? resolve(options.dailyNotesArchiveDir) : ''
    const rawConsolidationMode = String(options.sessionConsolidation ?? '').trim().toLowerCase()
    this.sessionConsolidation = ['off', 'fallback', 'on'].includes(rawConsolidationMode)
      ? rawConsolidationMode
      : (this.dailyNotePath ? 'fallback' : 'on')
    this.dailyNoteAutoArchive = options.dailyNoteAutoArchive !== false
    this.enableDailyNoteAppendTool = Boolean(options.enableDailyNoteAppendTool)
    const rawAutoDraftMode = String(options.dailyNoteAutoDraftMode ?? '').trim().toLowerCase()
    this.dailyNoteAutoDraftMode = ['off', 'shadow', 'live'].includes(rawAutoDraftMode)
      ? rawAutoDraftMode
      : (this.dailyNotesArchiveDir ? 'shadow' : 'off')
    this.dailyNoteAutoDraftMinTurns = Math.max(1, Number(options.dailyNoteAutoDraftMinTurns ?? 6))
    this.dailyNoteAutoDraftMaxBackfillDays = Math.max(1, Math.min(7, Number(options.dailyNoteAutoDraftMaxBackfillDays ?? 3)))
    this.dailyNoteReminderMinTurns = Math.max(1, Number(options.dailyNoteReminderMinTurns ?? 6))
    this.dailyNoteReminderCooldownMs = Math.max(0, Number(options.dailyNoteReminderCooldownMs ?? 2 * 3600 * 1000))
    this.dailyNoteMaxInjectChars = Math.max(200, Number(options.dailyNoteMaxInjectChars ?? 900))
    this.dailyNoteHandoffDays = Math.max(1, Number(options.dailyNoteHandoffDays ?? 3))
    this.dailyNoteHandoffMaxChars = Math.max(1000, Number(options.dailyNoteHandoffMaxChars ?? 12_000))
    this.dailyNotesState = {
      lastReminderAt: null,
      processedArchives: {},
      pendingReminderCheck: null,
      archivedSourceMtimes: {},
      autoDraftedDates: {},
    }
    this.dailyNotesCache = {
      activeText: '',
      activeMtimeMs: 0,
      archiveText: '',
      archiveFile: '',
      archiveCount: 0,
      archiveEntries: [],
      cacheSignature: '',
      renderedBlock: '',
    }
    this.archiveScanInFlight = null
    this.autoArchiveInFlight = null
    this.autoDraftInFlight = null
    this.dailyNotesLastError = ''
    this.modelCost = {
      inputPerMillion: Number(options.modelCost?.inputPerMillion || 0),
      outputPerMillion: Number(options.modelCost?.outputPerMillion || 0),
    }
    this.pricingModel = options.pricingModel || options.llmModel || 'deepseek-flash'
    this.pricingPeak = options.pricingPeriod === 'peak' || options.pricingPeak === true
    this.sessions = new Map()
    this.turns = []
    this.memories = new Map()
    this.events = []
    this.seenSources = new Set()
    this.jsonWrites = new Map()
    this.seenUsageSources = new Set()
    this.consolidationCursors = {}
    this.purgedTurnIds = new Set()
    this.metricsRows = []
    this.usage = {
      modelCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      estimatedCostCny: 0,
    }
    this.llmStats = {
      calls: 0,
      jsonErrors: 0,
      evidenceRejected: 0,
      estimatedCostUsd: 0,
      estimatedCostCny: 0,
    }
  }

  async init() {
    await mkdir(this.root, { recursive: true })
    for (const row of await this.readJsonl('sessions.jsonl')) this.sessions.set(row.id, row)
    this.turns = (await this.readJsonl('turns.jsonl')).map(normalizeTurnRow)
    for (const row of this.turns) if (row.sourceKey) this.seenSources.add(row.sourceKey)
    try {
      const value = JSON.parse(await readFile(join(this.root, 'memories.json'), 'utf8'))
      for (const row of Array.isArray(value) ? value : []) {
        const normalized = normalizeMemoryRow(row)
        this.memories.set(normalized.id, normalized)
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    this.events = await this.readJsonl('events.jsonl')
    try {
      this.consolidationCursors = JSON.parse(await readFile(join(this.root, 'consolidation-cursors.json'), 'utf8'))
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    try {
      this.purgedTurnIds = new Set(JSON.parse(await readFile(join(this.root, 'purged-turn-ids.json'), 'utf8')))
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    try {
      const savedLlm = JSON.parse(await readFile(join(this.root, 'llm-config.json'), 'utf8'))
      if (savedLlm && typeof savedLlm === 'object') {
        this.llmConfig = {
          mode: savedLlm.mode === 'custom' ? 'custom' : 'follow',
          baseUrl: String(savedLlm.baseUrl || '').trim(),
          apiKey: String(savedLlm.apiKey || '').trim(),
          model: String(savedLlm.model || '').trim(),
        }
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    try {
      const savedNotesState = JSON.parse(await readFile(join(this.root, 'daily-notes-state.json'), 'utf8'))
      if (savedNotesState && typeof savedNotesState === 'object') {
        this.dailyNotesState = {
          lastReminderAt: savedNotesState.lastReminderAt || null,
          processedArchives: savedNotesState.processedArchives && typeof savedNotesState.processedArchives === 'object'
            ? savedNotesState.processedArchives
            : {},
          pendingReminderCheck: savedNotesState.pendingReminderCheck && typeof savedNotesState.pendingReminderCheck === 'object'
            ? savedNotesState.pendingReminderCheck
            : null,
          archivedSourceMtimes: savedNotesState.archivedSourceMtimes && typeof savedNotesState.archivedSourceMtimes === 'object'
            ? savedNotesState.archivedSourceMtimes
            : {},
          autoDraftedDates: savedNotesState.autoDraftedDates && typeof savedNotesState.autoDraftedDates === 'object'
            ? savedNotesState.autoDraftedDates
            : {},
        }
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    this.metricsRows = await this.readJsonl('metrics.jsonl')
    for (const row of this.metricsRows) {
      if (row.kind !== 'model-call') continue
      if (row.sourceKey) this.seenUsageSources.add(row.sourceKey)
      this.usage.modelCalls += 1
      this.usage.inputTokens += Number(row.inputTokens || 0)
      this.usage.outputTokens += Number(row.outputTokens || 0)
      this.usage.cacheReadTokens += Number(row.cacheReadTokens || 0)
      this.usage.cacheWriteTokens += Number(row.cacheWriteTokens || 0)
      this.usage.totalTokens += Number(row.totalTokens || 0)
      this.usage.estimatedCostUsd += Number(row.estimatedCostUsd || 0)
      this.usage.estimatedCostCny += Number(row.estimatedCostCny || 0)
      if (row.purpose) {
        this.llmStats.calls += 1
        this.llmStats.jsonErrors += Number(row.jsonErrors || 0)
        this.llmStats.evidenceRejected += Number(row.evidenceRejected || 0)
        this.llmStats.estimatedCostUsd += Number(row.estimatedCostUsd || 0)
        this.llmStats.estimatedCostCny += Number(row.estimatedCostCny || 0)
      }
    }
    return this
  }

  getLlmConfigPublic() {
    const cfg = this.llmConfig || { mode: 'follow', baseUrl: '', apiKey: '', model: '' }
    const key = String(cfg.apiKey || '')
    const masked = key.length > 8 ? `${key.slice(0, 4)}…${key.slice(-4)}` : key ? '已配置' : ''
    return {
      mode: cfg.mode === 'custom' ? 'custom' : 'follow',
      baseUrl: String(cfg.baseUrl || ''),
      model: String(cfg.model || ''),
      hasApiKey: Boolean(key),
      apiKeyMasked: masked,
    }
  }

  async saveLlmConfig(patch = {}) {
    const prev = this.llmConfig || { mode: 'follow', baseUrl: '', apiKey: '', model: '' }
    const mode = patch.mode === 'custom' ? 'custom' : 'follow'
    const baseUrl = patch.baseUrl !== undefined ? String(patch.baseUrl || '').trim() : prev.baseUrl
    const model = patch.model !== undefined ? String(patch.model || '').trim() : prev.model
    const rawKey = patch.apiKey !== undefined ? String(patch.apiKey || '').trim() : ''
    const apiKey = patch.clearApiKey === true ? '' : (rawKey || prev.apiKey)
    if (mode === 'custom' && (!baseUrl || !model || !apiKey)) {
      throw new Error('自定义模型必须填写接口地址、模型名称和 API Key')
    }
    this.llmConfig = { mode, baseUrl, apiKey, model }
    await mkdir(this.root, { recursive: true })
    const filePath = join(this.root, 'llm-config.json')
    await writeFile(filePath, `${JSON.stringify(this.llmConfig, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    return this.getLlmConfigPublic()
  }

  async testLlmConfig(override = {}) {
    const prev = this.llmConfig || { mode: 'follow', baseUrl: '', apiKey: '', model: '' }
    const mode = override.mode === 'custom' ? 'custom' : (override.mode === 'follow' ? 'follow' : prev.mode)
    const started = Date.now()
    try {
      let adapter = null
      if (mode === 'custom') {
        const baseUrl = String(override.baseUrl ?? prev.baseUrl ?? '').trim()
        const model = String(override.model ?? prev.model ?? '').trim()
        const apiKey = String(override.apiKey || '').trim() || prev.apiKey
        if (!baseUrl || !model || !apiKey) {
          return { ok: false, mode, error: '请先填写完整的接口地址、模型名称和 API Key' }
        }
        adapter = createOpenAiCompatibleLlmAdapter({ baseUrl, apiKey, model })
      } else {
        adapter = this.followLlm || this.llm
        if (!adapter) return { ok: false, mode, error: '当前宿主未提供默认模型通道' }
      }
      const res = await adapter.chatJson([
        { role: 'user', content: '只回复JSON：{"ok":true}' },
      ], { temperature: 0, maxTokens: 60, reasoningEffort: 'off' })
      return {
        ok: true,
        mode,
        model: res.model || null,
        latencyMs: Date.now() - started,
      }
    } catch (error) {
      return {
        ok: false,
        mode,
        latencyMs: Date.now() - started,
        error: String(error?.message || error).slice(0, 240),
      }
    }
  }

  async readJsonl(file) {
    try {
      const value = await readFile(join(this.root, file), 'utf8')
      return value.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
    } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
  }

  async append(file, value) {
    await mkdir(dirname(join(this.root, file)), { recursive: true })
    await appendFile(join(this.root, file), `${JSON.stringify(value)}\n`, 'utf8')
  }

  async recordUsage(usage, sourceKey) {
    if (!usage || typeof usage !== 'object' || (sourceKey && this.seenUsageSources.has(sourceKey))) return
    const row = {
      at: now(),
      kind: 'model-call',
      inputTokens: Number(usage.inputTokens ?? usage.prompt_tokens ?? usage.promptTokens ?? 0),
      outputTokens: Number(usage.outputTokens ?? usage.completion_tokens ?? usage.completionTokens ?? 0),
      cacheReadTokens: Number(usage.cacheReadTokens ?? usage.prompt_cache_hit_tokens ?? 0),
      cacheWriteTokens: Number(usage.cacheWriteTokens ?? 0),
      totalTokens: Number(usage.totalTokens ?? usage.total_tokens ?? 0),
      model: usage.model ?? this.pricingModel,
      sourceKey,
    }
    row.estimatedCostUsd = this.estimateCost(row)
    row.estimatedCostCny = this.estimateDeepSeekCost(row).totalCny
    this.metricsRows.push(row)
    this.usage.modelCalls += 1
    this.usage.inputTokens += row.inputTokens
    this.usage.outputTokens += row.outputTokens
    this.usage.cacheReadTokens += row.cacheReadTokens
    this.usage.cacheWriteTokens += row.cacheWriteTokens
    this.usage.totalTokens += row.totalTokens
    this.usage.estimatedCostUsd += row.estimatedCostUsd
    this.usage.estimatedCostCny += row.estimatedCostCny
    if (sourceKey) this.seenUsageSources.add(sourceKey)
    await this.append('metrics.jsonl', row)
  }

  async recordModelMetric(metric) {
    const row = {
      at: now(),
      kind: 'model-call',
      inputTokens: Number(metric.inputTokens ?? metric.promptTokens ?? metric.prompt_tokens ?? 0),
      outputTokens: Number(metric.outputTokens ?? metric.completionTokens ?? metric.completion_tokens ?? 0),
      cacheReadTokens: Number(metric.cacheReadTokens ?? 0),
      cacheWriteTokens: Number(metric.cacheWriteTokens ?? 0),
      totalTokens: Number(metric.totalTokens ?? metric.total_tokens ?? 0),
      model: metric.model ?? null,
      purpose: metric.purpose ?? null,
      jsonErrors: Number(metric.jsonErrors || 0),
      evidenceRejected: Number(metric.evidenceRejected || 0),
      estimatedCostUsd: Number(metric.estimatedCostUsd ?? 0),
      sessionId: metric.sessionId ?? null,
    }
    row.estimatedCostCny = Number(metric.estimatedCostCny ?? this.estimateDeepSeekCost(row).totalCny)
    this.metricsRows.push(row)
    this.usage.modelCalls += 1
    this.usage.inputTokens += row.inputTokens
    this.usage.outputTokens += row.outputTokens
    this.usage.cacheReadTokens += row.cacheReadTokens
    this.usage.cacheWriteTokens += row.cacheWriteTokens
    this.usage.totalTokens += row.totalTokens
    this.usage.estimatedCostUsd += row.estimatedCostUsd
    this.usage.estimatedCostCny += row.estimatedCostCny
    this.llmStats.calls += 1
    this.llmStats.jsonErrors += row.jsonErrors
    this.llmStats.evidenceRejected += row.evidenceRejected
    this.llmStats.estimatedCostUsd += row.estimatedCostUsd
    this.llmStats.estimatedCostCny += row.estimatedCostCny
    await this.append('metrics.jsonl', row)
    return row
  }

  estimateCost(usage) {
    const providerCost = Number(usage?.costUsd ?? usage?.cost_usd ?? usage?.cost)
    if (Number.isFinite(providerCost) && providerCost > 0) return providerCost
    const input = Number(usage?.inputTokens ?? usage?.prompt_tokens ?? usage?.promptTokens ?? 0)
    const output = Number(usage?.outputTokens ?? usage?.completion_tokens ?? usage?.completionTokens ?? 0)
    return (input * this.modelCost.inputPerMillion + output * this.modelCost.outputPerMillion) / 1_000_000
  }

  estimateDeepSeekCost(usage, model = null) {
    return calculateDeepSeekCost({
      model: model || usage?.model || this.pricingModel,
      inputTokens: usage?.inputTokens ?? usage?.prompt_tokens ?? usage?.promptTokens ?? 0,
      outputTokens: usage?.outputTokens ?? usage?.completion_tokens ?? usage?.completionTokens ?? 0,
      cacheReadTokens: usage?.cacheReadTokens ?? usage?.prompt_cache_hit_tokens ?? 0,
      peak: this.pricingPeak,
    })
  }

  async writeJson(file, value) {
    const target = join(this.root, file)
    const text = `${JSON.stringify(value, null, 2)}\n`
    const previous = this.jsonWrites.get(file)
    const pending = (previous?.catch(() => {}) ?? Promise.resolve()).then(async () => {
      const temp = `${target}.${process.pid}.${randomUUID()}.tmp`
      await writeFile(temp, text, 'utf8')
      await rename(temp, target)
    })
    this.jsonWrites.set(file, pending)
    try {
      await pending
    } finally {
      if (this.jsonWrites.get(file) === pending) this.jsonWrites.delete(file)
    }
  }

  async session(sessionId, parentSessionId = null) {
    let session = this.sessions.get(sessionId)
    if (!session) {
      session = {
        id: sessionId,
        parentSessionId,
        createdAt: now(),
        lastTurnAt: null,
        turnCount: 0,
      }
      this.sessions.set(sessionId, session)
      await this.append('sessions.jsonl', session)
    }
    return session
  }

  async ingest({
    sessionId,
    parentSessionId = null,
    speaker,
    text,
    sourceKey,
    sourceKind = 'dsh-event',
    occurredAt = now(),
    historicalTimeBasis,
    writePriority = null,
    forcedKind = null,
    writeMode = 'manual',
  }) {
    const value = String(text ?? '').trim()
    if (!value || (sourceKey && this.seenSources.has(sourceKey))) return { stored: false, reason: 'duplicate-or-empty' }
    if (!['user', 'assistant', 'system', 'external'].includes(speaker)) {
      throw new Error(`invalid turn speaker: ${speaker}`)
    }
    if (isRuntimeInjection(value, speaker, forcedKind)) {
      const event = {
        at: now(),
        type: 'write-filtered',
        reason: 'internal-runtime-injection',
        sessionId,
        sourceKey: sourceKey ?? null,
        textHash: sha256(value),
        textLength: value.length,
      }
      this.events.push(event)
      if (sourceKey) this.seenSources.add(sourceKey)
      await this.append('events.jsonl', event)
      return { stored: false, filtered: true, reason: 'internal-runtime-injection' }
    }
    await this.session(sessionId, parentSessionId)
    if (sourceKey && this.seenSources.has(sourceKey)) return { stored: false, reason: 'duplicate-or-empty' }
    const turn = {
      id: `turn_${randomUUID().replaceAll('-', '')}`,
      sessionId,
      speaker,
      text: value,
      sourceKey: sourceKey ?? null,
      sourceKind,
      contentHash: sha256(value),
      occurredAt,
      ...(historicalTimeBasis ? { historicalTimeBasis } : {}),
      recordedAt: now(),
    }
    if (sourceKey) this.seenSources.add(sourceKey)
    try {
      await this.append('turns.jsonl', turn)
    } catch (error) {
      if (sourceKey) this.seenSources.delete(sourceKey)
      throw error
    }
    this.turns.push(turn)
    if (writeMode === 'context-only') return { stored: true, candidate: null, turn }
    if (writeMode === 'auto') {
      if (this.llm && this.llmDailyOnly) {
        return { stored: true, candidate: null, turn }
      }
      if (!(await this.shouldRunSessionConsolidation())) {
        return { stored: true, candidate: null, turn }
      }
    }
    const kind = ['fact', 'preference', 'relationship', 'emotion', 'commitment', 'event'].includes(forcedKind)
      ? forcedKind
      : classify(value, speaker)
    if (!kind) return { stored: true, candidate: null, turn }
    const automatic = writeMode === 'auto'
    const explicitRemember = Boolean(forcedKind) && !automatic
    const daily = automatic || (!explicitRemember && isDailyMemory(kind, value))
    const score = importance(kind, value)
    const candidate = {
      id: `memory_${randomUUID().replaceAll('-', '')}`,
      kind,
      subcategory: subcategoryFor(kind, value),
      recordType: recordType(kind),
      subjectType: subjectType(kind),
      subject: speaker,
      speaker,
      summary: value.slice(0, 240),
      evidence: value.slice(0, 500),
      sourceTurnIds: [turn.id],
      sourceSessionId: sessionId,
      sourceKind: 'dsh-event',
      sandboxOwned: true,
      occurredAt,
      ...(historicalTimeBasis ? { historicalTimeBasis } : {}),
      recordedAt: now(),
      lastSeenAt: occurredAt,
      lastSupportedAt: turn.recordedAt,
      lastReinforcedAt: null,
      lastRecalledAt: null,
      importance: score,
      strength: score,
      retentionClass: daily ? 'daily' : 'durable',
      dailyExpiresAt: daily ? dailyExpiresAt(occurredAt) : null,
      promotionScore: daily ? 0.25 : 1,
      promotionState: daily ? 'watching' : 'durable',
      supportSessionIds: [sessionId],
      supportDates: [dayKey(occurredAt)],
      recallCount: 0,
      confirmedRecallCount: 0,
      reinforcementCount: 0,
      freshness: 1,
      status: kind === 'commitment' ? 'open' : 'active',
      dueAt: kind === 'commitment' && /今晚/u.test(value)
        ? localEndOfDay(occurredAt, this.timezone)
        : kind === 'commitment' && /后天/u.test(value)
          ? localEndOfDay(occurredAt, this.timezone, 2)
          : kind === 'commitment' && /明天/u.test(value)
            ? localEndOfDay(occurredAt, this.timezone, 1)
            : null,
      factKey: keyFor(kind, value),
      source: sourceKey ?? turn.id,
      writePolicy: 'local-signal',
      writeMode: automatic ? 'auto' : 'manual',
      writePriority: writePriority || (automatic ? 'normal' : (['commitment', 'relationship'].includes(kind) ? 'priority' : 'normal')),
    }
    const semantic = semanticState(value)
    const ref = evidenceRef(turn, value)
    const authority = turn.speaker === 'user' ? 'user' : turn.speaker === 'assistant' ? 'assistant' : 'external'
    candidate.claimType = claimTypeFor(value, kind, authority)
    candidate.authority = authority
    candidate.polarity = semantic.polarity
    candidate.modality = semantic.modality
    candidate.epistemicStatus = authority === 'user'
      && ref
      && (explicitRemember
        ? !['question', 'wish', 'reported'].includes(semantic.modality)
        : semantic.polarity === 'affirmed'
          && ['assertion', 'promise'].includes(semantic.modality))
      ? 'accepted'
      : semantic.epistemicStatus
    candidate.visibility = candidate.epistemicStatus === 'accepted'
      || (authority === 'assistant' && candidate.claimType === 'commitment' && ['promise', 'plan'].includes(semantic.modality))
      ? 'recallable'
      : 'evidence-only'
    candidate.deletionState = 'live'
    candidate.claimKey = candidate.factKey
    candidate.evidenceRefs = ref ? [ref] : []
    const memory = await this.remember(candidate)
    return {
      stored: true,
      candidate: memory ? candidate : { ...candidate, writeStatus: 'suppressed' },
      memory,
      suppressed: !memory,
      turn,
    }
  }

  async remember(candidate) {
    const priority = candidate.writePriority
      || (['commitment', 'relationship'].includes(candidate.kind) ? 'priority' : 'normal')
    candidate.writePriority = priority
    if (candidate.status === 'review') return this.saveMemory(candidate, 'candidate-review')
    const existing = [...this.memories.values()]
      .filter((row) => !['superseded', 'deleted'].includes(row.status)
        && (candidate.writeMode !== 'auto' || row.retentionClass === 'daily')
        && (row.kind === candidate.kind
          || (row.factKey && candidate.factKey && row.factKey === candidate.factKey))
        && row.speaker === candidate.speaker
        && ((row.factKey && candidate.factKey && row.factKey === candidate.factKey)
          || Math.max(lexicalScore(row.summary, candidate.summary), lexicalScore(candidate.summary, row.summary)) >= (['event', 'relationship'].includes(candidate.kind) ? 0.72 : 0.45)))
      .sort((a, b) => String(b.lastSeenAt).localeCompare(String(a.lastSeenAt)))[0]
    if (existing) {
      if (normalize(existing.summary) === normalize(candidate.summary)) {
        const sourceTurnIds = new Set(existing.sourceTurnIds || [])
        const newEvidence = (candidate.sourceTurnIds || []).some((turnId) => !sourceTurnIds.has(turnId))
        existing.lastSeenAt = candidate.lastSeenAt
        existing.freshness = 1
        existing.evidence = candidate.evidence
        existing.sourceTurnIds = [...new Set([...(existing.sourceTurnIds || []), ...(candidate.sourceTurnIds || [])])]
        if (newEvidence) {
          existing.reinforcementCount = Number(existing.reinforcementCount || 0) + 1
          existing.supportSessionIds = [...new Set([
            ...(existing.supportSessionIds || []),
            existing.sourceSessionId,
            candidate.sourceSessionId,
          ].filter(Boolean))]
          existing.supportDates = [...new Set([
            ...(existing.supportDates || []),
            dayKey(existing.occurredAt),
            dayKey(candidate.occurredAt),
          ].filter(Boolean))]
          if (existing.retentionClass === 'daily') {
            existing.promotionScore = clamp(
              Number(existing.promotionScore || 0.25)
                + (existing.supportSessionIds.length > 1 ? 0.4 : 0.2),
            )
          }
        }
        if (candidate.writeMode !== 'auto' && newEvidence && shouldPromoteDaily(existing, candidate)) {
          existing.retentionClass = 'durable'
          existing.dailyExpiresAt = null
          existing.promotionState = 'promoted'
          existing.promotedAt = now()
          existing.promotionReason = candidate.retentionClass === 'daily'
            ? 'cross-session-or-cross-day-rehearsal'
            : 'later-durable-evidence'
          existing.importance = Math.max(Number(existing.importance || 0), 0.72)
          existing.strength = Math.max(Number(existing.strength || 0), existing.importance)
          await this.saveMemory(existing, 'promote', { reason: existing.promotionReason })
          return existing
        }
        existing.recordedAt = existing.recordedAt || now()
        await this.saveMemory(existing, 'refresh', { source: candidate.source ?? null })
        return existing
      }
      if (priority === 'normal' && existing.writePriority === 'priority') {
        const event = {
          at: now(),
          type: 'write-suppressed',
          memoryId: candidate.id,
          kind: candidate.kind,
          reason: 'priority-memory-protected',
          protectedMemoryId: existing.id,
        }
        this.events.push(event)
        await this.append('events.jsonl', event)
        // Keep an auditable, non-recallable copy so a low-frequency model
        // candidate cannot silently disappear when a user-priority claim wins.
        candidate.status = 'review'
        candidate.visibility = 'evidence-only'
        candidate.epistemicStatus = 'candidate'
        await this.saveMemory(candidate, 'candidate-review', {
          protectedMemoryId: existing.id,
          reason: 'priority-memory-protected',
        })
        return existing
      }
      existing.status = 'superseded'
      await this.saveMemory(existing, 'supersede')
      candidate.supersedes = existing.id
    }
    if (priority === 'normal' && this.dailyWriteBudget >= 0) {
      const date = dayKey(candidate.recordedAt || now())
      const writes = this.events.filter((event) => (
        event.type === 'create'
        && event.priority === 'normal'
        && dayKey(event.at) === date
      )).length
      if (writes >= this.dailyWriteBudget) {
        const event = {
          at: now(),
          type: 'write-suppressed',
          memoryId: candidate.id,
          kind: candidate.kind,
          reason: 'daily-soft-budget',
          budget: this.dailyWriteBudget,
          date,
        }
        this.events.push(event)
        await this.append('events.jsonl', event)
        return null
      }
    }
    candidate.writePriority = priority
    return this.saveMemory(candidate, 'create')
  }

  async saveMemory(memory, type, extra = {}) {
    this.memories.set(memory.id, memory)
    await this.writeJson('memories.json', [...this.memories.values()])
    const event = {
      at: now(),
      type,
      memoryId: memory.id,
      priority: memory.writePriority ?? null,
      ...extra,
    }
    this.events.push(event)
    await this.append('events.jsonl', event)
    return memory
  }

  async retrieve(query, sessionId = null, { logQuery = null, mode = 'tool', reference = null, skip = false } = {}) {
    const started = Date.now()
    const value = stripRetrievalWrapper(query)
    const direct = stripRetrievalWrapper(logQuery ?? query)
    const commitmentIntent = /(承诺|答应|要求.*记住|别忘|未完成|还没完成)/u.test(direct)
    const relationshipIntent = /(我们|共同|关系|那次|上次发生|修复)/u.test(direct)
    const historic = SEMANTIC_HISTORY_QUERY.test(direct) || /上回/u.test(direct)
    const mealHistory = pastMealQuery(direct)
    const topic = queryTopic(direct) || (commitmentIntent ? 'commitment' : relationshipIntent ? 'relationship' : null)
    const at = now()
    const legacyTurns = new Map(this.turns
      .filter((turn) => turn.sourceKind === 'puppet-memory' && !this.purgedTurnIds.has(turn.id))
      .map((turn) => [turn.id, turn]))
    const legacyAnchors = reference?.words ?? puppetQueryAnchors(direct)
    const directWords = focalWords(direct)
    const querySegTokens = segmentTokens(direct)
    const eligibleRows = (skip ? [] : [...this.memories.values()]).filter((row) => {
      const legacy = anchoredPuppetSource(row, legacyTurns)
      if (!candidateIsRecallable(row, legacy)) return false
      if (row.retentionClass === 'daily'
        && row.dailyExpiresAt
        && new Date(row.dailyExpiresAt).getTime() <= new Date(at).getTime()) return false
      return true
    })
    const docTokenMap = new Map(
      eligibleRows.map((row) => [row.id, segmentTokens(`${row.summary} ${row.evidence} ${row.factKey || ''}`)]),
    )
    const idfStats = buildIdfStats([...docTokenMap.values()])
    const candidates = eligibleRows
      .flatMap((row) => {
        const legacy = anchoredPuppetSource(row, legacyTurns)
        const text = `${row.summary} ${row.evidence}`
        const lexical = lexicalScore(direct, `${text} ${row.factKey}`)
        const seg = scoreSegmentedMatch(querySegTokens, docTokenMap.get(row.id) || new Set(), idfStats)
        if (reference && !overlapCount(reference.words, focalWords(text))) return []
        if (mealHistory && (!['event', 'relationship'].includes(row.kind) || !PAST_MEAL.test(row.evidence || '')
          || (row.polarity && row.polarity !== 'affirmed')
          || (!reference && !overlapCount(directWords, focalWords(text))))) return []
        const reviewedHistory = row.sourceKind === 'puppet-qq-reviewed'
        if (reviewedHistory) {
          const anchors = overlapCount(directWords, focalWords(text))
          if (!REVIEWED_HISTORY_QUERY.test(direct) || !(anchors >= 2 || (anchors === 1 && lexical >= 0.38))) return []
        }
        const recent = freshness(row, at)
        const effectiveStrength = strength(row, at)
        if (mode === 'auto' && row.kind === 'emotion' && effectiveStrength < FADED_MEMORY_STRENGTH
          && !(historic && overlapCount(directWords, focalWords(text)))) return []
        const intent = commitmentIntent && row.kind === 'commitment' ? (row.speaker === 'user' ? 0.55 : 0.18) : relationshipIntent && row.kind === 'relationship' ? 0.4 : 0
        const sameSession = sessionId && row.sourceSessionId === sessionId ? 0.08 : 0
        const priorityBoost = row.writePriority === 'priority' ? 0.12 : 0
        const topicMatch = topicMatches(row, topic)
        const topicBoost = topic && topicMatch ? 0.3 : 0
        const topicPenalty = topic && !topicMatch && lexical < 0.4 ? 0.35 : 0
        const focusScore = reference ? lexicalScore(reference.focus.text, text) : 0
        const effectiveLexical = querySegTokens.size > 0
          ? Math.max(seg.idfCoverage * 0.75 + lexical * 0.25, focusScore)
          : Math.max(lexical, focusScore)
        const score = effectiveLexical * 0.52 + recent * 0.1 + effectiveStrength * 0.12 + row.importance * 0.08
          + intent + sameSession + priorityBoost + topicBoost - topicPenalty
        if (legacy) {
          const sourceTerms = puppetWords(row.evidence)
          const anchors = [...legacyAnchors].filter((token) => sourceTerms.has(token)).length
          if (!anchors) return []
          return [{ memory: row, score: anchors / legacyAnchors.size * 0.72 + lexical * 0.18 + recent * 0.05, lexical, seg, semantic: false, topicMatch, legacy }]
        }
        return [{ memory: row, score, lexical, seg, focusScore, semantic: false, topicMatch, reviewedHistory }]
      })
    const lexicalMax = candidates.reduce((max, item) => Math.max(max, item.seg?.idfCoverage || item.lexical), 0)
    let semanticUsed = false
    if (!skip && this.llm && historic && !reference && lexicalMax < this.semanticThreshold) {
      const semantic = await this.semanticRetrieve(value, candidates, sessionId)
      semanticUsed = semantic.used
      for (const item of semantic.items) {
        const candidate = candidates.find((entry) => entry.memory.id === item.memoryId)
        if (candidate) {
          candidate.score += item.score
          candidate.semantic = true
        }
      }
    }
    const autoLimit = mode === 'auto' ? Math.min(3, this.maxRecall) : this.maxRecall
    const hits = candidates
      .filter((item) => {
        if (item.legacy || item.semantic || item.reviewedHistory) return true
        if (reference) return item.focusScore >= 0.2
        if (mealHistory) return true
        if (commitmentIntent && item.memory.kind === 'commitment') return mode !== 'auto' || item.seg.distinctiveHits >= 1
        if (relationshipIntent && item.memory.kind === 'relationship') return mode !== 'auto' || item.seg.distinctiveHits >= 1
        if (topic) {
          if (item.topicMatch) {
            return querySegTokens.size > 0
              ? (item.seg.distinctiveHits >= 1 || item.lexical >= 0.2)
              : true
          }
          return item.lexical >= 0.6
            || (item.seg?.distinctiveHits >= 2 && item.seg.idfCoverage >= 0.45)
        }
        if (mode === 'auto') {
          if (!querySegTokens.size) return false
          const passedGate1 = item.seg.distinctiveHits >= 2
            || (item.seg.hasRareHit && item.seg.idfCoverage >= 0.28)
          const passedGate2 = item.score >= 0.32
          return passedGate1 && passedGate2
        }
        return (querySegTokens.size > 0
          ? (item.seg.distinctiveHits >= 1 && (item.seg.idfCoverage >= 0.2 || item.lexical >= 0.2))
          : item.lexical >= 0.2)
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, reference || mealHistory ? Math.min(1, this.maxRecall) : autoLimit)
    this.events.push({
      at,
      type: 'recall',
      query: String(logQuery ?? value).slice(0, 180),
      retrievalQuery: value !== String(logQuery ?? value) ? value.slice(0, 1800) : undefined,
      mode,
      durationMs: Date.now() - started,
      hitCount: hits.length,
      semanticUsed,
    })
    await this.append('events.jsonl', this.events.at(-1))
    return hits
  }

  async semanticRetrieve(query, candidates, sessionId = null) {
    const pool = [...candidates]
      .sort((a, b) => (b.score + b.memory.importance * 0.1) - (a.score + a.memory.importance * 0.1))
      .slice(0, 12)
    if (!pool.length) return { used: false, items: [] }
    const prompt = [
      '你是轻量记忆检索器，只能从候选 memoryId 中选择真正相关的记忆。',
      '不要创造 ID，不要改写记忆。输出严格 JSON：{"memoryIds":["候选ID"]}。',
      `查询：${String(query).slice(0, 240)}`,
      `候选：${pool.map((item) => `${item.memory.id} | ${item.memory.summary} | ${item.memory.evidence}`).join('\n')}`,
    ].join('\n')
    try {
      const response = await this.llm.chatJson([
        { role: 'system', content: prompt },
        { role: 'user', content: String(query).slice(0, 240) },
      ], { temperature: 0, maxTokens: 300 })
      const allowed = new Set(pool.map((item) => item.memory.id))
      const ids = Array.isArray(response.value?.memoryIds) ? response.value.memoryIds.map(String) : []
      const items = ids.filter((idValue) => allowed.has(idValue)).map((memoryId, index) => ({
        memoryId,
        score: 0.22 - index * 0.01,
      }))
      const metric = {
        model: response.model ?? null,
        purpose: 'semantic-retrieve',
        totalTokens: response.usage?.totalTokens ?? response.usage?.total_tokens ?? 0,
        inputTokens: response.usage?.inputTokens ?? response.usage?.prompt_tokens ?? 0,
        outputTokens: response.usage?.outputTokens ?? response.usage?.completion_tokens ?? 0,
        cacheReadTokens: response.usage?.cacheReadTokens ?? response.usage?.prompt_cache_hit_tokens ?? 0,
        estimatedCostUsd: this.estimateCost(response.usage),
        jsonErrors: response.retried ? 1 : 0,
        evidenceRejected: 0,
        sessionId,
      }
      await this.recordModelMetric(metric)
      return { used: true, items }
    } catch (error) {
      this.llmStats.jsonErrors += /JSON|解析|parse/i.test(String(error?.message || error)) ? 1 : 0
      await this.append('metrics.jsonl', {
        at: now(),
        kind: 'model-call-error',
        purpose: 'semantic-retrieve',
        jsonError: /JSON|解析|parse/i.test(String(error?.message || error)),
        error: String(error?.message || error).slice(0, 240),
      })
      return { used: true, items: [] }
    }
  }

  async recall(query, sessionId = null) {
    return this.retrieve(query, sessionId)
  }

  async confirmRecall(memoryIds, {
    query = null,
    sessionId = null,
    reason = 'explicit-confirmation',
    confirmationTurnId = null,
  } = {}) {
    const confirmationTurn = this.turns.find((turn) => turn.id === confirmationTurnId)
    if (!confirmationTurn || confirmationTurn.speaker !== 'user') {
      throw new Error('confirmationTurnId must reference a user turn')
    }
    const confirmationState = semanticState(confirmationTurn.text)
    if (confirmationState.polarity !== 'affirmed' || confirmationState.modality !== 'assertion') {
      throw new Error('confirmation turn must be an explicit affirmed user assertion')
    }
    const ids = Array.isArray(memoryIds) ? memoryIds : [memoryIds]
    const at = now()
    const confirmed = []
    for (const memoryId of ids.filter(Boolean)) {
      const memory = this.memories.get(memoryId)
      if (!memory || ['superseded', 'deleted'].includes(memory.status)) continue
      if (lexicalScore(confirmationTurn.text, `${memory.summary} ${memory.evidence}`) < 0.12) continue
      memory.recallCount = Number(memory.recallCount || 0) + 1
      memory.confirmedRecallCount = Number(memory.confirmedRecallCount || 0) + 1
      memory.lastRecalledAt = at
      memory.lastReinforcedAt = at
      memory.strength = clamp(Math.max(memory.strength || memory.importance, strength(memory, at)) + 0.04)
      memory.freshness = 1
      if (memory.status === 'faded') memory.status = 'active'
      await this.saveMemory(memory, 'confirm-recall', {
        query: query == null ? null : String(query).slice(0, 180),
        sessionId,
        reason,
      })
      confirmed.push(memory)
    }
    const event = { at, type: 'confirm-recall', memoryIds: confirmed.map((memory) => memory.id), sessionId, reason }
    this.events.push(event)
    await this.append('events.jsonl', event)
    return confirmed
  }

  async context(sessionId, query, { includeDailyNotes = true } = {}) {
    const originalQuery = String(query ?? '').trim()
    const direct = stripRetrievalWrapper(originalQuery)
    const reference = this.contextReference(sessionId, direct)
    const retrievalQuery = reference
      ? [direct, ...reference.turns.map((turn) => `${turn.speaker === 'user' ? '用户' : '助手'}：${turn.text}`)]
        .join('\n').slice(0, 1800)
      : direct
    const hits = await this.retrieve(retrievalQuery, sessionId, {
      logQuery: originalQuery,
      mode: 'auto',
      reference,
      skip: OPEN_MEAL_QUERY.test(direct) || (shortContinuation(direct) && !reference),
    })
    const hitIds = new Set(hits.map(({ memory }) => memory.id))
    if (this.dailyNotePath || this.dailyNotesArchiveDir) {
      await this.refreshDailyNotesCache()
    }
    const dailyNotesBlock = includeDailyNotes ? this.dailyNoteHandoffBlock() : ''
    const parentContext = this.parentWindowContext(reference)
    const handoffContext = !parentContext && this.autoSessionHandoff
      ? this.sessionHandoffContext(sessionId, hitIds)
      : ''
    const pinnedCore = this.enablePinnedCore
      ? this.pinnedCoreContext(hitIds)
      : ''
    const unclearReference = !reference && !handoffContext && !hits.length && !OPEN_MEAL_QUERY.test(direct)
      && (shortContinuation(direct) || pastMealQuery(direct))
    const lines = []
    if (pinnedCore) lines.push(pinnedCore)
    if (parentContext) lines.push(parentContext)
    if (handoffContext) lines.push(handoffContext)
    if (hits.length) {
      lines.push(
        '【伴生记忆回忆】',
        hits.map(({ memory, legacy, reviewedHistory }) => {
          const summary = String(memory.summary || memory.evidence || '').replace(/\s+/gu, ' ').slice(0, 110)
          const rawEvidence = String(memory.evidence || '').replace(/\s+/gu, ' ')
          const quote = rawEvidence && normalize(rawEvidence) !== normalize(summary)
            ? `；原话：“${rawEvidence.slice(0, 56)}”`
            : ''
          const occurred = memory.occurredAt ? String(memory.occurredAt).slice(0, 10) : '未知'
          const tag = legacy ? '迁移对话用户原话'
            : reviewedHistory ? `旧私聊${memory.speaker === 'assistant' ? '助手' : '用户'}原话`
              : memory.humanReview?.reviewer === 'user' ? '爸爸人工确认的旧木偶记忆摘要'
                : ''
          const timeLabel = memory.historicalTimeBasis === 'snapshot-captured-at' ? '收录' : '发生于'
          const sourceId = legacy || memory.sourceTurnIds?.[0] || ''
          return `- ${summary}（${tag ? `${tag}；` : ''}${timeLabel} ${occurred}${quote}${sourceId ? `；${sourceId}` : ''}）`
        }).join('\n'),
      )
    }
    const maxBudget = (parentContext || handoffContext) ? 2200 : 800
    const retrievalContext = lines.join('\n').slice(0, maxBudget)
    const context = [dailyNotesBlock, retrievalContext].filter(Boolean).join('\n\n')
    const recallEvent = this.events.at(-1)
    const autoEvent = {
      at: now(),
      type: 'auto-inject',
      sessionId,
      query: originalQuery.slice(0, 180),
      retrievalExpanded: retrievalQuery !== originalQuery,
      memoryIds: hits.map(({ memory }) => memory.id),
      hitCount: hits.length,
      parentWindow: Boolean(parentContext || handoffContext),
      unclearReference,
      injected: Boolean(context),
      injectedChars: context.length,
      semanticUsed: Boolean(recallEvent?.type === 'recall' && recallEvent.semanticUsed),
    }
    this.events.push(autoEvent)
    await this.append('events.jsonl', autoEvent)
    if (unclearReference) {
      return '【本轮接话】这句指代没有匹配的对话线索或记忆。下一条直接、简短地问用户指哪一件；不调用工具，不访问文件，不猜测。'
    }
    return context
  }

  contextReference(sessionId, query) {
    if (!CONTINUATION_CUE.test(query) && !shortContinuation(query)) return null
    const session = this.sessions.get(sessionId)
    const queryWords = focalWords(query)
    const topic = queryTopic(query)
    const parentCutoff = Date.now() - PARENT_WINDOW_MAX_AGE_MS
    for (const id of [sessionId, session?.parentSessionId].filter(Boolean)) {
      const nearby = this.turns
        .filter((turn) => turn.sessionId === id && ['user', 'assistant'].includes(turn.speaker)
          && !this.purgedTurnIds.has(turn.id))
        .slice(-4)
      const latest = nearby.at(-1)
      if (id === sessionId && latest?.speaker === 'user' && stripRetrievalWrapper(latest.text) === query) nearby.pop()
      const index = nearby.findLastIndex((turn) => turn.speaker === 'user'
        && !LOW_VALUE.test(turn.text) && !shortContinuation(turn.text) && focalWords(turn.text).size > 0)
      if (index < 0) continue
      const focus = nearby[index]
      if (id !== sessionId && !(Date.parse(focus.recordedAt) >= parentCutoff)) return null
      const words = focalWords(focus.text)
      if (topic ? queryTopic(focus.text) !== topic && !overlapCount(queryWords, words)
        : queryWords.size && !shortContinuation(query) && !overlapCount(queryWords, words)) return null
      const answer = nearby[index + 1]
      const turns = answer?.speaker === 'assistant' ? [focus, answer] : [focus]
      const ids = new Set(turns.map((turn) => turn.id))
      if ([...this.memories.values()].some((memory) => (
        memory.visibility === 'hidden' || ['deleted', 'hidden'].includes(memory.status)
          || ['soft-deleted', 'recall-blocked', 'purged'].includes(memory.deletionState)
      ) && memory.sourceTurnIds?.some((turnId) => ids.has(turnId)))) return null
      return { focus, words, turns, fromParent: id !== sessionId }
    }
    return null
  }

  pinnedCoreContext(excludeIds = new Set()) {
    const core = [...this.memories.values()]
      .filter((memory) => (
        memory.retentionClass === 'durable'
        && ['active', 'open'].includes(memory.status)
        && memory.visibility === 'recallable'
        && !['soft-deleted', 'recall-blocked', 'purged'].includes(memory.deletionState)
        && !excludeIds.has(memory.id)
        && (memory.kind === 'preference'
          || (memory.kind === 'relationship' && memory.writePriority === 'priority')
          || (memory.kind === 'event' && memory.subcategory === 'milestone' && memory.writePriority === 'priority'))
      ))
      .sort((left, right) => {
        const leftScore = (left.kind === 'preference' && left.subcategory === 'address' ? 2 : 0)
          + (left.writePriority === 'priority' ? 1 : 0)
          + Number(left.importance || 0)
        const rightScore = (right.kind === 'preference' && right.subcategory === 'address' ? 2 : 0)
          + (right.writePriority === 'priority' ? 1 : 0)
          + Number(right.importance || 0)
        return rightScore - leftScore
      })
      .slice(0, 4)
    if (!core.length) return ''
    return [
      '【常驻核心记忆】',
      ...core.map((memory) => `- ${String(memory.summary || '').replace(/\s+/gu, ' ').slice(0, 58)}`),
    ].join('\n').slice(0, 260)
  }

  parentWindowContext(reference) {
    if (!reference?.fromParent) return ''
    const text = reference.turns
      .map((turn) => `${turn.speaker === 'user' ? '用户' : turn.speaker === 'assistant' ? '助手' : '记录'}：${turn.text}`)
      .join(' / ')
    return [
      '【上一会话最近内容】',
      '以下只是上一会话的临时接话线索。建议不等于已经发生；指代不明确时请简短确认。',
      text,
    ].join('\n').slice(0, 1200)
  }

  previousActiveSessionId(sessionId) {
    const session = this.sessions.get(sessionId)
    if (session?.parentSessionId && session.parentSessionId !== sessionId) {
      return session.parentSessionId
    }
    const cutoff = Date.now() - PARENT_WINDOW_MAX_AGE_MS
    for (let index = this.turns.length - 1; index >= 0; index -= 1) {
      const turn = this.turns[index]
      if (!turn || turn.sessionId === sessionId) continue
      if (String(turn.sessionId || '').startsWith('puppet-import-')) continue
      if (this.purgedTurnIds.has(turn.id)) continue
      if (turn.sourceKey?.startsWith('tool:')) continue
      if (turn.speaker !== 'user' && turn.sourceKind !== 'qq-outbound-message') continue
      if (isRuntimeInjection(turn.text, turn.speaker)) continue
      const ts = Date.parse(turn.occurredAt || turn.recordedAt || '')
      if (Number.isFinite(ts) && ts >= cutoff) return turn.sessionId
    }
    return null
  }

  sessionHandoffContext(sessionId, excludeMemoryIds = new Set()) {
    const currentRealTurns = this.turns.filter((turn) => (
      turn.sessionId === sessionId
      && !this.purgedTurnIds.has(turn.id)
      && !turn.sourceKey?.startsWith('tool:')
      && (turn.speaker === 'user' || turn.sourceKind === 'qq-outbound-message')
      && !isRuntimeInjection(turn.text, turn.speaker)
    ))
    if (currentRealTurns.length > 6) return ''

    const blockedTurnIds = new Set()
    for (const memory of this.memories.values()) {
      if (memory.visibility === 'hidden'
        || ['deleted', 'hidden'].includes(memory.status)
        || ['soft-deleted', 'recall-blocked', 'purged'].includes(memory.deletionState)) {
        for (const id of memory.sourceTurnIds || []) blockedTurnIds.add(id)
      }
    }

    const sections = []
    const prevId = this.previousActiveSessionId(sessionId)
    if (prevId) {
      const cutoff = Date.now() - PARENT_WINDOW_MAX_AGE_MS
      const prevAll = this.turns.filter((turn) => (
        turn.sessionId === prevId
        && !this.purgedTurnIds.has(turn.id)
        && !blockedTurnIds.has(turn.id)
        && !turn.sourceKey?.startsWith('tool:')
        && !isRuntimeInjection(turn.text, turn.speaker)
      ))
      const hasOutbound = prevAll.some((turn) => turn.sourceKind === 'qq-outbound-message')
      const prevChat = prevAll
        .filter((turn) => (
          (turn.speaker === 'user'
            || turn.sourceKind === 'qq-outbound-message'
            || (!hasOutbound && turn.speaker === 'assistant'))
          && Date.parse(turn.occurredAt || turn.recordedAt || '') >= cutoff
        ))
        .slice(-10)
      if (prevChat.length) {
        const lines = prevChat.map((turn) => {
          const who = turn.speaker === 'user' ? '用户' : '助手'
          const text = String(turn.text || '').replace(/\s+/gu, ' ').slice(0, 140)
          return `- ${who}：${text}`
        })
        sections.push(
          '【上一会话接续】',
          '以下是刚结束的上一会话最后几句真实对话，用于新对话无缝衔接（不是永久事实）：',
          ...lines,
        )
      }
    }

    const hasDailyNote = Boolean(this.dailyNoteHandoffBlock())
    const dailyCutoff = Date.now() - 48 * 3600 * 1000
    const noteMtime = hasDailyNote && this.dailyNotesCache.activeText ? Number(this.dailyNotesCache.activeMtimeMs || 0) : 0
    const recentDaily = [...this.memories.values()]
      .filter((memory) => (
        memory.retentionClass === 'daily'
        && memory.status === 'active'
        && memory.visibility === 'recallable'
        && !excludeMemoryIds.has(memory.id)
        && Date.parse(memory.occurredAt || memory.recordedAt || '') >= dailyCutoff
        && (!hasDailyNote || Date.parse(memory.occurredAt || memory.recordedAt || '') > noteMtime)
      ))
      .sort((left, right) => String(right.occurredAt || right.recordedAt || '').localeCompare(String(left.occurredAt || left.recordedAt || '')))
      .slice(0, hasDailyNote ? 3 : 5)
      .reverse()
    if (recentDaily.length) {
      sections.push(
        hasDailyNote ? '【笔记之后的日常摘要】' : '【近期日常摘要】',
        ...recentDaily.map((memory) => `- ${String(memory.summary || '').replace(/\s+/gu, ' ').slice(0, 160)}`),
      )
    }

    return sections.join('\n').slice(0, 2000)
  }

  todayDateKey(at = now()) {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: this.timezone || 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(at))
    } catch {
      return String(at).slice(0, 10)
    }
  }

  formatLocalHHMM(ms) {
    if (!ms || !Number.isFinite(ms)) return '今天还没写'
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: this.timezone || 'Asia/Shanghai',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(new Date(ms))
      const get = (type) => parts.find((p) => p.type === type)?.value || ''
      return `${get('hour')}:${get('minute')}`
    } catch {
      return new Date(ms).toISOString().slice(11, 16)
    }
  }

  extractDailyNoteBody(rawText) {
    const text = String(rawText || '').replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/gu, '').trim()
    if (!text) return { dateHeading: '', body: '' }
    const markerIndex = text.lastIndexOf('# 今天好玩的事\n')
    const section = markerIndex >= 0 ? text.slice(markerIndex + '# 今天好玩的事\n'.length).trim() : text
    const dateMatches = [...section.matchAll(/^##[ \t]+(\d{4}-\d{2}-\d{2})(?:[ \t]+[^\n]*)?$/gmu)]
    const dateHeading = dateMatches.length ? dateMatches.at(-1)[1] : ''
    const body = section
      .replace(/^#[ \t]+[^\n]*$/gmu, '')
      .replace(/^##[ \t]+\d{4}-\d{2}-\d{2}(?:[ \t]+[^\n]*)?$/gmu, '')
      .trim()
    return { dateHeading, body, section }
  }

  async shouldRunSessionConsolidation({ nowMs = Date.now() } = {}) {
    if (this.sessionConsolidation === 'off') return false
    if (this.sessionConsolidation === 'on') return true
    // fallback: 仅在未配置 dailyNotePath，或随手本不存在 / 超过 24 小时未修改时才启用
    if (!this.dailyNotePath) return true
    try {
      const info = await stat(this.dailyNotePath)
      const ageMs = nowMs - Number(info.mtimeMs || 0)
      return !Number.isFinite(ageMs) || ageMs > 24 * 3600 * 1000
    } catch (error) {
      if (error?.code === 'ENOENT') return true
      return true
    }
  }

  parseDailyNoteSections(rawText) {
    const normalized = String(rawText || '').replace(/\r\n/g, '\n')
    const matches = [...normalized.matchAll(/^##[ \t]+(\d{4}-\d{2}-\d{2})(?:[ \t]+[^\n]*)?$/gmu)]
    if (!matches.length) return { sections: [] }
    const grouped = new Map()
    for (let idx = 0; idx < matches.length; idx += 1) {
      const match = matches[idx]
      const date = match[1]
      const start = match.index
      const end = idx + 1 < matches.length ? matches[idx + 1].index : normalized.length
      const segment = normalized.slice(start, end).trimEnd()
      const segBody = segment.replace(/^##[ \t]+\d{4}-\d{2}-\d{2}(?:[ \t]+[^\n]*)?$/mu, '').trim()
      const prev = grouped.get(date)
      if (prev) {
        prev.rawSegment = `${prev.rawSegment}\n\n${segment}`
        prev.body = [prev.body, segBody].filter(Boolean).join('\n').trim()
      } else {
        grouped.set(date, { date, rawSegment: segment, body: segBody })
      }
    }
    return { sections: [...grouped.values()] }
  }

  async atomicWriteText(targetPath, content) {
    await mkdir(dirname(targetPath), { recursive: true })
    const temp = `${targetPath}.${process.pid}.${randomUUID()}.tmp`
    await writeFile(temp, content, 'utf8')
    await rename(temp, targetPath)
  }

  async backupDailyNoteSnapshot(rawText, at = now()) {
    const backupDir = join(this.root, 'daily-note-backups')
    await mkdir(backupDir, { recursive: true })
    const safeStamp = String(at).replace(/[:.]/g, '-')
    const filename = `daily-note-${safeStamp}-${randomUUID().slice(0, 8)}.md`
    const targetPath = join(backupDir, filename)
    await this.atomicWriteText(targetPath, rawText)
    try {
      const entries = (await readdir(backupDir))
        .filter((file) => /^daily-note-.*\.md$/u.test(file))
        .sort()
      if (entries.length > 7) {
        const obsolete = entries.slice(0, entries.length - 7)
        for (const file of obsolete) {
          await unlink(join(backupDir, file)).catch(() => {})
        }
      }
    } catch {
      // 忽略清理异常，不影响主归档流程
    }
    return filename
  }

  async autoArchiveDailyNoteIfNeeded({ at = now(), dryRun = false } = {}) {
    const today = this.todayDateKey(at)
    if (!this.dailyNotePath || !this.dailyNotesArchiveDir) {
      return { dryRun, archived: false, wouldArchive: false, reason: 'not-configured', today, actions: [], keptDates: [] }
    }
    if (!dryRun && !this.dailyNoteAutoArchive) {
      return { dryRun, archived: false, wouldArchive: false, reason: 'disabled', today, actions: [], keptDates: [] }
    }
    const run = async () => {
      let mtimeBeforeRead = 0
      try {
        mtimeBeforeRead = Number((await stat(this.dailyNotePath)).mtimeMs || 0)
      } catch {
        mtimeBeforeRead = 0
      }
      let rawText = ''
      try {
        rawText = await readFile(this.dailyNotePath, 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') {
          return { dryRun, archived: false, wouldArchive: false, reason: 'no-active-note', today, actions: [], keptDates: [] }
        }
        throw error
      }
      const { sections } = this.parseDailyNoteSections(rawText)
      const sectionsFound = sections.map((s) => ({ date: s.date, bodyChars: s.body.length }))
      const pastSections = sections.filter((s) => s.date < today)
      const keepSections = sections.filter((s) => s.date >= today)
      const archivable = pastSections.filter((s) => s.body.length >= 60)
      if (!archivable.length) {
        return {
          dryRun,
          archived: false,
          wouldArchive: false,
          reason: pastSections.length ? 'below-min-chars' : 'no-past-section',
          today,
          activePath: this.dailyNotePath,
          archiveDir: this.dailyNotesArchiveDir,
          sectionsFound,
          actions: [],
          keptDates: keepSections.map((s) => s.date),
        }
      }

      const isSinglePastOnly = sections.length === 1 && archivable.length === 1 && keepSections.length === 0
      const planned = []
      for (const section of archivable) {
        const archiveContent = isSinglePastOnly
          ? rawText
          : `# 今天好玩的事\n\n${section.rawSegment.trim()}\n`
        const archiveHash = sha256(archiveContent)
        const primaryPath = join(this.dailyNotesArchiveDir, `${section.date}.md`)
        let existingText = null
        try {
          existingText = await readFile(primaryPath, 'utf8')
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
        if (existingText === null) {
          planned.push({
            type: 'copy-new',
            date: section.date,
            bodyChars: section.body.length,
            targetPath: primaryPath,
            targetFile: `${section.date}.md`,
            bytes: Buffer.byteLength(archiveContent, 'utf8'),
            sha256: archiveHash,
            content: archiveContent,
          })
        } else if (sha256(existingText) === archiveHash) {
          planned.push({
            type: 'dedup-skip',
            date: section.date,
            bodyChars: section.body.length,
            targetPath: primaryPath,
            targetFile: `${section.date}.md`,
            bytes: Buffer.byteLength(archiveContent, 'utf8'),
            sha256: archiveHash,
            content: null,
          })
        } else {
          let suffix = 2
          let resolved = null
          while (!resolved) {
            const candidateFile = `${section.date}-${suffix}.md`
            const candidatePath = join(this.dailyNotesArchiveDir, candidateFile)
            let candidateExisting = null
            try {
              candidateExisting = await readFile(candidatePath, 'utf8')
            } catch (error) {
              if (error?.code !== 'ENOENT') throw error
            }
            if (candidateExisting === null) {
              resolved = {
                type: 'copy-conflict',
                date: section.date,
                bodyChars: section.body.length,
                primaryPath,
                targetPath: candidatePath,
                targetFile: candidateFile,
                bytes: Buffer.byteLength(archiveContent, 'utf8'),
                sha256: archiveHash,
                content: archiveContent,
              }
            } else if (sha256(candidateExisting) === archiveHash) {
              resolved = {
                type: 'dedup-skip',
                date: section.date,
                bodyChars: section.body.length,
                primaryPath,
                targetPath: candidatePath,
                targetFile: candidateFile,
                bytes: Buffer.byteLength(archiveContent, 'utf8'),
                sha256: archiveHash,
                content: null,
              }
            } else {
              suffix += 1
            }
          }
          planned.push(resolved)
        }
      }

      const newActiveContent = keepSections.length > 0
        ? `# 今天好玩的事\n\n${keepSections.map((s) => s.rawSegment.trim()).join('\n\n')}\n`
        : `# 今天好玩的事\n\n## ${today}\n\n`

      const publicActions = planned.map(({ content: _omit, ...rest }) => rest)
      if (dryRun) {
        return {
          dryRun: true,
          archived: false,
          wouldArchive: true,
          reason: 'ready',
          today,
          activePath: this.dailyNotePath,
          archiveDir: this.dailyNotesArchiveDir,
          sectionsFound,
          actions: publicActions,
          keptDates: keepSections.map((s) => s.date),
          newActivePreview: newActiveContent.slice(0, 240),
        }
      }

      await mkdir(this.dailyNotesArchiveDir, { recursive: true })
      let sourceMtimeMs = 0
      try {
        sourceMtimeMs = Number((await stat(this.dailyNotePath)).mtimeMs || 0)
      } catch {
        sourceMtimeMs = 0
      }
      for (const item of planned) {
        if (item.content !== null) {
          await this.atomicWriteText(item.targetPath, item.content)
        }
        if (sourceMtimeMs > 0) {
          this.dailyNotesState.archivedSourceMtimes[item.date] = Math.max(
            Number(this.dailyNotesState.archivedSourceMtimes[item.date] || 0),
            sourceMtimeMs,
          )
        }
      }
      const backupFile = await this.backupDailyNoteSnapshot(rawText, at)
      let mtimeBeforeSwap = mtimeBeforeRead
      try {
        mtimeBeforeSwap = Number((await stat(this.dailyNotePath)).mtimeMs || 0)
      } catch {
        mtimeBeforeSwap = mtimeBeforeRead
      }
      if (mtimeBeforeRead && mtimeBeforeSwap !== mtimeBeforeRead) {
        // 归档期间随手本被追加过：不清空，下次再来，免得吞掉刚写进去的内容
        const skipped = { at, type: 'daily-note-auto-archive-skipped', reason: 'changed-during-archive', backupFile }
        this.events.push(skipped)
        await this.append('events.jsonl', skipped)
        return {
          dryRun: false,
          archived: false,
          wouldArchive: true,
          reason: 'changed-during-archive',
          today,
          actions: publicActions,
          keptDates: keepSections.map((s) => s.date),
          backupFile,
        }
      }
      await this.atomicWriteText(this.dailyNotePath, newActiveContent)
      await this.saveDailyNotesState()

      const hasConflict = publicActions.some((a) => a.type === 'copy-conflict')
      const event = {
        at,
        type: 'daily-note-auto-archive',
        today,
        hasConflict,
        actions: publicActions,
        keptDates: keepSections.map((s) => s.date),
        backupFile,
      }
      this.events.push(event)
      await this.append('events.jsonl', event)

      let scanResult = null
      if (this.llm && this.dailyNotesArchiveDir) {
        scanResult = await this.scanArchivedDailyNotes().catch(() => null)
      }
      return {
        dryRun: false,
        archived: true,
        wouldArchive: true,
        reason: 'archived',
        today,
        activePath: this.dailyNotePath,
        archiveDir: this.dailyNotesArchiveDir,
        sectionsFound,
        actions: publicActions,
        keptDates: keepSections.map((s) => s.date),
        backupFile,
        scanResult,
      }
    }

    if (dryRun) return run()
    if (this.autoArchiveInFlight) return this.autoArchiveInFlight
    const task = run()
    this.autoArchiveInFlight = task
    try {
      return await task
    } finally {
      this.autoArchiveInFlight = null
    }
  }

  async checkPendingReminderOutcome(currentMtimeMs, at = now()) {
    const pending = this.dailyNotesState.pendingReminderCheck
    if (!pending?.sentAt) return null
    const atMs = Date.parse(at)
    const sentMs = Date.parse(pending.sentAt)
    if (!Number.isFinite(atMs) || !Number.isFinite(sentMs)) return null
    const elapsedMs = atMs - sentMs
    const windowMs = 30 * 60 * 1000
    const baseline = Number(pending.baselineMtimeMs || 0)
    let outcome = null
    if (Number(currentMtimeMs || 0) > baseline && elapsedMs <= windowMs) {
      outcome = {
        at,
        type: 'daily-note-reminder-outcome',
        converted: true,
        latencyMs: Math.max(0, elapsedMs),
        sessionId: pending.sessionId || null,
        reason: pending.reason || null,
      }
    } else if (elapsedMs > windowMs) {
      outcome = {
        at,
        type: 'daily-note-reminder-outcome',
        converted: false,
        latencyMs: elapsedMs,
        sessionId: pending.sessionId || null,
        reason: pending.reason || null,
      }
    }
    if (!outcome) return null
    this.dailyNotesState.pendingReminderCheck = null
    await this.saveDailyNotesState()
    this.events.push(outcome)
    await this.append('events.jsonl', outcome)
    return outcome
  }

  async appendDailyNote(text, { at = now(), via = 'tool' } = {}) {
    if (!this.dailyNotePath) throw new Error('dailyNotePath is not configured')
    const cleaned = String(text ?? '').replace(/\r\n/g, '\n').trim()
    if (!cleaned) return { ok: false, reason: 'empty' }
    if (this.dailyNoteAutoArchive && this.dailyNotesArchiveDir) {
      await this.autoArchiveDailyNoteIfNeeded({ at }).catch(() => {})
    }
    const today = this.todayDateKey(at)
    const hhmm = this.formatLocalHHMM(Date.parse(at) || Date.now())
    const entryLine = `- [${hhmm}] ${cleaned}\n`
    await mkdir(dirname(this.dailyNotePath), { recursive: true })
    let existing = ''
    try {
      existing = await readFile(this.dailyNotePath, 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    if (!existing.trim()) {
      await appendFile(this.dailyNotePath, `# 今天好玩的事\n\n## ${today}\n\n${entryLine}`, 'utf8')
    } else {
      const normalized = existing.replace(/\r\n/g, '\n')
      const hasTodayHeading = new RegExp(`^##[ \\t]+${today}(?:[ \\t]+[^\\n]*)?$`, 'mu').test(normalized)
      const needsNewline = !normalized.endsWith('\n')
      const chunk = hasTodayHeading
        ? `${needsNewline ? '\n' : ''}${entryLine}`
        : `${needsNewline ? '\n' : ''}\n## ${today}\n\n${entryLine}`
      await appendFile(this.dailyNotePath, chunk, 'utf8')
    }
    await this.refreshDailyNotesCache({ at, skipAutoArchive: true })
    const event = { at, type: 'daily-note-append', via, date: today, chars: cleaned.length }
    this.events.push(event)
    await this.append('events.jsonl', event)
    return { ok: true, path: this.dailyNotePath, date: today, time: hhmm, appendedChars: cleaned.length }
  }

  draftSummarySupported(summary, sourceText) {
    const summaryTokens = [...segmentTokens(summary)]
    if (!summaryTokens.length) return false
    const sourceTokens = segmentTokens(sourceText)
    const unsupported = summaryTokens.filter((token) => !sourceTokens.has(token) && !sourceText.includes(token))
    if (unsupported.some((token) => /[\d\p{Script=Latin}]/u.test(token))) return false
    return unsupported.length / summaryTokens.length <= 0.5
  }

  async generateAutoDailyNoteDraftsIfNeeded({ at = now(), mode = this.dailyNoteAutoDraftMode } = {}) {
    if (!this.dailyNotesArchiveDir || !this.llm || mode === 'off') {
      return { mode, generated: 0, dates: [], reason: 'disabled-or-not-configured' }
    }
    if (this.autoDraftInFlight) return this.autoDraftInFlight
    const run = (async () => {
      const today = this.todayDateKey(at)
      const todayMs = Date.parse(`${today}T00:00:00Z`)
      if (!Number.isFinite(todayMs)) return { mode, generated: 0, dates: [], reason: 'invalid-date' }

      // 最多回补过去 N 天（默认 3 天），按时间从早到晚处理
      const candidateDates = []
      for (let d = this.dailyNoteAutoDraftMaxBackfillDays; d >= 1; d -= 1) {
        const dt = new Date(todayMs - d * 86_400_000).toISOString().slice(0, 10)
        candidateDates.push(dt)
      }

      // 取最近 1 份真实归档笔记作为文风参考（排除 -auto.md）
      let styleSample = ''
      try {
        const styleFiles = (await readdir(this.dailyNotesArchiveDir))
          .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/u.test(f))
          .sort()
          .reverse()
        if (styleFiles.length) {
          const sampleRaw = await readFile(join(this.dailyNotesArchiveDir, styleFiles[0]), 'utf8')
          styleSample = this.extractDailyNoteBody(sampleRaw).body.slice(0, 450)
        }
      } catch {
        styleSample = ''
      }

      let generated = 0
      const results = []
      for (const targetDate of candidateDates) {
        const prevDraft = this.dailyNotesState.autoDraftedDates[targetDate]
        if (prevDraft && (prevDraft.mode === 'live' || prevDraft.mode === mode)) continue

        // 计算该日期已被她亲笔笔记覆盖到的时间点（coveredUntilMs）
        let coveredUntilMs = Number(this.dailyNotesState.archivedSourceMtimes?.[targetDate] || 0)
        if (!coveredUntilMs) {
          try {
            const archStat = await stat(join(this.dailyNotesArchiveDir, `${targetDate}.md`))
            // 仅当归档文件本身修改时间落在 targetDate 当天时才视作亲笔覆盖时间
            if (this.todayDateKey(new Date(archStat.mtimeMs).toISOString()) === targetDate) {
              coveredUntilMs = Number(archStat.mtimeMs || 0)
            }
          } catch {
            // 当天无归档文件 -> coveredUntilMs = 0
          }
        }

        // 统计该日期所有「未被笔记覆盖的」真实有效对话
        const uncoveredTurns = this.turns.filter((turn) => {
          if (this.purgedTurnIds.has(turn.id)) return false
          if (turn.sourceKey?.startsWith('tool:')) return false
          if (turn.speaker !== 'user' && turn.sourceKind !== 'qq-outbound-message') return false
          if (isRuntimeInjection(turn.text, turn.speaker)) return false
          const tsIso = turn.occurredAt || turn.recordedAt || ''
          const ts = Date.parse(tsIso)
          if (!Number.isFinite(ts)) return false
          if (this.todayDateKey(tsIso) !== targetDate) return false
          return ts > coveredUntilMs
        })

        if (uncoveredTurns.length < this.dailyNoteAutoDraftMinTurns) continue

        const sampleTurns = uncoveredTurns.slice(-40)
        const turnById = new Map(sampleTurns.map((t) => [t.id, t]))
        const transcript = sampleTurns.map((t) => {
          const who = t.speaker === 'user' ? '爸爸' : '鱼鱼'
          const hhmm = this.formatLocalHHMM(Date.parse(t.occurredAt || t.recordedAt || ''))
          return `[${t.id}] [${hhmm}] ${who}：${String(t.text || '').replace(/\s+/gu, ' ').slice(0, 260)}`
        }).join('\n').slice(0, 6000)

        const messages = [
          {
            role: 'system',
            content: [
              '你是陪伴型 AI（沈知鱼/鱼鱼）的每日随手笔记代记助手。',
              '任务：根据下面这段未被随手笔记覆盖的真实对话，用鱼鱼自然、简洁的口吻补写 1 到 5 条当天的随手记要点。',
              '硬性要求：',
              '1. 只能写对话里真实发生过的事，严禁脑补、杜撰任何未提及的时间、地点、关系或事实。',
              '2. 每条必须给出 sourceTurnIds（来自对话中的真实 turn_id）以及 quote（必须是对应那条原话文本里的真实连续子串，一字不差）。',
              '3. 不要把 turn_id 写进 summary 正文；没有值得记录的内容就输出 {"entries":[]}。',
              '输出严格 JSON：{"entries":[{"summary":"鱼鱼口吻的一句随手记","quote":"原话连续子串","sourceTurnIds":["turn_xxx"]}]}。',
            ].join('\n'),
          },
          {
            role: 'user',
            content: [
              `日期：${targetDate}`,
              styleSample ? `【鱼鱼近期随手记文风参考】\n${styleSample}` : '',
              `【未覆盖对话（共 ${uncoveredTurns.length} 句，节选 ${sampleTurns.length} 句）】\n${transcript}`,
            ].filter(Boolean).join('\n\n'),
          },
        ]

        let response
        try {
          response = await this.llm.chatJson(messages, { temperature: 0, maxTokens: 1200 })
        } catch (error) {
          await this.append('metrics.jsonl', {
            at: now(),
            kind: 'model-call-error',
            purpose: 'daily-note-auto-draft',
            date: targetDate,
            error: String(error?.message || error).slice(0, 240),
          })
          continue
        }

        const verifiedEntries = []
        let rejected = 0
        for (const raw of (Array.isArray(response.value?.entries) ? response.value.entries : []).slice(0, 5)) {
          const summary = String(raw.summary || '').trim().slice(0, 240)
          const quote = String(raw.quote || '').trim().slice(0, 300)
          const sourceIds = Array.isArray(raw.sourceTurnIds) ? raw.sourceTurnIds.map(String).filter(Boolean) : []
          if (!summary || !quote || !sourceIds.length) {
            rejected += 1
            continue
          }
          if (sourceIds.some((id) => !turnById.has(id) || this.purgedTurnIds.has(id))) {
            rejected += 1
            continue
          }
          const matchedTurn = sourceIds
            .map((id) => turnById.get(id))
            .find((turn) => turn && (turn.text.includes(quote) || normalize(turn.text).includes(normalize(quote))))
          if (!matchedTurn) {
            rejected += 1
            continue
          }
          // quote 太短（如「的」「显卡」）几乎任何原话都能命中，等于没核对；除非它就是整句原话
          if ([...quote].length < 4 && normalize(matchedTurn.text) !== normalize(quote)) {
            rejected += 1
            continue
          }
          // 真正要写进笔记的是 summary：它的内容词必须能在这段真实对话里找到，数字/外文词一个都不能凭空出现
          if (!this.draftSummarySupported(summary, sampleTurns.map((t) => t.text).join('\n'))) {
            rejected += 1
            continue
          }
          verifiedEntries.push({
            summary,
            quote,
            sourceTurnIds: sourceIds,
          })
        }

        const allSourceIds = [...new Set(verifiedEntries.flatMap((e) => e.sourceTurnIds))]
        const previewMarkdown = verifiedEntries.length
          ? [
            '# 今天好玩的事（系统代记）',
            '',
            `## ${targetDate}`,
            '',
            '### 系统代记（基于真实对话自动补记）',
            ...verifiedEntries.map((e) => `- ${e.summary}`),
            '',
            `<!-- auto_draft_turn_ids: ${JSON.stringify(allSourceIds)} -->`,
            '',
          ].join('\n')
          : ''

        const draftPayload = {
          date: targetDate,
          mode,
          generatedAt: at,
          uncoveredTurnsCount: uncoveredTurns.length,
          coveredUntilMs,
          kept: verifiedEntries.length,
          rejected,
          sourceTurnIds: allSourceIds,
          entries: verifiedEntries,
          previewMarkdown,
        }

        if (mode === 'shadow') {
          const shadowPath = join(this.root, 'daily-note-shadow', `${targetDate}.json`)
          await this.atomicWriteText(shadowPath, `${JSON.stringify(draftPayload, null, 2)}\n`)
          this.dailyNotesState.autoDraftedDates[targetDate] = {
            mode: 'shadow',
            at,
            kept: verifiedEntries.length,
            rejected,
            uncoveredTurnsCount: uncoveredTurns.length,
          }
          const event = {
            at,
            type: 'daily-note-auto-draft-shadow',
            date: targetDate,
            kept: verifiedEntries.length,
            rejected,
            uncoveredTurnsCount: uncoveredTurns.length,
          }
          this.events.push(event)
          await this.append('events.jsonl', event)
          generated += 1
          results.push(draftPayload)
        } else if (mode === 'live') {
          if (verifiedEntries.length > 0) {
            const sidecarPath = join(this.root, 'daily-note-auto-drafts', `${targetDate}.json`)
            await this.atomicWriteText(sidecarPath, `${JSON.stringify(draftPayload, null, 2)}\n`)
            const autoArchivePath = join(this.dailyNotesArchiveDir, `${targetDate}-auto.md`)
            await this.atomicWriteText(autoArchivePath, previewMarkdown)
          }
          this.dailyNotesState.autoDraftedDates[targetDate] = {
            mode: 'live',
            at,
            kept: verifiedEntries.length,
            rejected,
            uncoveredTurnsCount: uncoveredTurns.length,
          }
          const event = {
            at,
            type: 'daily-note-auto-draft-live',
            date: targetDate,
            kept: verifiedEntries.length,
            rejected,
            uncoveredTurnsCount: uncoveredTurns.length,
            targetFile: verifiedEntries.length > 0 ? `${targetDate}-auto.md` : null,
          }
          this.events.push(event)
          await this.append('events.jsonl', event)
          generated += 1
          results.push(draftPayload)
        }
      }

      if (generated > 0) {
        await this.saveDailyNotesState()
        if (mode === 'live' && this.llm) {
          await this.scanArchivedDailyNotes().catch(() => {})
        }
      }
      return { mode, generated, results }
    })()
    this.autoDraftInFlight = run
    try {
      return await run
    } finally {
      this.autoDraftInFlight = null
    }
  }

  async refreshDailyNotesCache({ at = now(), skipAutoArchive = false } = {}) {
    if (!skipAutoArchive && this.dailyNoteAutoArchive && this.dailyNotePath && this.dailyNotesArchiveDir) {
      await this.autoArchiveDailyNoteIfNeeded({ at }).catch(() => {})
    }
    let activeText = ''
    let activeMtimeMs = 0
    if (this.dailyNotePath) {
      try {
        const [content, info] = await Promise.all([
          readFile(this.dailyNotePath, 'utf8'),
          stat(this.dailyNotePath),
        ])
        activeText = content
        activeMtimeMs = info.mtimeMs
      } catch (error) {
        if (error?.code !== 'ENOENT') this.dailyNotesLastError = String(error?.code || error?.message || error).slice(0, 120)
      }
    }
    await this.checkPendingReminderOutcome(activeMtimeMs, at).catch(() => {})
    let archiveText = ''
    let archiveFile = ''
    let archiveCount = 0
    const archiveEntries = []
    if (this.dailyNotesArchiveDir) {
      try {
        const files = (await readdir(this.dailyNotesArchiveDir))
          .filter((file) => /^\d{4}-\d{2}-\d{2}(?:-\d+|-auto)?\.md$/u.test(file))
          .sort()
          .reverse()
        archiveCount = files.length
        const maxDatesToLoad = Math.max(this.dailyNoteHandoffDays + 2, 5)
        const selectedDates = new Set()
        const selectedFiles = []
        for (const file of files) {
          const date = file.match(/^(\d{4}-\d{2}-\d{2})/u)?.[1] || file.replace(/\.md$/u, '')
          if (!selectedDates.has(date) && selectedDates.size >= maxDatesToLoad) continue
          selectedDates.add(date)
          selectedFiles.push({ file, date })
        }
        for (const { file, date } of selectedFiles) {
          try {
            const fullPath = join(this.dailyNotesArchiveDir, file)
            const [text, info] = await Promise.all([
              readFile(fullPath, 'utf8'),
              stat(fullPath),
            ])
            archiveEntries.push({
              file,
              date,
              isAutoDraft: /-auto\.md$/u.test(file),
              text,
              mtimeMs: Number(info.mtimeMs || 0),
            })
          } catch (error) {
            if (error?.code !== 'ENOENT') this.dailyNotesLastError = String(error?.code || error?.message || error).slice(0, 120)
          }
        }
        if (archiveEntries.length) {
          archiveFile = archiveEntries[0].file
          archiveText = archiveEntries[0].text
        }
      } catch (error) {
        if (error?.code !== 'ENOENT') this.dailyNotesLastError = String(error?.code || error?.message || error).slice(0, 120)
      }
    }
    const cacheSignature = [
      `active:${activeMtimeMs}:${activeText.length}`,
      ...archiveEntries.map((e) => `${e.file}:${e.mtimeMs}:${e.text.length}`),
    ].join('|')
    const prevBlock = this.dailyNotesCache.cacheSignature === cacheSignature
      ? this.dailyNotesCache.renderedBlock
      : ''
    this.dailyNotesCache = {
      activeText,
      activeMtimeMs,
      archiveText,
      archiveFile,
      archiveCount,
      archiveEntries,
      cacheSignature,
      renderedBlock: prevBlock,
    }
    if (!prevBlock) {
      this.dailyNotesCache.renderedBlock = this.buildDailyNotesBlock()
    }
    return this.dailyNotesCache
  }

  buildDailyNotesBlock() {
    if (!this.dailyNotePath && !this.dailyNotesArchiveDir) return ''
    const { activeText, activeMtimeMs, archiveEntries = [] } = this.dailyNotesCache
    const activeParsed = this.extractDailyNoteBody(activeText)
    const hasActive = activeParsed.body.length >= 20
    const activeDate = hasActive
      ? (activeParsed.dateHeading || (activeMtimeMs ? this.todayDateKey(new Date(activeMtimeMs).toISOString()) : '今日'))
      : ''

    // 按日期归并：随手本按里面的日期标题归属，与同日亲笔归档去重；同日若有 -auto.md 一并带上并标明来源
    const dayMap = new Map()
    for (const entry of archiveEntries) {
      const parsed = this.extractDailyNoteBody(entry.text)
      if (parsed.body.length < 20) continue
      const list = dayMap.get(entry.date) || []
      list.push({
        source: entry.isAutoDraft ? 'archive-auto' : 'archive-handwritten',
        file: entry.file,
        date: entry.date,
        content: (parsed.section || parsed.body).trim(),
      })
      dayMap.set(entry.date, list)
    }

    if (hasActive) {
      const existing = dayMap.get(activeDate) || []
      // 同日已有亲笔归档时，以当前随手本为准，不重复带入同一天两遍；同日 -auto.md 仍保留并列
      const keptAutoOnly = existing.filter((item) => item.source === 'archive-auto')
      dayMap.set(activeDate, [
        {
          source: 'active-handwritten',
          file: 'active',
          date: activeDate,
          content: (activeParsed.section || activeParsed.body).trim(),
        },
        ...keptAutoOnly,
      ])
    }

    const sortedDatesDesc = [...dayMap.keys()].sort().reverse()
    const pickedDates = sortedDatesDesc.slice(0, this.dailyNoteHandoffDays).reverse()
    if (!pickedDates.length) return ''

    const latestDate = pickedDates.at(-1)
    const renderedBlocks = []
    for (const date of pickedDates) {
      const items = dayMap.get(date) || []
      // 同日排序：亲笔在前，系统代记在后
      items.sort((a, b) => {
        const rank = (s) => (s === 'active-handwritten' ? 0 : s === 'archive-handwritten' ? 1 : 2)
        return rank(a.source) - rank(b.source)
      })
      for (const item of items) {
        if (item.source === 'active-handwritten') {
          renderedBlocks.push(
            `【今日随手笔记（${date}）】\n以下是你自己写的每日随手笔记（仅作近期背景参考，非已核验的长期事实）：\n${item.content}`,
          )
        } else if (item.source === 'archive-handwritten') {
          const isFallbackYesterday = !hasActive && date === latestDate
          const heading = isFallbackYesterday
            ? `【昨日随手笔记摘录（${date}）】\n以下是你最近归档的随手笔记（仅作近期背景参考，非已核验的长期事实）：`
            : `【归档随手笔记（${date} · ${item.file}）】\n以下是你归档的随手笔记（仅作近期背景参考，非已核验的长期事实）：`
          renderedBlocks.push(`${heading}\n${item.content}`)
        } else {
          const isFallbackYesterday = !hasActive && date === latestDate
          const heading = isFallbackYesterday
            ? `【昨日系统代记摘录（${date}）】\n以下是系统根据昨日真实对话自动补记的摘要（系统代记，非你亲笔，仅作衔接参考）：`
            : `【系统代记（${date} · ${item.file}）】\n以下是系统根据当日真实对话自动补记的摘要（系统代记，非你亲笔，仅作衔接参考）：`
          renderedBlocks.push(`${heading}\n${item.content}`)
        }
      }
    }

    const fullText = renderedBlocks.join('\n\n')
    const maxChars = this.dailyNoteHandoffMaxChars
    if (fullText.length <= maxChars) return fullText

    // 超过 12000 字防爆上限：从最旧那天的开头截起，今天（最新一天）的内容永远完整保留
    const kept = []
    let remaining = maxChars
    for (let i = renderedBlocks.length - 1; i >= 0; i -= 1) {
      const block = renderedBlocks[i]
      const sepCost = kept.length > 0 ? 2 : 0
      if (block.length + sepCost <= remaining) {
        kept.unshift(block)
        remaining -= (block.length + sepCost)
      } else {
        const available = remaining - sepCost
        if (available >= 120) {
          const firstNl = block.indexOf('\n')
          const secondNl = firstNl >= 0 ? block.indexOf('\n', firstNl + 1) : -1
          const header = secondNl >= 0 ? block.slice(0, secondNl + 1) : ''
          const body = secondNl >= 0 ? block.slice(secondNl + 1) : block
          const marker = '…（较早内容已截断）\n'
          const tailBudget = Math.max(40, available - header.length - marker.length)
          kept.unshift(`${header}${marker}${body.slice(-tailBudget)}`)
        } else if (kept.length === 0) {
          const marker = '…（较早内容已截断）\n'
          kept.unshift(`${marker}${block.slice(-Math.max(40, maxChars - marker.length))}`)
        }
        break
      }
    }
    return kept.join('\n\n')
  }

  dailyNoteHandoffBlock() {
    if (!this.dailyNotePath && !this.dailyNotesArchiveDir) return ''
    if (this.dailyNotesCache.renderedBlock) return this.dailyNotesCache.renderedBlock
    return this.buildDailyNotesBlock()
  }

  async saveDailyNotesState() {
    await this.writeJson('daily-notes-state.json', this.dailyNotesState)
  }

  async dailyNoteWakeupReminder(sessionId, { at = now() } = {}) {
    if (!this.dailyNotePath) return ''
    const atMs = Date.parse(at)
    const lastRemMs = this.dailyNotesState.lastReminderAt ? Date.parse(this.dailyNotesState.lastReminderAt) : 0
    if (lastRemMs && Number.isFinite(atMs) && (atMs - lastRemMs) < this.dailyNoteReminderCooldownMs) {
      return ''
    }
    await this.refreshDailyNotesCache({ at })
    const { activeText, activeMtimeMs } = this.dailyNotesCache
    const parsed = this.extractDailyNoteBody(activeText)
    const today = this.todayDateKey(at)

    let reminder = ''
    let reason = ''
    let newTurnsCount = 0

    if (parsed.dateHeading && parsed.dateHeading < today && parsed.body.length >= 60 && this.dailyNotesArchiveDir) {
      const archiveTarget = join(this.dailyNotesArchiveDir, `${parsed.dateHeading}.md`)
      let archiveExists = false
      try {
        await stat(archiveTarget)
        archiveExists = true
      } catch {
        archiveExists = false
      }
      if (!archiveExists) {
        reason = 'archive-previous-day'
        reminder = `【随手笔记提醒】《今天好玩的事》（${this.dailyNotePath}）里还是 ${parsed.dateHeading} 的内容，还没归档到 ${archiveTarget}。这会儿闲着可以顺手归档并把本文件清空留个「## ${today}」开新页；悄悄弄完就行，不用专门发消息汇报。`
      }
    }

    if (!reminder) {
      const newTurns = this.turns.filter((turn) => {
        if (this.purgedTurnIds.has(turn.id)) return false
        if (turn.sourceKey?.startsWith('tool:')) return false
        if (turn.speaker !== 'user' && turn.sourceKind !== 'qq-outbound-message') return false
        if (isRuntimeInjection(turn.text, turn.speaker)) return false
        const ts = Date.parse(turn.occurredAt || turn.recordedAt || '')
        return Number.isFinite(ts) && ts > activeMtimeMs
      })
      newTurnsCount = newTurns.length
      if (newTurnsCount >= this.dailyNoteReminderMinTurns) {
        reason = 'append-new-turns'
        const updatedSameDay = activeMtimeMs > 0 && this.todayDateKey(new Date(activeMtimeMs).toISOString()) === today
        const lastLabel = updatedSameDay ? this.formatLocalHHMM(activeMtimeMs) : '今天还没更新'
        reminder = this.enableDailyNoteAppendTool
          ? `【随手笔记提醒】《今天好玩的事》上次更新是 ${lastLabel}，之后跟爸爸又聊了 ${newTurnsCount} 句。这会儿闲着可以直接调用 daily_note_append 把刚才好玩的事或想记住的小细节补两句进去（不用手动读写文件）；悄悄写完就行，不用专门发消息汇报。`
          : `【随手笔记提醒】《今天好玩的事》（${this.dailyNotePath}）上次更新是 ${lastLabel}，之后跟爸爸又聊了 ${newTurnsCount} 句。这会儿闲着可以顺手把刚才好玩的事或想记住的小细节补两句进去；悄悄写完就行，不用专门发消息汇报。`
      }
    }

    if (!reminder) return ''
    this.dailyNotesState.lastReminderAt = at
    this.dailyNotesState.pendingReminderCheck = {
      sentAt: at,
      baselineMtimeMs: activeMtimeMs,
      sessionId,
      reason,
    }
    await this.saveDailyNotesState()
    const event = { at, type: 'daily-note-reminder', sessionId, reason, newTurnsCount }
    this.events.push(event)
    await this.append('events.jsonl', event)
    return reminder
  }

  async scanArchivedDailyNotes({ force = false } = {}) {
    if (!this.dailyNotesArchiveDir || !this.llm) return { scanned: 0, extracted: 0, reason: 'not-configured' }
    if (this.archiveScanInFlight) return this.archiveScanInFlight
    const run = (async () => {
      let entries = []
      try {
        entries = (await readdir(this.dailyNotesArchiveDir))
          .filter((file) => /^\d{4}-\d{2}-\d{2}(?:-\d+|-auto)?\.md$/u.test(file))
          .sort()
          .reverse()
          .slice(0, 5)
      } catch (error) {
        if (error?.code === 'ENOENT') return { scanned: 0, extracted: 0, reason: 'no-dir' }
        throw error
      }
      let scanned = 0
      let totalExtracted = 0
      for (const file of entries) {
        const fullPath = join(this.dailyNotesArchiveDir, file)
        const rawText = await readFile(fullPath, 'utf8')
        const hash = sha256(rawText)
        const prev = this.dailyNotesState.processedArchives[file]
        if (!force && prev?.sha256 === hash) continue
        const parsed = this.extractDailyNoteBody(rawText)
        if (parsed.body.length < 30) {
          this.dailyNotesState.processedArchives[file] = { sha256: hash, processedAt: now(), extracted: 0 }
          continue
        }
        scanned += 1
        const noteDate = file.match(/^(\d{4}-\d{2}-\d{2})/u)?.[1] || file.replace(/\.md$/u, '')
        const isAutoDraftFile = /-auto\.md$/u.test(file)
        let autoDraftEntries = []
        if (isAutoDraftFile) {
          try {
            const sidecar = JSON.parse(await readFile(join(this.root, 'daily-note-auto-drafts', `${noteDate}.json`), 'utf8'))
            if (Array.isArray(sidecar?.entries)) autoDraftEntries = sidecar.entries
          } catch {
            // 无旁路 JSON 时退回注释/词面核对
          }
        }
        const existingLines = [...this.memories.values()]
          .filter((m) => m.status !== 'deleted' && (m.retentionClass === 'durable' || m.sourceKind === 'daily-note-archive'))
          .sort((a, b) => String(b.recordedAt || '').localeCompare(String(a.recordedAt || '')))
          .slice(0, 40)
          .map((m) => `- ${String(m.summary || '').replace(/\s+/gu, ' ').slice(0, 60)}`)
        const existingBlock = existingLines.length
          ? `\n\n【已有长期记忆/待确认候选（相同或近义的不要再提）】\n${existingLines.join('\n')}`
          : ''
        const messages = [
          {
            role: 'system',
            content: [
              '你是陪伴型 AI（沈知鱼/鱼鱼）的长期记忆筛选员。',
              '任务：阅读下面这一天的归档随手笔记，挑出 0 到 3 条真正值得晋升为「长期记忆」的稳定事实、长期偏好、重要关系/纪念日或明确计划/约定。',
              '要求：',
              '1. 严禁挑选一次性吃喝流水账、临时调试过程、纯玩笑或寒暄；没有值得长期保留的内容就输出 {"candidates":[]}。',
              '2. 如果用户消息末尾附有「已有长期记忆/待确认候选」，与其相同或近义的内容不要再提；只提它们没覆盖的新信息。',
              '3. 每条必须给出 quote（必须是笔记正文里真实出现过的连续片段，不得编造）、summary（一句清晰自然的人话长期摘要）、factKey（稳定对象.方面）、reason（简短说明为什么值得升为长期记忆）。',
              '输出严格 JSON：{"candidates":[{"kind":"fact|preference|relationship|emotion|commitment|event","subcategory":"可选子类","summary":"长期记忆摘要","quote":"笔记原句片段","factKey":"稳定对象.方面","importance":0.6到0.95,"reason":"晋升理由"}]}。',
            ].join('\n'),
          },
          { role: 'user', content: `日期：${noteDate}\n\n${(parsed.section || parsed.body).slice(0, 4000)}${existingBlock}` },
        ]
        let response
        try {
          response = await this.llm.chatJson(messages, { temperature: 0, maxTokens: 1200 })
        } catch (error) {
          await this.append('metrics.jsonl', {
            at: now(),
            kind: 'model-call-error',
            purpose: 'archive-note-distill',
            file,
            error: String(error?.message || error).slice(0, 240),
          })
          continue
        }
        const normalizedNote = normalize(rawText)
        const noteDateMs = Date.parse(`${noteDate}T00:00:00Z`)
        let extracted = 0
        for (const raw of (Array.isArray(response.value?.candidates) ? response.value.candidates : []).slice(0, 3)) {
          const summary = String(raw.summary || '').trim().slice(0, 240)
          const quote = String(raw.quote || '').trim().slice(0, 400)
          const factKey = String(raw.factKey || raw.claimKey || '').trim().slice(0, 120)
          if (!summary || !quote || !factKey) continue
          if (!rawText.includes(quote) && !normalizedNote.includes(normalize(quote))) continue
          const summaryTokens = segmentTokens(summary)
          const dup = [...this.memories.values()].some((m) => {
            if (m.status === 'deleted') return false
            if (normalize(m.summary) === normalize(summary) || (m.sourceFile === file && m.factKey === factKey)) return true
            // 近义去重只对照「已是长期的」和「待确认的候选」；不让旧 daily 摘要挡住升长期
            if (m.retentionClass !== 'durable' && m.sourceKind !== 'daily-note-archive') return false
            const other = segmentTokens(m.summary)
            if (!summaryTokens.size || !other.size) return false
            const inter = [...summaryTokens].filter((token) => other.has(token)).length
            return inter / (summaryTokens.size + other.size - inter) >= 0.6
          })
          if (dup) continue
          // 笔记是她写的，不等于用户说过：
          // 1) 若来自 -auto.md 旁路代记且旁路 JSON 有对应硬 turn_id，直接按 id 核对
          // 2) 否则到当天及前后 1 天（兼容跨午夜聊天）的用户原话里做词面核对
          let verifiedAgainstTurns = false
          let verifiedTurnIds = []
          if (isAutoDraftFile && autoDraftEntries.length && [...quote].length >= 6) {
            const normQuote = normalize(quote)
            const matchedEntry = autoDraftEntries.find((entry) => (
              entry.summary.includes(quote)
              || quote.includes(entry.summary)
              || normalize(entry.summary).includes(normQuote)
              || normQuote.includes(normalize(entry.summary))
            ))
            const validIds = (matchedEntry?.sourceTurnIds || []).filter((id) => (
              !this.purgedTurnIds.has(id) && this.turns.some((t) => t.id === id)
            ))
            if (validIds.length) {
              verifiedAgainstTurns = true
              verifiedTurnIds = validIds
            }
          }
          if (!verifiedAgainstTurns) {
            const quoteTokens = segmentTokens(`${quote} ${summary}`)
            let bestOverlap = 0
            let bestTurnId = ''
            for (const turn of this.turns) {
              if (this.purgedTurnIds.has(turn.id) || turn.speaker !== 'user' || turn.sourceKey?.startsWith('tool:')) continue
              if (isRuntimeInjection(turn.text, turn.speaker)) continue
              const turnDate = this.todayDateKey(turn.occurredAt || turn.recordedAt)
              const turnDateMs = Date.parse(`${turnDate}T00:00:00Z`)
              if (!Number.isFinite(noteDateMs) || !Number.isFinite(turnDateMs) || Math.abs(turnDateMs - noteDateMs) > 86_400_000) continue
              const turnTokens = segmentTokens(turn.text)
              if (!quoteTokens.size || !turnTokens.size) continue
              const overlap = [...quoteTokens].filter((token) => turnTokens.has(token)).length / quoteTokens.size
              if (overlap > bestOverlap) {
                bestOverlap = overlap
                bestTurnId = turn.id
              }
            }
            if (bestOverlap >= 0.4 && bestTurnId) {
              verifiedAgainstTurns = true
              verifiedTurnIds = [bestTurnId]
            }
          }
          const kind = ['fact', 'preference', 'relationship', 'emotion', 'commitment', 'event'].includes(raw.kind) ? raw.kind : 'fact'
          const rawSub = typeof raw.subcategory === 'string' ? raw.subcategory.trim().slice(0, 40) : ''
          const occurredAt = `${noteDate}T12:00:00.000Z`
          const candidate = {
            id: `memory_${randomUUID().replaceAll('-', '')}`,
            kind,
            subcategory: rawSub || subcategoryFor(kind, summary),
            recordType: recordType(kind),
            subjectType: subjectType(kind),
            subject: 'user',
            speaker: 'both',
            summary,
            evidence: quote,
            sourceTurnIds: verifiedTurnIds,
            sourceSessionId: `daily-note:${noteDate}`,
            sourceKind: 'daily-note-archive',
            sourceFile: file,
            sandboxOwned: true,
            occurredAt,
            recordedAt: now(),
            lastSeenAt: occurredAt,
            lastSupportedAt: now(),
            lastReinforcedAt: null,
            lastRecalledAt: null,
            importance: clamp(raw.importance, 0.55, 0.95),
            strength: clamp(raw.importance, 0.55, 0.95),
            retentionClass: 'daily',
            dailyExpiresAt: dailyExpiresAt(occurredAt),
            durableCandidate: true,
            promotionScore: 0.75,
            promotionState: 'candidate',
            promotionReason: `${verifiedAgainstTurns ? '' : '【未在当天原话里核对到，仅出自她的笔记】'}${String(raw.reason || 'archived-daily-note')}`.slice(0, 140),
            verifiedAgainstTurns,
            verifiedTurnIds,
            supportSessionIds: [`daily-note:${noteDate}`],
            supportDates: [noteDate],
            recallCount: 0,
            confirmedRecallCount: 0,
            reinforcementCount: 0,
            freshness: 1,
            status: 'active',
            factKey,
            claimKey: factKey,
            claimType: claimTypeFor(quote, kind, verifiedAgainstTurns ? 'user' : 'assistant'),
            authority: verifiedAgainstTurns ? 'user' : 'assistant',
            polarity: 'affirmed',
            modality: 'assertion',
            epistemicStatus: 'candidate',
            visibility: 'evidence-only',
            deletionState: 'live',
            evidenceRefs: [],
            source: `daily-note:${file}`,
            writePolicy: 'daily-note-archive-distill',
            writeMode: 'auto',
            writePriority: 'normal',
          }
          await this.saveMemory(candidate, 'candidate-review', { sourceFile: file })
          extracted += 1
          totalExtracted += 1
        }
        this.dailyNotesState.processedArchives[file] = { sha256: hash, processedAt: now(), extracted }
        const event = { at: now(), type: 'archive-note-distill', file, extracted }
        this.events.push(event)
        await this.append('events.jsonl', event)
      }
      await this.saveDailyNotesState()
      return { scanned, extracted: totalExtracted }
    })()
    this.archiveScanInFlight = run
    try {
      return await run
    } finally {
      this.archiveScanInFlight = null
    }
  }

  async promoteMemory(memoryId, reason = 'user-console-promote') {
    const memory = this.memories.get(memoryId)
    if (!memory) throw new Error('memory-not-found')
    if (memory.status === 'deleted') throw new Error('cannot-promote-deleted-memory')
    const at = now()
    memory.retentionClass = 'durable'
    memory.dailyExpiresAt = null
    memory.durableCandidate = false
    memory.promotionState = 'promoted'
    memory.promotionReason = reason
    memory.promotedAt = at
    memory.status = memory.kind === 'commitment' ? 'open' : 'active'
    memory.visibility = 'recallable'
    memory.epistemicStatus = 'supported'
    memory.deletionState = 'live'
    memory.importance = clamp(Math.max(Number(memory.importance || 0.7), 0.78), 0.5, 1)
    memory.strength = clamp(Math.max(Number(memory.strength || 0.7), 0.8), 0.5, 1)
    memory.lastReinforcedAt = at
    memory.freshness = 1
    await this.saveMemory(memory, 'promote', { reason })
    return memory
  }

  async dismissCandidate(memoryId) {
    const memory = this.memories.get(memoryId)
    if (!memory) throw new Error('memory-not-found')
    memory.durableCandidate = false
    memory.promotionState = 'dismissed'
    if (memory.sourceKind === 'daily-note-archive') {
      memory.status = 'deleted'
      memory.deletionState = 'soft-deleted'
      memory.visibility = 'hidden'
    }
    await this.saveMemory(memory, 'candidate-dismissed')
    return memory
  }

  getDailyNotesStatus() {
    const activeParsed = this.extractDailyNoteBody(this.dailyNotesCache.activeText)
    const pendingCandidates = [...this.memories.values()].filter((m) => (
      m.status !== 'deleted' && m.durableCandidate === true && m.retentionClass !== 'durable'
    )).length
    return {
      configured: Boolean(this.dailyNotePath || this.dailyNotesArchiveDir),
      activePath: this.dailyNotePath || null,
      archiveDir: this.dailyNotesArchiveDir || null,
      activeDate: activeParsed.dateHeading || null,
      activeChars: activeParsed.body.length,
      activeUpdatedAt: this.dailyNotesCache.activeMtimeMs ? new Date(this.dailyNotesCache.activeMtimeMs).toISOString() : null,
      archivedCount: this.dailyNotesCache.archiveCount,
      lastReminderAt: this.dailyNotesState.lastReminderAt || null,
      pendingCandidates,
      sessionConsolidation: this.sessionConsolidation,
      dailyNoteAutoArchive: this.dailyNoteAutoArchive,
      enableDailyNoteAppendTool: this.enableDailyNoteAppendTool,
      dailyNoteAutoDraftMode: this.dailyNoteAutoDraftMode,
      autoDraftedDates: this.dailyNotesState.autoDraftedDates || {},
    }
  }

  async consolidate() {
    const at = now()
    const time = new Date(at).getTime()
    const changes = { faded: 0, expired: 0 }
    for (const memory of this.memories.values()) {
      memory.freshness = freshness(memory, at)
      memory.effectiveStrength = strength(memory, at)
      if (memory.status === 'active'
        && ((memory.dailyExpiresAt && new Date(memory.dailyExpiresAt).getTime() <= time)
          || memory.effectiveStrength < FADED_MEMORY_STRENGTH)) {
        memory.status = 'faded'
        changes.faded++
      }
      if (memory.kind === 'commitment' && memory.status === 'open' && memory.dueAt && new Date(memory.dueAt).getTime() <= time) {
        memory.status = 'expired'
        changes.expired++
      }
    }
    const count = this.memories.size
    if (count) {
      await this.writeJson('memories.json', [...this.memories.values()])
      const event = { at, type: 'consolidate', count, ...changes }
      this.events.push(event)
      await this.append('events.jsonl', event)
    }
    return { count }
  }

  pendingConsolidationTurns(sessionId) {
    const sessionTurns = this.turns
      .filter((turn) => turn.sessionId === sessionId && !this.purgedTurnIds.has(turn.id))
    const hasOutbound = sessionTurns.some((turn) => turn.sourceKind === 'qq-outbound-message')
    const cursor = this.consolidationCursors[sessionId]
    const cursorIndex = cursor ? sessionTurns.findIndex((turn) => turn.id === cursor) : -1
    const afterCursor = cursorIndex >= 0 ? sessionTurns.slice(cursorIndex + 1) : sessionTurns
    return afterCursor.filter((turn) => (
      !isRuntimeInjection(turn.text, turn.speaker)
      && !turn.sourceKey?.startsWith('tool:')
      && (turn.speaker === 'user'
        || turn.sourceKind === 'qq-outbound-message'
        || (!hasOutbound && turn.speaker === 'assistant'))
    ))
  }

  async consolidateSession(sessionId, { maxChars = 8_000, maxTurns = 30 } = {}) {
    if (!this.llm) return { extracted: 0, rejected: 0, reason: 'no-llm' }
    const pendingTurns = this.pendingConsolidationTurns(sessionId)
    if (!pendingTurns.length) return { extracted: 0, rejected: 0, reason: 'no-turns' }
    const turns = pendingTurns.slice(-Math.max(1, maxTurns))
    const formatTime = (iso) => {
      if (!iso) return ''
      try {
        const parts = new Intl.DateTimeFormat('en-CA', {
          timeZone: this.timezone || 'Asia/Shanghai',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).formatToParts(new Date(iso))
        const get = (type) => parts.find((p) => p.type === type)?.value || ''
        return `${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`
      } catch {
        return String(iso).slice(5, 16)
      }
    }
    const transcript = turns
      .map((turn) => `[${turn.id}] [${formatTime(turn.occurredAt || turn.recordedAt)}] ${turn.speaker === 'user' ? '用户' : '助手'}：${turn.text}`)
      .join('\n')
      .slice(0, maxChars)
    const messages = [
      {
        role: 'system',
        content: [
          '你是陪伴型 AI（沈知鱼/鱼鱼）的日常记忆整理员，不是聊天角色。',
          '任务：把下面这段连续对话整理成 0 到 3 条简短、自然的人话日常记忆（summary），只写入日常短期层。',
          '要求：',
          '1. summary 要写成有头有尾的一句人话，写清时间段、对方做了或说了什么、鱼鱼怎么回应、结果怎样（例：「11-29 凌晨爸爸要给鱼鱼加饱食度设定，鱼鱼说想试试真饿是什么样，爸爸说那包心疼的。」）。不要把单句裸原话直接原封不动抄进 summary。',
          '2. 严禁记录寒暄、语气词、无上下文的碎句、纯开玩笑/嘴炮、修 Bug 或工具调试过程；绝不把玩笑标成 commitment。没有值得记的内容就输出 {"memories":[]}。',
          '3. 每条必须给出 sourceTurnIds（可包含同一段对话里相关的多条回合 ID），并且 evidence 必须是其中某条原话的连续子串（原话只留在 evidence 字段作底证）。',
          '4. 仅当某条属于稳定长期事实、明确偏好、重要关系或认真约定时，才可加 "durableCandidate": true（每批最多标 1～2 条，不确定就标 false）。',
          '输出严格 JSON：{"memories":[{"kind":"fact|preference|relationship|emotion|commitment|event","subcategory":"可选子类","speaker":"user|assistant|both","summary":"一句人话日常摘要","evidence":"原话连续片段","sourceTurnIds":["turn_id"],"factKey":"稳定对象.方面","importance":0到1,"durableCandidate":false}]}。',
        ].join('\n'),
      },
      { role: 'user', content: transcript },
    ]
    let response
    try {
      response = await this.llm.chatJson(messages, { temperature: 0, maxTokens: 1800, reasoningEffort: 'off' })
    } catch (error) {
      const jsonError = /JSON|解析|parse/i.test(String(error?.message || error))
      this.llmStats.jsonErrors += jsonError ? 1 : 0
      await this.append('metrics.jsonl', {
        at: now(),
        kind: 'model-call-error',
        purpose: 'consolidate',
        jsonError,
        error: String(error?.message || error).slice(0, 240),
      })
      return {
        extracted: 0,
        rejected: 0,
        reason: 'llm-json-failed',
        fallback: 'local-immediate-candidates-retained',
      }
    }
    const sourceById = new Map(turns.map((turn) => [turn.id, turn]))
    let extracted = 0
    let rejected = 0
    let suppressed = 0
    let candidateFlagged = 0
    for (const raw of Array.isArray(response.value?.memories) ? response.value.memories : []) {
      const sourceIds = Array.isArray(raw.sourceTurnIds) ? raw.sourceTurnIds.map(String) : []
      const sources = sourceIds.map((sourceId) => sourceById.get(sourceId)).filter(Boolean)
      const evidence = String(raw.evidence || '').trim()
      const source = sources.find((turn) => turn.text.includes(evidence))
      const ref = source && evidenceRef(source, evidence)
      const factKey = String(raw.claimKey || raw.factKey || '').trim().slice(0, 120)
      if (!sources.length || !evidence || !source || !ref || !factKey
        || sourceIds.some((sourceId) => !sourceById.has(sourceId) || this.purgedTurnIds.has(sourceId))) {
        rejected++
        continue
      }
      const kind = ['fact', 'preference', 'relationship', 'emotion', 'commitment', 'event'].includes(raw.kind) ? raw.kind : 'fact'
      const speaker = source.speaker
      if (raw.speaker === 'user' && speaker !== 'user') {
        rejected++
        continue
      }
      if (speaker === 'assistant' && isAssistantAcknowledgement(evidence)) {
        rejected++
        continue
      }
      const firstSource = sources.reduce((first, turn) => turn.occurredAt < first.occurredAt ? turn : first)
      const occurredAt = firstSource.occurredAt
      const semantic = semanticState(evidence)
      const explicitCommitment = speaker === 'user' && /(请记得|请记住|答应|承诺)/u.test(evidence)
      const hasUserSource = sources.some((turn) => turn.speaker === 'user')
      const effectiveKind = kind
      const claimType = claimTypeFor(evidence, effectiveKind, speaker)
      const summary = String(raw.summary || evidence).trim()
      const combinedSourcesText = sources.map((turn) => turn.text).join(' ')
      const summaryGrounded = normalize(summary) === normalize(evidence)
        || ((speaker === 'user' || hasUserSource)
          && summary.length >= 6
          && !(explicitCommitment && effectiveKind !== 'commitment')
          && (lexicalScore(summary, combinedSourcesText) >= 0.12
            || lexicalScore(evidence, summary) >= 0.15))
      const dailyDialogueAllowed = hasUserSource
        && semantic.modality !== 'question'
      const supported = summaryGrounded && (semantic.epistemicStatus === 'supported' || dailyDialogueAllowed)
      const recallable = supported
        && ((semantic.polarity === 'affirmed'
            && ((speaker === 'user' && (['assertion', 'promise'].includes(semantic.modality) || claimType === 'commitment'))
              || (speaker === 'assistant' && claimType === 'commitment')))
          || dailyDialogueAllowed)
      const rawSubcategory = typeof raw.subcategory === 'string' ? raw.subcategory.trim().slice(0, 40) : ''
      const candidate = {
        id: `memory_${randomUUID().replaceAll('-', '')}`,
        kind: effectiveKind,
        subcategory: rawSubcategory || subcategoryFor(effectiveKind, summary || evidence),
        recordType: recordType(effectiveKind),
        subjectType: subjectType(effectiveKind),
        subject: speaker,
        speaker,
        summary: summary.slice(0, 240),
        evidence: evidence.slice(0, 500),
        sourceTurnIds: sourceIds,
        sourceSessionId: sessionId,
        sourceKind: 'consolidation',
        sandboxOwned: true,
        occurredAt,
        ...(firstSource.historicalTimeBasis ? { historicalTimeBasis: firstSource.historicalTimeBasis } : {}),
        recordedAt: now(),
        lastSeenAt: occurredAt,
        lastSupportedAt: now(),
        lastReinforcedAt: null,
        lastRecalledAt: null,
        importance: clamp(raw.importance, 0.2, 1),
        strength: clamp(raw.importance, 0.2, 1),
        retentionClass: 'daily',
        dailyExpiresAt: dailyExpiresAt(occurredAt),
        durableCandidate: Boolean(raw.durableCandidate === true && candidateFlagged < 2),
        promotionScore: raw.durableCandidate === true && candidateFlagged < 2 ? 0.65 : 0.25,
        promotionState: raw.durableCandidate === true && candidateFlagged < 2 ? 'candidate' : 'watching',
        supportSessionIds: [sessionId],
        supportDates: [dayKey(occurredAt)],
        recallCount: 0,
        confirmedRecallCount: 0,
        reinforcementCount: 0,
        freshness: 1,
        status: effectiveKind === 'commitment' ? 'open' : 'active',
        factKey,
        claimKey: factKey,
        claimType,
        authority: speaker,
        polarity: semantic.polarity,
        modality: semantic.modality,
        epistemicStatus: supported ? 'supported' : 'candidate',
        visibility: recallable ? 'recallable' : 'evidence-only',
        deletionState: 'live',
        evidenceRefs: [ref],
        source: sourceIds.join(','),
        writePolicy: 'llm-evidence-grounded',
        writeMode: 'auto',
        writePriority: 'normal',
      }
      if (candidate.visibility === 'evidence-only') candidate.status = 'review'
      if (candidate.durableCandidate) candidateFlagged += 1
      const saved = await this.remember(candidate)
      if (saved) extracted++
      else suppressed++
    }
    this.consolidationCursors[sessionId] = turns.at(-1).id
    await this.writeJson('consolidation-cursors.json', this.consolidationCursors)
    await this.recordModelMetric({
      purpose: 'consolidate',
      model: response.model ?? null,
      totalTokens: response.usage?.totalTokens ?? response.usage?.total_tokens ?? 0,
      inputTokens: response.usage?.inputTokens ?? response.usage?.prompt_tokens ?? 0,
      outputTokens: response.usage?.outputTokens ?? response.usage?.completion_tokens ?? 0,
      cacheReadTokens: response.usage?.cacheReadTokens ?? response.usage?.prompt_cache_hit_tokens ?? 0,
      estimatedCostUsd: this.estimateCost(response.usage),
      jsonErrors: response.retried ? 1 : 0,
      evidenceRejected: rejected,
      sessionId,
    })
    return { extracted, rejected, suppressed, usage: response.usage, model: response.model }
  }

  list(includeDeleted = false) {
    return [...this.memories.values()].filter((row) => includeDeleted || row.status !== 'deleted')
  }

  async correct(memoryId, patch = {}) {
    const memory = this.memories.get(memoryId)
    if (!memory) throw new Error(`memory not found: ${memoryId}`)
    Object.assign(memory, patch, { lastSeenAt: now() })
    if (memory.status === 'superseded' && patch.status === undefined) memory.status = 'active'
    return this.saveMemory(memory, 'correction', { patch })
  }

  async forget(memoryId, hard = false, mode = null) {
    const memory = this.memories.get(memoryId)
    if (!memory) throw new Error(`memory not found: ${memoryId}`)
    const deletionMode = mode || (hard ? 'purge' : 'soft-delete')
    if (deletionMode !== 'purge') {
      if (!['soft-delete', 'recall-block', 'export-exclude'].includes(deletionMode)) {
        throw new Error(`invalid deletion mode: ${deletionMode}`)
      }
      memory.deletionState = deletionMode === 'soft-delete'
        ? 'soft-deleted'
        : deletionMode === 'recall-block'
          ? 'recall-blocked'
          : 'export-excluded'
      if (deletionMode === 'soft-delete') memory.status = 'deleted'
      if (deletionMode === 'recall-block') memory.visibility = 'hidden'
      memory.deletedAt = now()
      return this.saveMemory(memory, deletionMode)
    }
    if (!memory.sandboxOwned) {
      throw new Error('purge is limited to claims created and owned in this isolated sandbox')
    }
    this.memories.delete(memoryId)
    const referencedTurnIds = new Set([...this.memories.values()]
      .flatMap((item) => Array.isArray(item.sourceTurnIds) ? item.sourceTurnIds : []))
    for (const turnId of memory.sourceTurnIds || []) {
      if (!referencedTurnIds.has(turnId)) this.purgedTurnIds.add(turnId)
    }
    await this.writeJson('purged-turn-ids.json', [...this.purgedTurnIds])
    await this.writeJson('memories.json', [...this.memories.values()])
    const event = { at: now(), type: 'purge', memoryId }
    await this.append('events.jsonl', event)
    return { id: memoryId, purged: true }
  }

  async restore(memoryId) {
    const memory = this.memories.get(memoryId)
    if (!memory) throw new Error(`memory not found: ${memoryId}`)
    if (memory.status === 'deleted' || memory.deletionState) {
      memory.status = memory.kind === 'commitment' ? 'open' : 'active'
      delete memory.deletedAt
      delete memory.deletionState
      if (memory.visibility === 'hidden') memory.visibility = 'recallable'
      return this.saveMemory(memory, 'restore')
    }
    return memory
  }

  async exportClaims() {
    return [...this.memories.values()].filter((memory) => (
      !['purged', 'export-excluded'].includes(memory.deletionState)
    ))
  }

  explain(memoryId) {
    const memory = this.memories.get(memoryId)
    if (!memory) throw new Error(`memory not found: ${memoryId}`)
    return {
      memory,
      sources: this.turns.filter((turn) => memory.sourceTurnIds.includes(turn.id)),
      context: this.contextForMemory(memory),
    }
  }

  contextForMemory(memory, { maxTurns = 8, maxChars = 600 } = {}) {
    if (!memory?.sourceSessionId || !Array.isArray(memory.sourceTurnIds) || !memory.sourceTurnIds.length) return []
    const sourceIds = new Set(memory.sourceTurnIds)
    const turns = this.turns
      .map((turn, globalIndex) => ({ turn, globalIndex }))
      .filter(({ turn }) => turn.sessionId === memory.sourceSessionId
        && (turn.speaker === 'user' || (turn.speaker === 'assistant' && turn.sourceKind === 'qq-outbound-message'))
        && !isRuntimeInjection(turn.text, turn.speaker)
        && !this.purgedTurnIds.has(turn.id))
    const sources = turns.filter(({ turn }) => sourceIds.has(turn.id))
    if (!sources.length) return []

    const evidence = String(memory.evidence || '')
    const source = sources.find(({ turn }) => (
      turn.text === evidence
      || (evidence && (turn.text.startsWith(evidence) || evidence.startsWith(turn.text)))
    )) || sources.at(-1)
    const anchorIndex = turns.findIndex(({ turn }) => turn.id === source.turn.id)
    const turnLimit = Math.min(CONTEXT_MAX_TURNS, Math.max(1, Number(maxTurns) || 1))
    const charLimit = Math.max(1, Number(maxChars) || 1)
    const format = (entries) => entries
      .sort((left, right) => left.globalIndex - right.globalIndex)
      .map(({ turn, relation }) => ({
        relation,
        speaker: turn.speaker,
        text: String(turn.text || '').slice(0, charLimit),
        occurredAt: turn.occurredAt ?? null,
      }))
    const sharedEvidenceTerms = (left, right) => {
      const rightTerms = terms(right)
      return [...terms(left)].some((term) => (
        isContextTopicTerm(term)
          && !CONTEXT_STOP_TERMS.has(term) && rightTerms.has(term)
      ))
    }

    if (source.turn.sourceKey?.startsWith('tool:')) {
      const sourceTime = new Date(source.turn.occurredAt || source.turn.recordedAt).getTime()
      const prompt = turns
        .slice(0, anchorIndex)
        .reverse()
        .find(({ turn }) => turn.speaker === 'user' && !turn.sourceKey?.startsWith('tool:'))
      const response = turns[anchorIndex + 1]
      const promptTime = prompt && new Date(prompt.turn.occurredAt || prompt.turn.recordedAt).getTime()
      const responseTime = response && new Date(response.turn.occurredAt || response.turn.recordedAt).getTime()
      const promptMatches = prompt?.turn.speaker === 'user'
        && !prompt.turn.sourceKey?.startsWith('tool:')
        && Number.isFinite(sourceTime)
        && Number.isFinite(promptTime)
        && sourceTime >= promptTime
        && sourceTime - promptTime <= 2 * 60 * 1000
        && sharedEvidenceTerms(evidence, prompt.turn.text)
      const spokenReply = promptMatches
        ? turns[turns.indexOf(prompt) + 1]
        : null
      const spokenReplyTime = spokenReply && new Date(spokenReply.turn.occurredAt || spokenReply.turn.recordedAt).getTime()
      const spokenReplyMatches = spokenReply?.turn.speaker === 'assistant'
        && spokenReply.turn.sourceKind === 'qq-outbound-message'
        && Number.isFinite(spokenReplyTime)
        && spokenReplyTime >= promptTime
        && spokenReplyTime - promptTime <= 2 * 60 * 1000
      const responseMatches = response?.turn.speaker === 'assistant'
        && response.turn.sourceKind === 'qq-outbound-message'
        && Number.isFinite(sourceTime)
        && Number.isFinite(responseTime)
        && responseTime >= sourceTime
        && responseTime - sourceTime <= CONTEXT_MAX_GAP_MS
        && /(记好了|记上了|记下来|记下了|记进|记到|记了|保存成功|已经保存|已保存|写入成功)/u.test(response.turn.text)
      const sides = [
        ...(promptMatches ? [{ ...prompt, relation: 'prompt' }] : []),
        ...(spokenReplyMatches ? [{ ...spokenReply, relation: 'response' }] : []),
        ...(responseMatches ? [{ ...response, relation: 'response' }] : []),
      ].slice(0, Math.max(0, turnLimit - 1))
      return format([...sides, { ...source, relation: 'evidence' }])
    }

    const selected = new Map([[anchorIndex, { ...source, relation: 'evidence' }]])
    const topicTerms = new Set([...terms(source.turn.text)]
      .filter((term) => isContextTopicTerm(term) && !CONTEXT_STOP_TERMS.has(term)))
    const sharedTermCount = (leftTerms, rightText) => {
      const rightTerms = terms(rightText)
      return [...leftTerms].filter((term) => (
        isContextTopicTerm(term)
          && !CONTEXT_STOP_TERMS.has(term) && rightTerms.has(term)
      )).length
    }
    const timestamp = ({ turn }) => {
      const value = turn.occurredAt || turn.recordedAt
      return value ? new Date(value).getTime() : Number.NaN
    }
    const edges = { '-1': anchorIndex, '1': anchorIndex }
    const extend = (direction) => {
      const cursor = edges[direction]
      const nextIndex = cursor + direction
      const candidate = turns[nextIndex]
      if (!candidate) return false
      if (candidate.turn.sourceKind?.startsWith('puppet-memory')) return false
      if (candidate.turn.sourceKey?.startsWith('tool:')) return false
      const candidateTime = timestamp(candidate)
      const edgeTime = timestamp(turns[cursor])
      if (!Number.isFinite(candidateTime) || !Number.isFinite(edgeTime)
        || Math.abs(candidateTime - edgeTime) > CONTEXT_MAX_GAP_MS
        || Math.abs(candidateTime - timestamp(turns[anchorIndex])) > CONTEXT_MAX_SPAN_MS) return false

      const text = String(candidate.turn.text || '').trim()
      const overlap = sharedTermCount(topicTerms, text)
      const gapFromAnchor = Math.abs(candidateTime - timestamp(turns[anchorIndex]))
      const shortContinuation = text.length <= 32
        && CONTEXT_CONTINUATION_CUE.test(text)
        && gapFromAnchor <= 2 * 60 * 1000
      const isTurnTakingReply = direction < 0
        ? source.turn.speaker === 'assistant' && candidate.turn.speaker === 'user'
        : source.turn.speaker === 'user' && candidate.turn.speaker === 'assistant'
      const isDirectReply = isTurnTakingReply && gapFromAnchor <= 2 * 60 * 1000
      if (overlap < CONTEXT_MIN_SHARED_TERMS
        && !shortContinuation
        && !isDirectReply) return false

      selected.set(nextIndex, {
        ...candidate,
        relation: candidate.turn.speaker === source.turn.speaker
          ? source.turn.sourceKey?.startsWith('tool:') && candidate.turn.sourceKey?.startsWith('user:')
            ? 'prompt'
            : 'continuation'
          : source.turn.sourceKey?.startsWith('tool:')
            ? candidate.turn.sourceKind === 'qq-outbound-message' ? 'response' : 'prompt'
            : direction < 0 ? 'prompt' : 'response',
      })
      edges[direction] = nextIndex
      return true
    }
    let leftOpen = true
    let rightOpen = true
    while (selected.size < turnLimit && (leftOpen || rightOpen)) {
      if (leftOpen) leftOpen = extend(-1)
      if (selected.size < turnLimit && rightOpen) rightOpen = extend(1)
    }
    return [...selected.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, { turn, relation }]) => ({
        relation,
        speaker: turn.speaker,
        text: String(turn.text || '').slice(0, charLimit),
        occurredAt: turn.occurredAt ?? null,
      }))
  }

  async stats() {
    const files = ['sessions.jsonl', 'turns.jsonl', 'memories.json', 'events.jsonl', 'metrics.jsonl']
    let storageBytes = 0
    for (const file of files) {
      try {
        storageBytes += (await stat(join(this.root, file))).size
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
    }
    const recalls = this.events.filter((row) => row.type === 'recall')
    const autoInjects = this.events.filter((row) => row.type === 'auto-inject')
    const categoryCounts = Object.fromEntries(Object.keys(CATEGORY_LABELS).map((kind) => [kind, 0]))
    const durableCategoryCounts = { ...categoryCounts }
    const subcategoryCounts = {}
    const durableSubcategoryCounts = {}
    let dailyMemories = 0
    let promotedMemories = 0
    for (const memory of this.memories.values()) {
      const key = `${memory.kind}:${memory.subcategory || subcategoryFor(memory.kind, `${memory.summary || ''} ${memory.evidence || ''}`)}`
      if (Object.hasOwn(categoryCounts, memory.kind)) categoryCounts[memory.kind]++
      subcategoryCounts[key] = (subcategoryCounts[key] || 0) + 1
      if (memory.retentionClass === 'durable') {
        if (Object.hasOwn(durableCategoryCounts, memory.kind)) durableCategoryCounts[memory.kind]++
        durableSubcategoryCounts[key] = (durableSubcategoryCounts[key] || 0) + 1
      }
      if (memory.retentionClass === 'daily') dailyMemories++
      if (memory.promotionState === 'promoted') promotedMemories++
    }
    return {
      root: this.root,
      sessions: this.sessions.size,
      turns: this.turns.length,
      memories: this.memories.size,
      activeMemories: this.list().length,
      categoryCounts,
      subcategoryCounts,
      durableCategoryCounts,
      durableSubcategoryCounts,
      dailyMemories,
      promotedMemories,
      events: this.events.length,
      storageBytes,
      recallCount: recalls.length,
      autoInjectCount: autoInjects.length,
      autoInjectHitCount: autoInjects.reduce((sum, row) => sum + Number(row.hitCount || 0), 0),
      autoInjectWithHits: autoInjects.filter((row) => Number(row.hitCount || 0) > 0).length,
      filteredRuntimeInjections: this.events.filter((row) => (
        row.type === 'write-filtered' && row.reason === 'internal-runtime-injection'
      )).length,
      averageRecallMs: recalls.length
        ? Number((recalls.reduce((sum, row) => sum + Number(row.durationMs || 0), 0) / recalls.length).toFixed(2))
        : 0,
      usage: { ...this.usage },
      llm: { ...this.llmStats },
    }
  }
}

function asText(value) {
  return typeof value === 'string' ? value : JSON.stringify(value ?? '')
}

const RECALL_MEMORY_FIELDS = [
  'id', 'kind', 'subcategory', 'recordType', 'subjectType', 'summary', 'evidence',
  'sourceTurnIds', 'sourceSessionId', 'occurredAt', 'recordedAt', 'lastRecalledAt',
  'factKey', 'claimType', 'epistemicStatus', 'status', 'writePriority', 'context',
]

function compactMemory(memory, context = []) {
  // Older rows may lack fields; keep the tool output lossless without changing the stored row.
  return Object.fromEntries(RECALL_MEMORY_FIELDS.map((field) => [
    field,
    field === 'context' ? context : memory[field] ?? null,
  ]))
}

function compactRecallHits(hits, contextForMemory = () => []) {
  return hits.map(({ memory, ...hit }) => ({
    ...hit,
    memory: compactMemory(memory, contextForMemory(memory)),
  }))
}

function output(value) {
  return {
    schema: { type: 'object', additionalProperties: true },
    render: (_args, result) => [{ type: 'text', text: JSON.stringify(result, null, 2) }],
  }
}

function sessionFor(exec) {
  return exec?.agent?.session ?? null
}

function sessionIdFor(exec, args) {
  return args.sessionId || sessionFor(exec)?.id || exec?.agent?.id || 'manual'
}

function createDshLlmAdapter(ctx, config = {}) {
  if (!ctx?.llm?.stream) return null
  const model = config.llmModel || 'deepseek-flash'
  const provider = config.llmProvider || 'deepseek-official'
  return {
    async chatJson(messages, options = {}) {
      const request = {
        provider,
        model: options.model || model,
        messages: messages.map((item) => ({
          role: item.role,
          content: Array.isArray(item.content)
            ? item.content
            : [{ type: 'text', text: String(item.content ?? '') }],
        })),
        temperature: options.temperature ?? 0,
        maxTokens: options.maxTokens ?? 800,
        ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
      }
      const collect = async () => {
        let text = ''
        let usage = null
        let finish = null
        const stream = await ctx.llm.stream(request)
        for await (const chunk of stream) {
          if (chunk?.type === 'text-delta') text += String(chunk.text || '')
          if (chunk?.type === 'usage') usage = chunk.usage || chunk
          if (chunk?.type === 'finish') finish = chunk.reason || null
        }
        return { text, usage, finish }
      }
      let attempt = await collect()
      try {
        return { ...attempt, value: parseJsonLoose(attempt.text), model: request.model }
      } catch (firstError) {
        attempt = await collect()
        try {
          return { ...attempt, value: parseJsonLoose(attempt.text), model: request.model, retried: true }
        } catch {
          throw firstError
        }
      }
    },
  }
}

/**
 * 记忆库落在哪：作为正式 DSH 插件，默认位置必须稳。
 *
 * 以前默认是 `process.cwd()/.companion-memory`，换个工作区就是另一个记忆库，
 * 同一个 profile 里跑两间房会得到两套记忆。现在按下面的顺序定：
 *   1. config.root 是绝对路径 → 照用（想放到某个工作区里就这样写）
 *   2. config.root 以 ~ 开头 → 展开到家目录
 *   3. config.root 是相对路径 → 按 DSH_HOME 解析，不跟会话 cwd 走
 *   4. 没配 → $DSH_HOME/companion-memory，没有 DSH_HOME 就 ~/.dsh/companion-memory
 */
function resolveMemoryRoot(configured) {
  const raw = String(configured ?? '').trim()
  const dshHome = String(process.env.DSH_HOME ?? '').trim() || join(homedir(), '.dsh')
  if (!raw) return resolve(dshHome, 'companion-memory')
  if (raw === '~') return homedir()
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return resolve(homedir(), raw.slice(2))
  }
  if (isAbsolute(raw)) return resolve(raw)
  return resolve(dshHome, raw)
}

function createOpenAiCompatibleLlmAdapter({ baseUrl, apiKey, model }) {
  const endpoint = `${String(baseUrl || '').replace(/\/+$/u, '')}/chat/completions`
  return {
    async chatJson(messages, options = {}) {
      const requestBody = {
        model: options.model || model,
        messages: messages.map((item) => ({
          role: item.role,
          content: Array.isArray(item.content)
            ? item.content.map((part) => (part?.type === 'text' ? String(part.text ?? '') : '')).join('\n')
            : String(item.content ?? ''),
        })),
        temperature: options.temperature ?? 0,
        max_tokens: options.maxTokens ?? 1800,
      }
      const collect = async () => {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(requestBody),
        })
        const raw = await response.text()
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${raw.slice(0, 200)}`)
        }
        const parsed = JSON.parse(raw)
        const choice = parsed?.choices?.[0]
        const content = choice?.message?.content
        const text = Array.isArray(content)
          ? content.map((part) => (typeof part === 'string' ? part : String(part?.text ?? ''))).join('\n')
          : String(content ?? '')
        const u = parsed?.usage || null
        const usage = u ? {
          inputTokens: Number(u.prompt_tokens ?? u.input_tokens ?? 0),
          outputTokens: Number(u.completion_tokens ?? u.output_tokens ?? 0),
          totalTokens: Number(u.total_tokens ?? 0),
          cacheReadTokens: Number(u.prompt_tokens_details?.cached_tokens ?? 0),
        } : null
        return { text, usage, finish: choice?.finish_reason ?? null, model: parsed?.model || requestBody.model }
      }
      let attempt = await collect()
      try {
        return { ...attempt, value: parseJsonLoose(attempt.text) }
      } catch (firstError) {
        attempt = await collect()
        try {
          return { ...attempt, value: parseJsonLoose(attempt.text), retried: true }
        } catch {
          throw firstError
        }
      }
    },
  }
}

function createDynamicLlmAdapter(dshAdapter, getConfig) {
  return {
    async chatJson(messages, options = {}) {
      const cfg = getConfig?.()
      if (cfg?.mode === 'custom' && cfg.baseUrl && cfg.apiKey && cfg.model) {
        return createOpenAiCompatibleLlmAdapter(cfg).chatJson(messages, options)
      }
      if (!dshAdapter) throw new Error('当前宿主未提供默认模型通道')
      return dshAdapter.chatJson(messages, options)
    },
  }
}

async function apply(ctx, config = {}) {
  const followLlm = createDshLlmAdapter(ctx, config)
  const engineRef = { current: null }
  const dynamicLlm = createDynamicLlmAdapter(followLlm, () => engineRef.current?.llmConfig)
  const engine = await new MemoryEngine(
    resolveMemoryRoot(config.root),
    config.maxRecall || 6,
    {
      ...config,
      timezone: config.timezone || 'Asia/Shanghai',
      llm: followLlm ? dynamicLlm : null,
      followLlm,
      llmEveryTurns: config.llmEveryTurns ?? 6,
      llmDailyOnly: config.llmDailyOnly ?? Boolean(followLlm),
      autoSessionHandoff: config.autoSessionHandoff ?? true,
      enablePinnedCore: config.enablePinnedCore ?? true,
    },
  ).init()
  engineRef.current = engine
  if (!engine.llm && engine.llmConfig?.mode === 'custom' && engine.llmConfig.baseUrl && engine.llmConfig.apiKey && engine.llmConfig.model) {
    engine.llm = dynamicLlm
    engine.llmDailyOnly = config.llmDailyOnly ?? true
  }
  const latestQuery = new Map()
  const assistantSeq = new Map()
  let consoleDisposed
  const ensureConsole = () => {
    if (consoleDisposed !== undefined) return
    const webServer = ctx.get('webServer')
    if (!webServer || !ctx.get('connection')) return
    consoleDisposed = registerMemoryConsoleRoutes({ ctx, engine })
  }
  ensureConsole()
  try {
    ctx.inject(['webServer', 'connection'], () => ensureConsole())
  } catch {
    // Headless compositions do not mount a web server; the memory tool still works.
  }

  ctx.systemPrompt.section({
    name: 'companion-memory-guidance',
    order: (ctx.systemPrompt.getSectionOrder('TOOLS_SDK') ?? 5000) + 10,
    text: [
      '你有伴生记忆。系统每轮会自动把相关回忆放到上下文里，平时自然聊就行，不用反复查 recall。',
      '遇到值得长期记下来的事，直接用 companion_memory(action="remember") 记进长期层，不用等提醒：',
      '- 对方明确说「记住」「以后」「别忘了」，或纠正你记错的事实（如「以后自称用鱼鱼」「饺子是韭菜鸡蛋馅不是白米饭馅」）；',
      '- 透露长期稳定的偏好、作息、称呼、家里的人或宠物（如「家里有两只猫，一只英短一只奶牛猫」「作息是夜猫子别反复催睡」）；',
      '- 有纪念意义的事或认真许下的约定（如「11-24 定成生日」「第一次一起看发射」）。',
      '随口寒暄、临时情绪、开玩笑吹牛不用写进长期层，后台会自动整理成 7 天日常记忆。',
      '工具可用性以本回合工具清单和本回合调用结果为准；历史回合出现过的拒绝或白名单错误，不代表工具当前仍不可用。如果 companion_memory 在本回合工具清单中，该记时直接尝试调用；只有本次调用返回失败，才能说这次没有写入；只有本次调用返回成功写入回执（例如 stored=true 且带有记忆 ID），才能说内容已写入长期记忆，嘴上答应或复述不算存下来。',
      '主动 recall 返回的 context 是来源对话旁证，不是记忆事实；evidence 才是保存的原话。问起以前的事却没有相符记忆时，直接说记不清或无法确认，不要把猜的当回忆；遇到「还是那样」「上次那套」等指代又缺少线索时，简短问一句指哪件，不盲搜 recall，也不把偏好当成发生过的事。对方明确纠正或要求忘掉时，以最新要求为准。',
      ...(engine.dailyNotePath && engine.enableDailyNoteAppendTool
        ? ['记录今日随手笔记时只用 daily_note_append 工具追加，不要整篇读写覆盖原文件。']
        : []),
    ].join('\n'),
  })
  ctx.systemPrompt.context({
    name: 'companion-memory-daily-notes',
    order: (ctx.systemPrompt.getContextOrder('HARNESS_SOURCE') ?? 200) + 15,
    text: ({ scope }) => {
      const id = scope?.session?.id || scope?.id
      return latestQuery.get(id)?.dailyNotes || engine.dailyNoteHandoffBlock() || ''
    },
    required: false,
  })
  ctx.systemPrompt.context({
    name: 'companion-memory-recall',
    order: (ctx.systemPrompt.getContextOrder('HARNESS_SOURCE') ?? 200) + 20,
    text: ({ scope }) => {
      const id = scope?.session?.id || scope?.id
      return latestQuery.get(id)?.context || ''
    },
    required: false,
  })

  ctx.tools.register({
    name: 'companion_memory',
    description: '伴生长期记忆工具。remember：写入重要事实/偏好/关系/纪念/纠正到长期层；recall：主动检索回忆（返回原话 evidence 与来源对话旁证 context）；confirm_recall：用户确认后强化；list/explain：查看列表与来源详情；correct/forget/restore：纠正、分级删除（保留原始对话）与恢复；stats/consolidate：统计与整理。',
    parameters: {
      action: { type: 'string', required: true, enum: ['remember', 'recall', 'confirm_recall', 'list', 'explain', 'correct', 'forget', 'restore', 'stats', 'consolidate'] },
      text: { type: 'string', description: '要记住的内容或查询文本' },
      kind: {
        type: 'string',
        enum: ['fact', 'preference', 'relationship', 'emotion', 'commitment', 'event'],
        description: '记忆类型：事实/偏好/关系/情绪/承诺/事件',
      },
      query: { type: 'string', description: 'recall 查询词' },
      confirmationTurnId: { type: 'string' },
      memoryId: { type: 'string' },
      memoryIds: { type: 'json' },
      sessionId: { type: 'string' },
      patch: { type: 'json' },
      includeDeleted: { type: 'boolean', description: 'list 时是否包含已软删除记忆，默认 false' },
      hard: { type: 'boolean', description: '等价于 deletionMode=purge（仅清条目，保留原始对话与备份）' },
      deletionMode: { type: 'string', enum: ['soft-delete', 'recall-block', 'export-exclude', 'purge'], description: '删除档位：软删除/阻断召回/排除导出/清除条目（均保留原始对话）' },
    },
    output: output({}),
    async execute(args, exec) {
      const sessionId = sessionIdFor(exec, args)
      if (args.action === 'remember') return engine.ingest({
        sessionId,
        speaker: 'user',
        text: asText(args.text),
        sourceKey: `tool:${sessionId}:${randomUUID()}`,
        writePriority: 'priority',
        forcedKind: args.kind || 'fact',
        writeMode: 'manual',
      })
      if (args.action === 'recall') {
        return {
          hits: compactRecallHits(
            await engine.recall(asText(args.query || args.text), sessionId),
            (memory) => engine.contextForMemory(memory),
          ),
        }
      }
      if (args.action === 'confirm_recall') {
        const memoryIds = Array.isArray(args.memoryIds)
          ? args.memoryIds
          : args.memoryId
            ? [args.memoryId]
            : []
        const confirmationTurnId = args.confirmationTurnId || engine.turns
          .filter((turn) => turn.sessionId === sessionId && turn.speaker === 'user')
          .at(-1)?.id
        return {
          confirmed: await engine.confirmRecall(memoryIds, {
            query: args.query || null,
            sessionId,
            confirmationTurnId,
          }),
        }
      }
      if (args.action === 'list') return { memories: engine.list(Boolean(args.includeDeleted)) }
      if (args.action === 'explain') return engine.explain(args.memoryId)
      if (args.action === 'correct') return engine.correct(args.memoryId, args.patch || {})
      if (args.action === 'forget') {
        return engine.forget(args.memoryId, Boolean(args.hard), args.deletionMode || null)
      }
      if (args.action === 'restore') return engine.restore(args.memoryId)
      if (args.action === 'stats') return engine.stats()
      if (args.action === 'consolidate') {
        const local = await engine.consolidate()
        const llmResult = args.sessionId && engine.llm ? await engine.consolidateSession(args.sessionId) : null
        return { local, llm: llmResult }
      }
      throw new Error(`unknown action: ${args.action}`)
    },
  })

  if (engine.dailyNotePath && engine.enableDailyNoteAppendTool) {
    ctx.tools.register({
      name: 'daily_note_append',
      description: '往《今天好玩的事》每日随手笔记末尾安全追加一段话（自动对齐今天日期并加时间戳，不覆盖原文件）。记录随手笔记只用这个工具，不要整篇读写文件。',
      parameters: {
        text: { type: 'string', required: true, description: '要追加的一段随手记内容（无需手写日期和时间戳）' },
      },
      output: output({}),
      async execute(args) {
        return engine.appendDailyNote(asText(args.text), { via: 'tool' })
      },
    })
  }

  const pendingQqCalls = new WeakMap()
  const pendingQqSendCalls = new WeakMap()
  const pendingQqWrites = new WeakMap()
  const ingestQq = (sessionId, parentSessionId, message, occurredAt) => engine.ingest({
    sessionId,
    parentSessionId,
    speaker: 'user',
    text: message.text,
    sourceKey: `snapshot:${sessionId}:${message.messageId}`,
    occurredAt,
    historicalTimeBasis: occurredAt ? 'snapshot-captured-at' : undefined,
    writeMode: 'auto',
  })
  const disposeSessionEvent = ctx.on('session/event', (session, event) => {
    const data = event.data
    if (event.type === 'turn/end') {
      pendingQqCalls.delete(session)
      pendingQqSendCalls.delete(session)
      return
    }
    if (event.type === 'tool/call' && data.name === QQ_WAIT_TOOL) {
      let calls = pendingQqCalls.get(session)
      if (!calls) pendingQqCalls.set(session, calls = new Map())
      calls.set(data.callId, { turn: data.turn, step: data.step })
      return
    }
    if (event.type === 'tool/call' && data.name === QQ_SEND_MESSAGE_TOOL) {
      let calls = pendingQqSendCalls.get(session)
      if (!calls) pendingQqSendCalls.set(session, calls = new Map())
      let args
      try {
        args = JSON.parse(data.arguments || '{}')
      } catch {
        return
      }
      calls.set(data.callId, {
        turn: data.turn,
        step: data.step,
        messages: qqSendMessages(args.messages ?? args.message ?? args.text ?? args.content),
      })
      return
    }
    if (event.type !== 'tool/result' || event.surfaceOp !== 'append') return
    const calls = pendingQqCalls.get(session)
    const callId = data.message?.toolCallId
    const sendCalls = pendingQqSendCalls.get(session)
    const sendCall = sendCalls?.get(callId)
    if (sendCall && sendCall.turn === data.turn && sendCall.step === data.step) {
      sendCalls.delete(callId)
      const resultMessage = data.message
      const resultText = textOfContent(resultMessage?.content)
      let result
      try {
        result = JSON.parse(resultText)
      } catch {
        result = null
      }
      if (!resultMessage?.isError
        && result?.ok === true
        && result.failed === 0
        && result.sent === sendCall.messages.length
        && sendCall.messages.length > 0) {
        const observedAt = new Date(event.time).toISOString()
        const parentSessionId = session.header?.parentSession || null
        const write = (pendingQqWrites.get(session) ?? Promise.resolve()).then(async () => {
          for (const [index, text] of sendCall.messages.entries()) {
            await engine.ingest({
              sessionId: session.id,
              parentSessionId,
              speaker: 'assistant',
              text,
              sourceKey: `qq-send:${session.id}:${callId}:${index}`,
              sourceKind: 'qq-outbound-message',
              occurredAt: observedAt,
              writeMode: 'context-only',
            })
          }
        })
        pendingQqWrites.set(session, write.catch(() => {}))
        return write
      }
      return
    }
    const call = calls?.get(callId)
    if (!call || call.turn !== data.turn || call.step !== data.step) return
    calls.delete(callId)
    const messages = qqWaitResultMessages(data.message)
    if (!messages.length) return
    const observedAt = new Date(event.time).toISOString()
    const parentSessionId = session.header?.parentSession || null
    const write = (pendingQqWrites.get(session) ?? Promise.resolve()).then(async () => {
      for (const message of messages) await ingestQq(session.id, parentSessionId, message, observedAt)
    })
    // The host logs failures from the observer; checkpoints wait without failing the chat.
    pendingQqWrites.set(session, write.catch(() => {}))
    return write
  })
  const disposeSessionFlush = ctx.on('session/flush', (session) => pendingQqWrites.get(session))

  const disposePreStep = ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    const session = sessionFor({ agent })
    const sessionId = session?.id || agent?.id || 'unknown'
    const parentSessionId = session?.header?.parentSession || null
    await pendingQqWrites.get(session)
    const userMessages = messages.filter((item) => item?.source?.kind === 'user')
    const isWakeupTurn = userMessages.some((item) => /【当前唤醒】/u.test(messageText(item)))
    const queryParts = []
    for (const item of userMessages) {
      const text = messageText(item)
      if (!text) continue
      const snapshot = runtimeSnapshotMessages(text)
      if (snapshot) {
        for (const message of snapshot) {
          await ingestQq(sessionId, parentSessionId, message)
          queryParts.push(message.text)
        }
        continue
      }
      await engine.ingest({
        sessionId,
        parentSessionId,
        speaker: 'user',
        text,
        sourceKey: `user:${sessionId}:${item.id}`,
        writeMode: 'auto',
      })
      queryParts.push(text)
    }
    const latestSessionUserTurn = engine.turns
      .filter((turn) => turn.sessionId === sessionId
        && turn.speaker === 'user'
        && !turn.sourceKey?.startsWith('tool:')
        && !isRuntimeInjection(turn.text, turn.speaker))
      .at(-1)
    const query = latestSessionUserTurn?.text || queryParts.at(-1) || ''
    const guarded = async (label, fn) => {
      try {
        return await fn()
      } catch (error) {
        await engine.append('metrics.jsonl', {
          at: now(),
          kind: 'pre-step-error',
          label,
          error: String(error?.message || error).slice(0, 240),
        }).catch(() => {})
        return ''
      }
    }
    const baseContext = query ? await guarded('context', () => engine.context(sessionId, query, { includeDailyNotes: false })) : ''
    if (!query && (engine.dailyNotePath || engine.dailyNotesArchiveDir)) {
      await guarded('daily-notes-refresh', () => engine.refreshDailyNotesCache())
    }
    const dailyNotes = (engine.dailyNotePath || engine.dailyNotesArchiveDir)
      ? engine.dailyNoteHandoffBlock()
      : ''
    const wakeupReminder = isWakeupTurn && engine.dailyNotePath
      ? await guarded('daily-note-reminder', () => engine.dailyNoteWakeupReminder(sessionId))
      : ''
    latestQuery.set(sessionId, {
      query,
      dailyNotes,
      context: [baseContext, wakeupReminder].filter(Boolean).join('\n\n'),
    })
    return next()
  })

  const disposeTurnStopping = ctx.on('agent/turn-stopping', async ({ agent }) => {
    const session = sessionFor({ agent })
    if (!session) return
    const sessionId = session.id
    await pendingQqWrites.get(session)
    const lastSeq = assistantSeq.get(sessionId) ?? -1
    for (const event of session.snapshotEvents()) {
      if (event.seq <= lastSeq || event.type !== 'assistant/message') continue
      const text = messageText(event.data?.message || event.data)
      const sourceKey = `assistant:${sessionId}:${event.seq}`
      const saved = text ? await engine.ingest({
        sessionId,
        parentSessionId: session.header?.parentSession || null,
        speaker: 'assistant',
        text,
        sourceKey,
        writeMode: 'auto',
      }) : null
      if (!text || saved?.stored) await engine.recordUsage(event.data?.usage, sourceKey)
    }
    assistantSeq.set(sessionId, session.seq)
    await engine.consolidate()
    if (engine.llm
      && engine.pendingConsolidationTurns(sessionId).length >= engine.llmEveryTurns
      && await engine.shouldRunSessionConsolidation()) {
      await engine.consolidateSession(sessionId)
    }
    if (engine.llm && engine.dailyNotesArchiveDir) {
      if (engine.dailyNoteAutoDraftMode !== 'off') {
        await engine.generateAutoDailyNoteDraftsIfNeeded().catch(() => {})
      }
      await engine.scanArchivedDailyNotes().catch(() => {})
    }
  })

  return () => {
    consoleDisposed?.()
    disposeSessionEvent()
    disposeSessionFlush()
    disposePreStep()
    disposeTurnStopping()
  }
}

export {
  apply,
  inject,
  name,
  MemoryEngine,
  freshness,
  strength,
  compactMemory,
  compactRecallHits,
  segmentTokens,
}
