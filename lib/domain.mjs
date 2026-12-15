import { createHash } from 'node:crypto'

export const DAY = 86_400_000
export const SUBJECTS = ['user', 'zhiyu', 'shared']
export const CATEGORIES = ['identity', 'preference', 'relationship', 'boundary', 'habit', 'milestone']
export const RECALL_KIND = 'companion-memory-recall'
export const CORE_LIMIT = 35
export const CORE_USER_CHARS = 1100
export const CORE_SHARED_CHARS = 1500
export const CORE_CHARS = CORE_USER_CHARS + CORE_SHARED_CHARS
export const CORE_ITEM_CHARS = 1498
export const TAG_STOP = new Set('爸爸 小鱼 沈知鱼 亲爱 我们 他们 今天 昨天 明天 最近 开心 快乐 哈哈 感觉 一起 事情 生活 日常 内容 现在 已经 什么 一点 这个 那个 喜欢 可以 不过 知道 真的 觉得 记得 回忆 乌龙 乌龙辟谣 辟谣 翻车 吐槽 记录 日记 测试 案例 事件 反馈 教训 笔记 杂谈 behavior jsonl notes daily'.split(' '))
const SUBJECT_PREFIX = new Set('user zhiyu shared 爸爸 用户 主人 他 小鱼 沈知鱼 我 共同 家庭'.split(' '))
const WATER = new Set('嗯 嗯嗯 哦 噢 好 好的 好呀 好啊 行 收到 ok k 早 早安 晚安 在吗 来了 哈哈 呵呵 草 6'.split(' '))
const RELATIVE = /今天|昨天|前天|明天|后天|今晚|昨晚|刚才|刚刚|最近|这几天|这两天|(?:上|这|下)(?:周|星期|个月|月)|前年|去年|今年|明年|(?:\d+|[一二两三四五六七八九十几]+)\s*(?:天|周|个月|年|小时|分钟|秒)(?:以?前|以?后|之前|之后)/u
export const JOKE = /开(?:个|个小)?玩笑|逗你|反话|说着玩|随口(?:一说|说的)|胡说|瞎说|假的(?:啦|哦)|别当真|假如|如果/u
export const INTIMATE_CORE_GUARD = /下体照|私密照|裸照|裸舞|鸡巴|肉棒|小穴|小逼|菊花|阴蒂|阴唇|奶子|乳头|口交|后入|自慰|手淫|做爱|文爱|同房|性交|高潮|射精|内射|情趣|性癖|性欲|调情|亲热|缠绵|脱内裤|不穿内裤|露点|骚话|聊骚|变态父女|捆绑|BDSM/iu
const SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' })
const CLAIM_FILLER = new Set('自己 本人 其实 平时 通常 以前 常常 经常 一般 总是 都是 就是 每次 还是 改成 变成 比较 特别 非常 喜欢 偏爱 爱吃 不爱 不喜欢 讨厌 真的 我自己 吃饭 晚饭 晚餐 早饭 早餐 午饭 午餐 多数 时候 留了 写了 作为'.split(' '))
const NUMERAL = '零一二三四五六七八九'
const NEGATIVE = /不再|不能|不会|不想|不爱|不吃|不用|不装|不走|不在|不喜欢|不支持|不需要|不是|并非|没有|从未|未能|禁止|拒绝|讨厌|失败|翻车|报错|没装上|没跑通/u

export const text = value => typeof value === 'string' ? value.trim() : ''
export const count = value => [...value].length
export const cut = (value, size) => [...value].slice(0, size).join('')
export const hash = value => createHash('sha256').update(value).digest('hex')
export const number = (value, fallback) => Number.isFinite(value) ? value : fallback
export const clamp = (value, min, max) => Math.max(min, Math.min(value, max))
export const asTime = value => typeof value === 'number' ? value : Date.parse(value)
export const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
export const normalize = value => text(value).normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\p{Z}\s\u200b-\u200f\ufe0f]/gu, '')
export const isQuiet = value => {
  const words = normalize(value)
  return !words || WATER.has(words) || /^[哈呵嗯哦噢啊呜嘿呀啦]+$/u.test(words)
}

