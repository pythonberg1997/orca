import { isRecord } from '../../../agent-status/child-work/agent-status-child-work-value-guards'
import { readFirstString } from '../../interactive-tool'
import type { HookListenerState } from '../../listener-state'
import {
  isAntigravityStopCanceled,
  isAntigravityStopFailed,
  isAntigravitySwarmWaitTool
} from './antigravity-event-rules'
import type { AntigravityPaneChildWork } from './antigravity-subagent-work'
import type { readAntigravityToolCall } from './antigravity-tool-fields'

/** agy sends a backgrounded run_command's PostToolUse only when the command ends; daemons are never expected to. */
export function trackAntigravityBackgroundCommand(
  state: HookListenerState,
  paneKey: string,
  eventName: unknown,
  conversationId: string | undefined,
  stepIdx: unknown,
  toolCall: ReturnType<typeof readAntigravityToolCall>,
  ensureChildWork: (state: HookListenerState, paneKey: string) => AntigravityPaneChildWork
): void {
  if (
    toolCall.toolName !== 'run_command' ||
    !conversationId ||
    typeof stepIdx !== 'number' ||
    (eventName !== 'PreToolUse' && eventName !== 'PostToolUse')
  ) {
    return
  }
  const key = `${conversationId}:${stepIdx}`
  if (eventName === 'PostToolUse') {
    state.antigravityChildWorkByPaneKey.get(paneKey)?.commands?.delete(key)
    return
  }
  if (isRecord(toolCall.toolInputSource) && toolCall.toolInputSource.IsDaemon === true) {
    return
  }
  const work = ensureChildWork(state, paneKey)
  work.commands = (work.commands ?? new Set()).add(key)
}

/** Records whether a child conversation's current turn parked on `swarm_wait`. */
export function trackChildSwarmWaitParking(
  work: AntigravityPaneChildWork,
  childConversationId: string,
  eventName: unknown,
  toolName: string | undefined,
  hookPayload: Record<string, unknown>
): void {
  if (eventName === 'PreInvocation') {
    work.swarmWaitParkedChildren?.delete(childConversationId)
    return
  }
  if (!isAntigravitySwarmWaitTool(toolName)) {
    return
  }
  if (eventName === 'PreToolUse') {
    ;(work.swarmWaitParkedChildren ??= new Set()).add(childConversationId)
  } else if (eventName === 'PostToolUse') {
    if (readFirstString(hookPayload, ['error'])) {
      work.swarmWaitParkedChildren?.delete(childConversationId)
    } else {
      ;(work.swarmWaitParkedChildren ??= new Set()).add(childConversationId)
    }
  }
}

/** Consumes a child conversation's `swarm_wait` park state on idle Stop unless failed or canceled. */
export function consumeChildSwarmWaitParking(
  work: AntigravityPaneChildWork,
  childConversationId: string,
  hookPayload: Record<string, unknown>
): boolean {
  return (
    work.swarmWaitParkedChildren?.delete(childConversationId) === true &&
    !isAntigravityStopFailed(hookPayload) &&
    !isAntigravityStopCanceled(hookPayload)
  )
}
