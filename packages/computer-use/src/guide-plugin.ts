/**
 * Standalone plugin row that registers only `guide_annotate`. The Computer Use preset
 * gets the same tool through `tool-computer-use`; the background desktop preset (used
 * by `code_agent`) mounts this row so a delegated session can also annotate for the user.
 */

import type { Context } from '@deepseek-ai/cordis'
import { registerGuideAnnotate } from './guide.ts'
import type {} from '@deepseek-ai/dsh-tools'

/** Cordis plugin name. */
export const name = 'tool-guide-annotate'

/** The tool layer is the only required service. */
export const inject = ['tools']

/**
 * Register `guide_annotate` in this preset's tool layer.
 * @param ctx - registration scope; `inject` must already be satisfied.
 */
export function apply(ctx: Context): void {
  registerGuideAnnotate(ctx)
}
