/**
 * Deterministic, zero-model-cost voice command hygiene for continuous listening.
 *
 * The always-on microphone sees three kinds of non-commands besides real tasks:
 * backchannels/fillers ("嗯", "好的", "可以"), media/silence ASR hallucinations
 * ("谢谢观看", "请订阅点赞…"), and additional instructions spoken while a turn is
 * already running. The first two must never start a turn; the last should normally
 * be queued for the running turn's safe boundary instead of cancelling it.
 *
 * No network, no model, no audio: pure text rules so they are cheap and testable.
 */
import { normalizeUtterance } from './dismiss.ts'

export type VoiceRouteAction = 'interject' | 'queue' | 'ignore' | 'stop'

export interface VoiceRouteDecision {
  readonly action: VoiceRouteAction
  /** Cleaned text to send/queue. Absent when nothing should be sent. */
  readonly text?: string
  readonly reason?: string
}

export type VoiceUtteranceKind = 'ignore' | 'stop' | 'interrupt' | 'command'

export interface VoiceUtteranceResult {
  readonly action: VoiceUtteranceKind
  readonly text: string
  readonly reason?: string
}

export interface ClassifyUtteranceOptions {
  /** A turn is running or a preempting command is already waiting for turn/end. */
  readonly busy?: boolean
}

/**
 * High-precision phrases produced by ASR on silence or room/media audio. Keep this
 * list narrow: dropping a real instruction is worse than forwarding one odd sentence.
 */
const HALLUCINATION_SOURCE = '(?:谢谢观看|感谢观看|谢谢收看|感谢收看|感谢大家的观看|感谢您的观看|欢迎观看|欢迎订阅|订阅(?:我的|本)?频道|点赞.{0,4}(?:订阅|关注|转发)|一键三连|请不吝点赞(?:订阅|关注|转发|打赏)*支持?|明镜与点点(?:栏目)?|字幕由.{0,16}提供|字幕制作.{0,12}(?:提供|制作)|我们下期再见|下期再见|谢谢大家的支持|thankyouforwatching|thanksforwatching|pleasesubscribe|likesubscribe)'

/** Hallucination matches only when removing them leaves no real instruction behind. */
function isHallucinationOnly(normalized: string): boolean {
  if (normalized.length > 60) return false
  const pattern = new RegExp(HALLUCINATION_SOURCE, 'giu')
  if (!pattern.test(normalized)) return false
  const remainder = normalized.replace(new RegExp(HALLUCINATION_SOURCE, 'giu'), '')
  return remainder.length === 0 || BACKCHANNEL.test(remainder)
}

/** Whole-utterance acknowledgements / filler noises. Normalised (no spaces/punctuation). */
const BACKCHANNEL = new RegExp(
  '^(?:'
  + '嗯+|啊+|呃+|额+|哦+|噢+|喔+|哈+|呵+|嘿+|喂+|哎+|唉+|呐+|咦+|'
  + '好的?|好吧|好呀|好嘞|好滴|好啦|好啊|嗯呐|嗯哼|行吧?|行啦|可以|对|对的|是|是的|'
  + '谢谢|谢谢你|谢了|感谢|多谢|知道了|晓得了|明白了|懂了|了解|收到|没事|没问题|中|'
  + 'OK|okay|ok|alright|allright|right|sure|fine|cool|yes|yep|yup|yeah+|yay|'
  + 'gotit|soundsgood|fair|thanks|thankyou|thx|hmm+|mm+|um+|uh+|'
  + '好的谢谢你|okaythanks|thankyou'
  + ')+$',
  'iu',
)

/**
 * Whole-utterance evaluative asides after seeing a result. These are feedback
 * about the assistant, not a new imperative: forwarding "确实能用。" as a fresh
 * voice command preempts the task that just produced the result. Questions
 * ("确实能用吗") and phrases with an additional request ("确实能用，继续") stay
 * commands because they are not matched as a whole utterance.
 */
const EVALUATIVE_ASIDE = /^(?:确实能用|确实可以用了?|确实不错|真的不错|挺好用的?|很好用|真好用|真棒|真厉害|好厉害|太棒了?|挺快的?|还不错)(?:啊|呀|吧|哦)?$/iu

/**
 * Spoken stutters that are pure disfluency, never meaningful Chinese reduplication.
 * Restricting the closed list keeps "看看", "想想", "研究研究" and similar real words intact.
 */
const STUTTER_TOKEN = /((?:这个|那个|这种|那种|我们|你们|他们|咱们|然后|就是|因为|所以|但是|可是|不过|还有|或者|以及|其实|就是说))\1+/giu

/** Trailing hesitation/backchannel noise is only trimmed when clearly set off from the command. */
const TRAILING_NOISE = /(?:[\s，,。.、；;：:！!？?~～]+)(?:(?:嗯+|啊+|呃+|额+|哦+|噢+|喔+|唉+|哎+|诶+|yeah+|yep|yup|okay|ok|alright|right|sure|hmm+|mm+|um+|uh+)[\s，,。.、；;：:！!？?~～]*)+$/iu

