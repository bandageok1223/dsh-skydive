import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  appendQueuedVoice,
  classifyVoiceUtterance,
  cleanVoiceUtterance,
  queueContainsVoice,
  takeQueuedVoice,
  type PendingVoicePrompt,
} from '../src/utterance.ts'

describe('voice utterance hygiene (post-ASR, pre-dispatch)', () => {
  it('ignores pure backchannels, hesitation sounds and punctuation without touching real commands', () => {
    for (const text of ['嗯', '嗯嗯', '啊。', '好的', '好吧！', '可以', '行', 'OK', 'okay', '谢谢', '知道了', '嗯～', '...', '？！', 'Yeah.', 'Yeah yeah.', 'Okay. 。 Yeah。', 'okay thanks', 'Alright, got it.', '好的好的，OK。']) {
      assert.equal(classifyVoiceUtterance(text).action, 'ignore', `expected ignore for ${text}`)
    }
    for (const text of ['保存', '停下', '打开Chrome', '把字体放大']) {
      assert.equal(classifyVoiceUtterance(text).action, text === '停下' ? 'stop' : 'command', `expected command for ${text}`)
    }
  })

  it('strips leading fillers and courtesy acknowledgements but keeps the full instruction', () => {
    assert.equal(cleanVoiceUtterance('嗯，把字体放大一点。'), '把字体放大一点。')
    assert.equal(cleanVoiceUtterance('嗯嗯把 hello world 加粗'), '把 hello world 加粗')
    assert.equal(cleanVoiceUtterance('好的，我觉得这样子差不多了，你把它保存好。'), '我觉得这样子差不多了，你把它保存好。')
    assert.equal(cleanVoiceUtterance('可以，打开浏览器。'), '打开浏览器。')
    const observed = '为什么把这个字体呀，hello world这两个单词的字体放大，并且加粗。'
    assert.equal(cleanVoiceUtterance(observed), observed)
    assert.equal(classifyVoiceUtterance('嗯，把这个hello world给字体放大一点吧。').text, '把这个hello world给字体放大一点吧。')
  })

  it('cleans only high-confidence dictation slips, stutters and trailing hesitation', () => {
    assert.equal(cleanVoiceUtterance('打开浏览器，嗯。'), '打开浏览器')
    assert.equal(cleanVoiceUtterance('把这个保存好。 Okay. 。 Yeah。'), '把这个保存好')
    assert.equal(cleanVoiceUtterance('这种这种过滤要改一下。'), '这种过滤要改一下。')
    assert.equal(cleanVoiceUtterance('然后然后打开设置。'), '然后打开设置。')
    assert.equal(cleanVoiceUtterance('看看这个按钮'), '看看这个按钮', 'meaningful reduplication is preserved')
    assert.equal(cleanVoiceUtterance('打开 hello点TXT文件'), '打开 hello.TXT文件')
    assert.equal(cleanVoiceUtterance('帮我从头不放。'), '帮我从头播放。')
    assert.equal(classifyVoiceUtterance(' Yeah. ').action, 'ignore')
    assert.equal(classifyVoiceUtterance('把这个保存好，嗯。').text, '把这个保存好')
  })

  it('drops high-confidence media/silence ASR hallucinations and repetition noise', () => {
    for (const text of ['谢谢观看', '感谢观看！', '请不吝点赞订阅转发打赏支持明镜与点点栏目。', '谢谢收看，我们下期再见。', '字幕由某某提供', 'Thank you for watching.', '啊啊啊啊啊']) {
      assert.equal(classifyVoiceUtterance(text).action, 'ignore', `expected ignore for ${text}`)
    }
    assert.equal(classifyVoiceUtterance('谢谢观看，然后帮我打开设置').action, 'command', 'a real suffix keeps the command')
  })

  it('does not turn an evaluative aside after a completed action into a new task or interruption', () => {
    for (const text of ['确实能用。', '确实能用啊', '确实可以用了', '真的不错。', '挺好用的', '很好用', '真厉害！']) {
      assert.equal(classifyVoiceUtterance(text, { busy: true }).action, 'ignore', `pure evaluative aside: ${text}`)
    }
    for (const text of ['确实能用吗？', '确实能用，继续。', '挺好用的，帮我保存。']) {
      assert.equal(classifyVoiceUtterance(text, { busy: true }).action, 'command', `questions or new intent stay actionable: ${text}`)
    }
    // Field observation: SenseVoice emitted a mixed-script truncation for 继续.
    assert.equal(cleanVoiceUtterance('继u。'), '继续。')
    assert.equal(classifyVoiceUtterance('继u。', { busy: true }).action, 'command')
    assert.equal(cleanVoiceUtterance('继续研究一下'), '继续研究一下', 'does not rewrite ordinary continuation commands')
  })

  it('recognises explicit stop phrases only as whole utterances', () => {
    for (const text of ['停', '停下', '停下来吧', '停一下。', '停止任务', '算了', '取消', '不用了', '先这样吧', '可以了', 'Stop', 'cancel', '够了。', '等等', '等一下。', '先等一下', '慢着']) {
      assert.equal(classifyVoiceUtterance(text, { busy: true }).action, 'stop', `expected stop for ${text}`)
    }
    assert.equal(classifyVoiceUtterance('停止位置放在哪里', { busy: true }).action, 'command')
  })

  it('preempts only explicit corrections/negations while busy', () => {
    for (const text of ['先别打开，改成搜索', '不要保存', '不对，应该点左边', '重新来一次', '换成 Chrome', 'Wait, actually open the other file', "Don't close it", 'Please do not close the window', '不要关闭窗口']) {
      assert.equal(classifyVoiceUtterance(text, { busy: true }).action, 'interrupt', `expected interrupt for ${text}`)
    }
    for (const observed of [
      '然后打开这个hello点TXT文件。',
      '为什么把这个字体呀，hello world这两个单词的字体放大，并且加粗。',
      '可以，我觉得这样子差不多了，你把它保存好，然后返回到我们的桌面，然后再打开我们的谷歌浏览器。',
      '然后把字体再放大一点',
      '特别棒，继续',
      '要不要打开Chrome',
    ]) {
      assert.equal(classifyVoiceUtterance(observed, { busy: true }).action, 'command', `should soft-queue, not preempt: ${observed}`)
    }
    for (const benign of ['识别一下这个按钮', '这个级别不同吗', '区别在哪里', '打开看看对不对', '确认一下是不是这个', '不要紧，先继续', '不用担心，慢慢来']) {
      assert.equal(classifyVoiceUtterance(benign, { busy: true }).action, 'command', `must soft-queue, not preempt: ${benign}`)
    }
    for (const correction of ['别做这个了', '先不要关掉它', '不对，应该点左边']) {
      assert.equal(classifyVoiceUtterance(correction, { busy: true }).action, 'interrupt', `expected explicit correction: ${correction}`)
    }
    // While idle these are ordinary requests, never interrupt decisions.
    assert.equal(classifyVoiceUtterance('改成 Chrome 打开', { busy: false }).action, 'command')
  })

  it('does not cancel a busy turn for negated stopping or questions about stopping', () => {
    for (const text of [
      '千万不要停止', '请不要停止', '能不能不要停止', '别停止', '你刚才为什么停止了？',
      '停止位置不要动', 'do not stop', 'never stop', 'why did you stop?',
    ]) {
      assert.equal(classifyVoiceUtterance(text, { busy: true }).action, 'command', `must not preempt: ${text}`)
    }
    assert.equal(classifyVoiceUtterance('千万不要停止，改成搜索', { busy: true }).action, 'interrupt')
  })

  it('carries the observed multi-utterance task without losing the actionable words', () => {
    const seen = [
      'dep打开我帮我打开我桌面上这个最新的文本文件夹。',
      '然后打开这个hello点TXT文件。',
      '嗯，把这个hello world给字体放大一点吧。',
      '为什么把这个字体呀，hello world这两个单词的字体放大，并且加粗。',
      '可以，我觉得这样子差不多了，你把它保存好，然后返回到我们的桌面，然后再打开我们的谷歌浏览器。',
    ]
    const results = seen.map((text) => classifyVoiceUtterance(text, { busy: true }))
    assert.deepEqual(results.map((item) => item.action), ['command', 'command', 'command', 'command', 'command'])
    assert.match(results[2]?.text ?? '', /^把这个hello world给字体放大一点吧/)
    assert.match(results[4]?.text ?? '', /你把它保存好/)
  })
})

