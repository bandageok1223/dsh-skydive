import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import { createTestSession, mountCoreToolsRuntime } from './fixtures/dsh-runtime.ts'
import { createLassoSeedStore } from '../src/lasso.ts'
import { apply as applyLassoStep } from '../src/lasso-step.ts'

class CatalogAdapter extends LlmAdapter {
  constructor(private readonly image: boolean) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      inputModalities: this.image ? ['text', 'image'] : ['text'],
    })
  }

  override stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    throw new Error('lasso-step tests never stream')
  }
}

const homes: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true })
})

function agent(model: string): Agent {
  const session = createTestSession(SessionId(`lasso-step-${model}`))
  return { id: session.id, session, options: { provider: 'visual', model } } as Agent
}

async function setup(image: boolean) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-lasso-step-'))
  homes.push(home)
  const ctx = new Context()
  contexts.push(ctx)
  await mountCoreToolsRuntime(ctx)
  await ctx.plugin(LocalAttachmentStore, { dshHome: home })
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(['visual'], new CatalogAdapter(image))
  const seeds = createLassoSeedStore()
  ctx.provide('computerUseLassoSeed', seeds)
  applyLassoStep(ctx)
  return { ctx, seeds }
}

const user = createUserMessage({
  content: [{ type: 'text', text: '删除我圈出来的这个文件。' }],
  source: { kind: 'user' },
})

function preStep(ctx: Context, owner: Agent) {
  return agentEvents(ctx, owner).waterfall(
    'agent/pre-step',
    { messages: [user], turn: 1, step: 1, signal: new AbortController().signal },
    () => Promise.resolve({ kind: 'enter' as const, messages: [user] }),
  )
}

describe('Skydive pending-lasso pre-step consumer', () => {
  it('attaches the pending circled screenshot to the user turn for an image-capable route and consumes it once', async () => {
    const { ctx, seeds } = await setup(true)
    const owner = agent('vision')
    seeds.set(owner.session.id, {
      screen: { index: 0, bounds: { x: 0, y: 0, width: 800, height: 600 }, scale: 2 },
      foreground: { appName: 'Explorer' },
      image: { attachmentId: 'att-circled-file' as never, mediaType: 'image/png', bytes: 321, width: 320, height: 180 },
    })
    const decision = await preStep(ctx, owner)
    expect(decision.kind).toBe('enter')
    if (decision.kind !== 'enter') return
    expect(decision.messages).toHaveLength(2)
    const notice = decision.messages[1]
    expect(notice?.source).toMatchObject({ kind: 'computer-use', form: 'notice', summary: 'Lasso selection attached' })
    expect(notice?.content.some(block => block.type === 'image')).toBe(true)
    expect(notice?.content.some(block =>
      block.type === 'text' && 'text' in block && block.text.includes('The user circled the bright region in this screenshot'),
    )).toBe(true)
    expect(seeds.peek(owner.session.id)).toBeUndefined()

    const nextTurn = await preStep(ctx, owner)
    expect(nextTurn.kind).toBe('enter')
    if (nextTurn.kind === 'enter') expect(nextTurn.messages).toHaveLength(1)
  })

  it('appends nothing when no seed is pending', async () => {
    const noSeed = await setup(true)
    const fresh = await preStep(noSeed.ctx, agent('vision'))
    expect(fresh.kind).toBe('enter')
    if (fresh.kind === 'enter') expect(fresh.messages).toHaveLength(1)
  })
})