/**
 * Repair only unambiguous ASR slips. Deliberately tiny and domain-specific: semantic
 * rewriting belongs to the model, not to a regex. "hello点TXT" is the way Chinese
 * speakers naturally dictate a filename; "从头不放" is an observed ASR homophone
 * for "从头播放" (negative "不放" is not grammatical with "从头" in this context).
 */
function repairVoiceDictation(text: string): string {
  return text
    .replace(/([A-Za-z0-9_-]+)点(txt|md|markdown|docx?|xlsx?|pptx?|pdf|jpe?g|png|gif|webp|bmp|json|ya?ml|toml|ini|log|csv|tsx?|jsx?|mjs|cjs|html?|css|scss|vue|py|java|cpp|zip|rar|7z|exe|bat|ps1|mp[34]|wav|mov|mkv|avi)(?![A-Za-z0-9])/giu, (_m, stem: string, ext: string) => `${stem}.${ext}`)
    .replace(/从头不放(?=\s*(?:吧|啊|呀|。|！|!|$))/gu, '从头播放')
    // Observed mixed-script ASR truncation of the common "继续". Whole-word
    // only: "继u。" -> "继续。"; ordinary Latin identifiers are untouched.
    .replace(/^继u(?=$|[\s，,。.、；;：:！!？?~～])/iu, '继续')
}

/** Whole-utterance stop requests. Optional particles are tolerated. */
const STOP_WORDS = new Set([
  '停', '停下', '停下来', '停一下', '停止', '停止任务', '暂停', '暂停一下', '先停', '先停一下',
  '等等', '等一下', '等一等', '先等等', '先等一下', '先暂停', '住手', '先住手', '慢着',
  '别动', '别动了', '别弄', '别弄了', '不要弄了', '别做', '别做了', '不要做了', '别继续了',
  '算了', '算了吧', '取消', '取消吧', '取消任务', '不用了', '不要了', '不做了',
  '先这样', '先这样吧', '可以了', '行了', '好了', '好了好了', '够了', '够了够了',
  'stop', 'cancel', 'abort', 'halt', 'enough',
])