describe('soft follow-up queue', () => {
  let seq = 0
  const item = (text: string, sessionId: string | undefined = 's1'): PendingVoicePrompt => ({ text, key: `k${++seq}`, sessionId })
  it('deduplicates exact text and caps the queue at 8', () => {
    const queue: PendingVoicePrompt[] = []
    assert.equal(appendQueuedVoice(queue, item('保存好')), true)
    assert.equal(appendQueuedVoice(queue, item('保存好。')), false, 'normalised duplicate')
    assert.equal(queueContainsVoice(queue, '保存好！'), true)
    for (let i = 0; i < 7; i += 1) assert.equal(appendQueuedVoice(queue, item(`步骤${i}`)), true)
    assert.equal(queue.length, 8)
    assert.equal(appendQueuedVoice(queue, item('第九条')), false)
  })

  it('joins additive fragments into ONE newline-separated next turn', () => {
    const queue: PendingVoicePrompt[] = []
    appendQueuedVoice(queue, item('把它保存好', 's1'))
    appendQueuedVoice(queue, item('然后回到桌面', 's1'))
    appendQueuedVoice(queue, item('再打开 Chrome', 's1'))
    const taken = takeQueuedVoice(queue, 's1')
    assert.deepEqual(taken?.keys.length, 3)
    assert.equal(taken?.text, '把它保存好\n然后回到桌面\n再打开 Chrome')
    assert.equal(queue.length, 0)
    assert.equal(takeQueuedVoice(queue, 's1'), undefined)
  })

  it('carries unique screenshot ids with queued voice fragments in order', () => {
    const queue: PendingVoicePrompt[] = []
    appendQueuedVoice(queue, { ...item('看看这张图', 's1'), lassoId: 'shot-a' })
    appendQueuedVoice(queue, { ...item('把里面的数字抄出来', 's1'), lassoId: 'shot-a' })
    appendQueuedVoice(queue, { ...item('再对比新圈出来的这张', 's1'), lassoId: 'shot-b' })
    const taken = takeQueuedVoice(queue, 's1')
    assert.deepEqual(taken?.lassoIds, ['shot-a', 'shot-b'], 'deduplicated in spoken order so the caller can pick the newest')
    assert.equal(taken?.text, '看看这张图\n把里面的数字抄出来\n再对比新圈出来的这张')
    appendQueuedVoice(queue, item('纯文字', 's1'))
    assert.deepEqual(takeQueuedVoice(queue, 's1')?.lassoIds, [])
  })

  it('drops stale-session text while returning all keys for optimistic-bubble cleanup', () => {
    const queue: PendingVoicePrompt[] = []
    appendQueuedVoice(queue, item('旧会话补充', 'old'))
    appendQueuedVoice(queue, item('新会话补充', 'new'))
    const taken = takeQueuedVoice(queue, 'new')
    assert.equal(taken?.text, '新会话补充')
    assert.equal(taken?.keys.length, 2)
    assert.equal(queue.length, 0)
  })
})