export function factKey(value, subject) {
  if (!SUBJECTS.includes(subject)) throw new Error('invalid memory subject')
  const body = text(value).normalize('NFKC').replace(/[A-Z]/g, char => char.toLowerCase())
    .replace(/[\s\u200b-\u200f\ufeff]+/gu, '').replace(/[·。:：/_-]+/gu, '.')
    .split('.').filter(Boolean)
  while (SUBJECT_PREFIX.has(body[0])) body.shift()
  const key = `${subject}.${body.join('.')}`
  if (!body.length || count(key) > 160 || !/^[\p{L}\p{N}]+(?:\.[\p{L}\p{N}]+)*$/u.test(key)) throw new Error('invalid fact key')
  return key
}

export function coreText(value) {
  const clean = text(value).replace(/\s+/gu, ' ')
  if (!clean || count(clean) > CORE_ITEM_CHARS || RELATIVE.test(clean)) throw new Error('core memory requires stable text and absolute dates')
  return clean
}

export function tagsFor(values) {
  if (!Array.isArray(values)) return []
  return [...new Set(values.map(normalize).filter(value => count(value) >= 2 && count(value) <= 24 && !TAG_STOP.has(value)))].slice(0, 4)
}

export function lexicalTerms(value) {
  const chunks = text(value).normalize('NFKC').toLowerCase().match(/[a-z][a-z0-9]{1,}|[\p{Script=Han}]{2,}/gu) ?? []
  const terms = new Set(chunks)
  for (const chunk of chunks) {
    if (!/^\p{Script=Han}/u.test(chunk)) continue
    for (const { segment, isWordLike } of SEGMENTER.segment(chunk)) if (isWordLike && segment.length >= 2) terms.add(segment)
  }
  return [...terms].filter(term => !TAG_STOP.has(term))
}

export function claimTerms(value) {
  const words = new Set()
  for (const { segment, isWordLike } of SEGMENTER.segment(text(value).normalize('NFKC').toLowerCase())) {
    if (isWordLike && count(segment) >= 2 && !TAG_STOP.has(segment) && !CLAIM_FILLER.has(segment)) words.add(segment)
  }
  return words
}

function numberLiteral(raw) {
  if (/^\d/u.test(raw)) return String(Number(raw))
  const value = raw.replace(/两/g, '二').replace(/〇/g, '零')
  if (/^[一二三四五六七八][二三四五六七八九]$/u.test(value)) {
    const first = NUMERAL.indexOf(value[0])
    const second = NUMERAL.indexOf(value[1])
    if (second === first + 1) return `${first}~${second}`
  }
  if (!/[十百]/u.test(value)) return [...value].map(char => NUMERAL.indexOf(char)).join('')
  let total = 0
  let digit = 0
  for (const char of value) {
    if (char === '十' || char === '百') {
      total += (digit || 1) * (char === '十' ? 10 : 100)
      digit = 0
    } else digit = NUMERAL.indexOf(char)
  }
  return String(total + digit)
}

export function claimLiterals(value) {
  const raw = text(value).normalize('NFKC').toLowerCase()
  return new Set([
    ...[...raw.matchAll(/(?<![a-z0-9])(?:[a-z]+\d[a-z0-9]*|\d+[a-z]+[a-z0-9]*)/gu)].map(match => match[0]),
    ...[...raw.matchAll(/(?<![a-z0-9])\d+(?:\.\d+)?(?![a-z0-9])/gu)].map(match => numberLiteral(match[0])),
    ...[...raw.matchAll(/([零〇一二两三四五六七八九十百]+)(?=点(?!心|头)|时|分(?!类|析)|岁|天|年|月|只|台|部|张|次|个|顿|元|块|倍|匹|斤|米|路)/gu)]
      .map(match => numberLiteral(match[1])),
  ])
}

export const negativeClaim = value => NEGATIVE.test(normalize(value))