/** Negated stopping is a request to continue, never a cue to cancel the turn. */
const PROTECTED_NON_STOP = /(?:(?:千万|千万要|千万别|一定|请|务必)?(?:不要|别|勿|不能|不可以)(?:再|先|马上|立即|立刻|轻易|随便|提前|现在)*(?:停下来|停一下|停止|暂停|中止|终止|停下|停)|\b(?:do\s+not|don['’]?t|never|cannot|can['’]?t|won['’]?t)\s+(?:ever\s+)?(?:stop|halt|cancel|abort|pause|quit|end)\b)/giu

/**
 * Explicit correction while busy, anchored to the beginning of a clause after
 * optional polite/filler prefixes. Unanchored cue words misread questions and
 * negated quotations ("why did you stop", "千万不要停止") as cancellation.
 */
const INTERRUPT_CUE = /^(?:(?:请|麻烦|先|赶紧|快|立刻|马上|现在|你|您|给我|喂|嗯|呃|啊|哦|wait|please|ok|okay)[\s，,、]*)*(?:(?<![特区级类分识特性告辨鉴派个])别(?=(?:再|先)?(?:打|开|关|删|改|换|弄|做|动|点|按|保|存|发|调|清|取|加|减|放|缩|继|停|用|切|退|返|选|输|复|粘|下|上|移|拖|画|播|记|写|读|查|找|看|听|说|买|订|付|转))|(?<!要)不要(?!忘|紧|急|担心|害怕|客气|钱)|不用(?!谢|担心|着急|急|怕|客气)|甭|取消|停下|停一下|暂停|停止(?!位置)|(?<!对)不对(?![吗嘛吧？?])|错了|(?<!是)不是(?:这个|这样|那个)(?![吗嘛？?])|改成|改为|换成|换掉|重新(?:来|做|打开|开始|执行|弄|保存|说)|重来|从头|撤销|撤回|回退|先不要|不(?:是|对)了|\b(?:stop|cancel|abort|halt|actually|instead|don['’]?t|do\s+not|wrong|undo|reset|redo|start\s+over|not\s+that)\b)/iu

function hasInterruptCue(text: string): boolean {
  // Remove only the negated stop phrase; any separate correction such as
  // "千万不要停止，改成搜索" must still be allowed to preempt.
  const withoutProtected = text.replace(PROTECTED_NON_STOP, ' ')
  return withoutProtected
    .split(/[，,。；;！!？?\n]+/u)
    .map(clause => clause.trim())
    .some(clause => clause.length > 0 && INTERRUPT_CUE.test(clause))
}

/**
 * Strip leading fillers and courtesy acknowledgements while keeping the actual task.
 * "嗯，把字体放大" -> "把字体放大"; "好的，我觉得可以了，保存" -> "我觉得可以了，保存".
 * A bare "好的"/"嗯"/"可以" becomes empty and is ignored by the classifier.
 */
export function cleanVoiceUtterance(raw: string): string {
  let text = repairVoiceDictation(raw.trim())
  // Stutters such as "这种这种过滤" are transcription noise, not extra requirements.
  text = text.replace(STUTTER_TOKEN, '$1')
  // Leading hesitation sounds are almost always disfluencies, even without punctuation.
  text = text.replace(/^(?:(?:嗯|啊|呃|额|哦|噢|喔|唉|哎|诶)+[\s，,。.、！!？?~～]*)/u, '')
  // Multi-character courtesies only when they are delimited (or the whole utterance).
  for (let pass = 0; pass < 3; pass += 1) {
    const before = text
    text = text.replace(/^(?:好的?|好吧|好呀|好嘞|行吧|行|可以|OK|okay|ok|谢谢|感谢|知道了|明白了|懂了|收到|那个|这个|就是)(?=$|[\s，,。.、！!？?~～])/iu, '')
    text = text.replace(/^[\s，,。.、！!？?~～]+/u, '')
    if (text === before) break
  }
  // Drop trailing "…，嗯。" / "… Yeah yeah." only when set off from the command.
  return text.replace(TRAILING_NOISE, '').trim()
}

function isRepetitionNoise(normalized: string): boolean {
  const chars = Array.from(normalized)
  if (chars.length < 3) return false
  return chars.every((char) => char === chars[0])
}

/**
 * Decide what a final (never partial) ASR transcript means.
 *  - ignore: backchannel, filler, punctuation, media/silence hallucination
 *  - stop: explicit whole-sentence stop request
 *  - interrupt: explicit correction/redirection while busy
 *  - command: normal instruction; the host queues it when busy, sends it when idle
 */
export function classifyVoiceUtterance(raw: string, options: ClassifyUtteranceOptions = {}): VoiceUtteranceResult {
  const original = raw.trim()
  if (!original) return { action: 'ignore', text: '', reason: 'empty' }
  const normalizedOriginal = normalizeUtterance(original)
  if (!normalizedOriginal) return { action: 'ignore', text: '', reason: 'punctuation-only' }
  if (isRepetitionNoise(normalizedOriginal)) {
    return { action: 'ignore', text: original, reason: 'repetition-noise' }
  }
  // Check hallucination on the original normalised text before filler stripping so
  // "感谢观看" is not partially mistaken for a courtesy prefix.
  if (isHallucinationOnly(normalizedOriginal)) {
    return { action: 'ignore', text: original, reason: 'media-hallucination' }
  }
  const cleaned = cleanVoiceUtterance(original)
  const normalized = normalizeUtterance(cleaned)
  if (!normalized) return { action: 'ignore', text: original, reason: 'backchannel' }
  if (BACKCHANNEL.test(normalized)) return { action: 'ignore', text: original, reason: 'backchannel' }
  if (EVALUATIVE_ASIDE.test(normalized)) return { action: 'ignore', text: original, reason: 'evaluative-aside' }
  if (isHallucinationOnly(normalized)) return { action: 'ignore', text: original, reason: 'media-hallucination' }

  if (STOP_WORDS.has(normalized) || STOP_WORDS.has(normalized.replace(/[了吧啊呀啦嘛呢]+$/u, ''))) {
    return { action: 'stop', text: cleaned }
  }
  if (options.busy && hasInterruptCue(cleaned)) {
    return { action: 'interrupt', text: cleaned }
  }
  return { action: 'command', text: cleaned }
}

export interface PendingVoicePrompt {
  readonly text: string
  readonly key: string
  readonly sessionId?: string
  /** Screenshot attached when this utterance was spoken (if any). */
  readonly lassoId?: string
}

/** Add one queued follow-up, dropping exact duplicates and bounding the queue at 8. */
export function appendQueuedVoice(queue: PendingVoicePrompt[], item: PendingVoicePrompt): boolean {
  const trimmed = item.text.trim()
  const normalized = normalizeUtterance(trimmed)
  if (!normalized || queue.length >= 8) return false
  if (queue.some((queued) => normalizeUtterance(queued.text) === normalized)) return false
  queue.push({ ...item, text: trimmed })
  return true
}

/**
 * Consume the queue for one session. Additive voice fragments become ONE follow-up
 * user turn separated by newlines, so each addition does not cost an extra model turn.
 * Items from a previous session are returned in `keys` only so the caller can drop
 * their optimistic bubbles; their text is never submitted.
 */
export function takeQueuedVoice(
  queue: PendingVoicePrompt[],
  sessionId: string | undefined,
): { text: string; keys: string[]; lassoIds: string[] } | undefined {
  if (queue.length === 0) return undefined
  const items = queue.splice(0)
  const same = items.filter((item) => item.sessionId !== undefined && item.sessionId === sessionId)
  if (same.length === 0) return undefined
  const lassoIds = [...new Set(same.flatMap((item) => item.lassoId === undefined || item.lassoId === '' ? [] : [item.lassoId]))]
  return {
    text: same.map((item) => item.text).join('\n'),
    keys: items.map((item) => item.key),
    lassoIds,
  }
}

/** True when the exact normalised text is already waiting (prevents ASR duplicate submits). */
export function queueContainsVoice(queue: readonly PendingVoicePrompt[], text: string): boolean {
  const normalized = normalizeUtterance(text)
  return normalized.length > 0 && queue.some((item) => normalizeUtterance(item.text) === normalized)
}
