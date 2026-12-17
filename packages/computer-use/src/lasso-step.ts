/**
 * Thin preset plugin that delivers a circled screenshot to the model with the
 * next user turn. The full vendored Computer Use plugin is no longer mounted
 * (the official ui-cua runtime provides cua_run_code), but the lasso seed store
 * is still filled by the skydive host and must be consumed here in agent/pre-step.
 *
 * This row deliberately registers ONLY the pending-lasso consumer: it creates
 * no GUI tools and performs no live capture when no seed is waiting.
 */

import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'computer-use': { kind: 'computer-use' } & ContextFormed
  }
}

import { coordinateModeOf, rememberObservation } from './coordinate-mode.ts'
import { lassoFirstFrameNotice, type LassoSeedStore } from './lasso.ts'
import { observationContent, type ObservedScreen } from './observe.ts'
import { routeAcceptsImages } from './route.ts'
import { isDesktopSelectionTurn } from './selection-turn.ts'

/** Cordis plugin name. */
export const name = 'skydive-lasso-step'

/**
 * Register the pending-lasso first-frame consumer for this preset.
 * @param ctx - preset registration scope; the app-level lasso provider is visible through it.
 */
export function apply(ctx: Context): void {
  ctx.on('agent/pre-step', async (
    { agent, messages, signal },
    next,
  ) => {
    const decision = await next()
    if (decision.kind === 'reject' || decision.messages.length === 0) return decision
    if (isDesktopSelectionTurn(messages)) return decision
    if (!messages.some(message => message.source.kind === 'user')) return decision
    // Do not consume the seed for a route that cannot take images; it can still be
    // picked up by a later image-capable turn while the pending lasso is fresh.
    if (!await routeAcceptsImages(ctx, agent, signal)) return decision
    signal.throwIfAborted()
    const mode = coordinateModeOf(agent.session as Session | undefined)
    const seedStore = ctx.get('computerUseLassoSeed') as LassoSeedStore | undefined
    const seed = seedStore?.take(agent.session.id)
    if (seed === undefined) return decision
    const screens: ObservedScreen[] = [{
      screenIndex: 0,
      logicalWidth: seed.screen.bounds.width,
      logicalHeight: seed.screen.bounds.height,
      scale: seed.screen.scale,
      bounds: { ...seed.screen.bounds },
      ...seed.screen.windowId === undefined ? {} : { windowId: seed.screen.windowId },
      ...seed.screen.transientWindowIds === undefined ? {} : { transientWindowIds: [...seed.screen.transientWindowIds] },
      ...seed.screen.appName === undefined ? {} : { appName: seed.screen.appName },
      image: {
        attachmentId: String(seed.image.attachmentId),
        mediaType: seed.image.mediaType,
        bytes: seed.image.bytes,
        width: seed.image.width,
        height: seed.image.height,
        ...seed.image.name === undefined ? {} : { name: seed.image.name },
        ...seed.image.originalDimensions === undefined
          ? {}
          : { originalDimensions: { ...seed.image.originalDimensions } },
      },
    }]
    rememberObservation(agent.session, screens)
    const notice = createUserMessage({
      content: [
        { type: 'text', text: lassoFirstFrameNotice(mode) },
        ...observationContent(screens, seed.foreground, mode),
      ],
      source: {
        kind: 'computer-use',
        form: 'notice',
        summary: 'Lasso selection attached',
      },
    })
    return { ...decision, messages: [...decision.messages, notice] }
  })
}
