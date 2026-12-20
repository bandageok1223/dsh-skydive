/**
 * Conservative phase heuristic for official `cua_run_code` programs.
 *
 * A voice command that arrives during a state-changing action is queued until
 * that action returns. A program that can only observe (the very common extra
 * "let me double-check with a screenshot" round-trip) does not own any desktop
 * side effect and must not delay the user's next instruction.
 *
 * This is deliberately a whitelist-of-absence, not a JavaScript sandbox: any
 * ambiguity returns false, which preserves the safe in-flight queue. It is
 * never used for authorization or to approve an action.
 */
const OBSERVATION_METHOD = /\b(?:getCapabilities|listApps|findApps|getWindows|getWindow|listWindows|listActions|getActionSchema|getAccessibilityTree|getScreenshot)\s*\(/
const MUTATING_NAME = /\b(?:click|rightClick|doubleClick|drag|scroll|typeText|paste|pressKey|sendKeyEvent|toggleMouse|mouseMove|mouseDown|mouseUp|keyDown|keyUp|activate|launch|show|hover|invoke|performAction|setValue|selectText|tap|swipe|pointerMove|buttonDown|buttonUp|wheel|runApp|openApp|installApp)\b/
const DYNAMIC_CALL = /(?:\beval\s*\(|\bFunction\s*\(|\brequire\s*\(|\bimport\s*\(|\[\s*['"`](?:click|scroll|pressKey|typeText|drag|activate|setValue|invoke|performAction)['"`]\s*\])/

export function isObservationOnlyCuaArguments(rawArguments: unknown): boolean {
  let args: unknown = rawArguments
  if (typeof rawArguments === 'string') {
    try { args = JSON.parse(rawArguments) } catch { return false }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false
  const code = (args as { code?: unknown }).code
  if (typeof code !== 'string' || code.length === 0 || code.length > 100_000) return false
  if (!OBSERVATION_METHOD.test(code)) return false
  if (MUTATING_NAME.test(code) || DYNAMIC_CALL.test(code)) return false
  return true
}