export function negativeTargets(value) {
  const targets = new Set()
  for (const clause of text(value).split(/[，。；！？、,;!?\n]/u)) {
    const matches = [...clause.matchAll(new RegExp(NEGATIVE.source, 'gu'))]
    for (const [index, match] of matches.entries()) {
      const after = clause.slice(match.index + match[0].length, matches[index + 1]?.index)
      const [term] = claimTerms(after)
      if (term) targets.add(term)
    }
  }
  return targets
}

export function samePolarity(left, right) {
  if (negativeClaim(left) !== negativeClaim(right)) return false
  const a = negativeTargets(left)
  const b = negativeTargets(right)
  return !a.size || !b.size || [...a].some(term => [...b].some(other => term.includes(other) || other.includes(term)))
}

export function claimOverlap(value, source) {
  const terms = claimTerms(value)
  const haystack = normalize(source)
  const supported = [...terms].filter(word => haystack.includes(normalize(word)))
  return {
    total: terms.size, matched: supported.length,
    weight: supported.reduce((sum, word) => sum + count(word), 0),
  }
}

export function sameClaimValue(left, right, { linked = false } = {}) {
  if (normalize(left) === normalize(right)) return true
  if (!samePolarity(left, right)) return false
  const a = claimLiterals(left)
  const b = claimLiterals(right)
  if (a.size !== b.size || [...a].some(word => !b.has(word))) return false
  const leftTime = left.match(/凌晨|早上|上午|中午|下午|傍晚|晚上|夜里|半夜/u)?.[0]
  const rightTime = right.match(/凌晨|早上|上午|中午|下午|傍晚|晚上|夜里|半夜/u)?.[0]
  if (leftTime && rightTime && leftTime !== rightTime) return false
  const ab = claimOverlap(left, right)
  const ba = claimOverlap(right, left)
  if (!ab.total || !ba.total) return false
  if (linked) return Math.max(ab.weight, ba.weight) >= 2 && Math.max(ab.matched / ab.total, ba.matched / ba.total) >= 0.5
  return ab.matched / ab.total >= 0.8 && ba.matched / ba.total >= 0.8 && Math.max(ab.weight, ba.weight) >= 2
}

export function clock(zone = 'Asia/Shanghai') {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  function fields(at) {
    return Object.fromEntries(parts.formatToParts(at).map(part => [part.type, part.value]))
  }
  return {
    date(at) { const p = fields(at); return `${p.year}-${p.month}-${p.day}` },
    time(at) { const p = fields(at); return `${p.hour}:${p.minute}` },
    instant(date, time) {
      const wall = Date.parse(`${date}T${time}:00Z`)
      if (!Number.isFinite(wall)) return NaN
      let candidate = wall
      for (let attempt = 0; attempt < 3; attempt++) {
        const p = fields(candidate)
        const seen = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`)
        if (wall === seen) return candidate
        candidate += wall - seen
      }
      return NaN
    },
  }
}

export function dayShift(date, offset) {
  return new Date(Date.parse(date) + offset * DAY).toISOString().slice(0, 10)
}

export function unitVector(values) {
  if ((!Array.isArray(values) && !(values instanceof Float32Array)) || !values.length) throw new Error('invalid embedding')
  let square = 0
  for (const value of values) {
    if (!Number.isFinite(value)) throw new Error('invalid embedding coordinate')
    square += value * value
  }
  if (!Number.isFinite(square) || square <= 0) throw new Error('zero or invalid embedding magnitude')
  const scale = 1 / Math.sqrt(square)
  return Float32Array.from(values, value => value * scale)
}

export function vectorBytes(vector) {
  const bytes = Buffer.allocUnsafe(vector.length * 4)
  for (let i = 0; i < vector.length; i++) bytes.writeFloatLE(vector[i], i * 4)
  return bytes
}

export function readVector(bytes, dimension) {
  if (!bytes || !dimension || bytes.byteLength !== dimension * 4) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const vector = new Float32Array(dimension)
  for (let i = 0; i < dimension; i++) vector[i] = view.getFloat32(i * 4, true)
  return vector
}

export function contentText(message) {
  if (typeof message?.content === 'string') return text(message.content)
  if (!Array.isArray(message?.content)) return ''
  return message.content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n').trim()
}
