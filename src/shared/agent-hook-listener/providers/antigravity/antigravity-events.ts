import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import { isAgentStatusHeldOpenByChildWork } from '../../../agent-status/lifecycle/agent-lead-status-fold'
import { readFirstString } from '../../interactive-tool'
import type { HookListenerState } from '../../listener-state'
import type { AntigravityTranscriptOrigin } from '../../pane-provider-session'
import { resolvePrompt, resolveToolState } from '../../prompt-fields'
import { extractToolFields, isNewTurnEvent } from '../../provider-event-routing'
import { readLastUserPromptFromTranscript } from '../../transcript-lines'
import {
  antigravityTranscriptReadsPrefetched,
  prefetchedAntigravityUserPrompt
} from './antigravity-transcript-prefetch-scope'
import { readAntigravityToolCall } from './antigravity-tool-fields'
import {
  isAntigravityChildConversationHook,
  isAntigravityStopCanceled,
  isAntigravityStopFailed,
  isAntigravityStopStillBusy,
  isAntigravitySwarmWaitTool,
  recoverAntigravityChildSubagentParent
} from './antigravity-event-rules'
import {
  consumeChildSwarmWaitParking,
  trackAntigravityBackgroundCommand,
  trackChildSwarmWaitParking
} from './antigravity-background-work'
import {
  activeAntigravitySubagents,
  antigravityChildWork,
  isAntigravityFeedbackTool,
  isAntigravityStepEvent,
  normalizeAntigravityChildSubagentEvent,
  trackAntigravityParentSubagentTools
} from './antigravity-subagent-work'

export { isAntigravityFeedbackTool } from './antigravity-subagent-work'

function clearAntigravityChildWork(state: HookListenerState, paneKey: string): void {
  state.antigravityChildWorkByPaneKey.delete(paneKey)
}

export function normalizeAntigravityEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  transcriptOrigin: AntigravityTranscriptOrigin = 'unknown'
): ParsedAgentStatusPayload | null {
  const now = Date.now()
  const transcriptPath = readFirstString(hookPayload, ['transcriptPath', 'transcript_path'])
  const conversationId = readFirstString(hookPayload, ['conversationId', 'conversation_id'])
  const currentAgent = state.lastStatusByPaneKey.get(paneKey)?.payload.agentType
  if (currentAgent && currentAgent !== 'antigravity') {
    clearAntigravityChildWork(state, paneKey)
  }
  const hasUserInput = Boolean(readFirstString(hookPayload, ['lastUserInput']))
  const existingWork = state.antigravityChildWorkByPaneKey.get(paneKey)
  const lastStatus = state.lastStatusByPaneKey.get(paneKey)
  const knownRootId =
    (!existingWork?.subagentParentProvisional ? existingWork?.subagentParent : undefined) ??
    (lastStatus?.payload.agentType === 'antigravity' ? lastStatus.providerSession?.id : undefined)

  if (
    isAntigravityChildConversationHook(
      hookPayload,
      conversationId,
      knownRootId,
      existingWork,
      transcriptOrigin
    )
  ) {
    if (existingWork?.subagentParent && !existingWork.subagentParentProvisional && conversationId) {
      return normalizeAntigravityChildSubagentEvent(
        state,
        existingWork,
        paneKey,
        conversationId,
        eventName,
        hookPayload,
        now
      )
    }
    if (conversationId) {
      const work = antigravityChildWork(state, paneKey)
      if (lastStatus?.payload.state !== 'done') {
        recoverAntigravityChildSubagentParent(work, hookPayload, knownRootId)
      }
      const open = (work.openSubagents ??= new Set())
      const childToolName = readAntigravityToolCall(hookPayload).toolName
      trackChildSwarmWaitParking(work, conversationId, eventName, childToolName, hookPayload)
      if (eventName === 'Stop' && !isAntigravityStopStillBusy(hookPayload)) {
        open.delete(conversationId)
        const childParkedBySwarmWait = consumeChildSwarmWaitParking(
          work,
          conversationId,
          hookPayload
        )
        if (
          !childParkedBySwarmWait &&
          work.swarmWaitParked !== true &&
          open.size === 0 &&
          (work.commands?.size ?? 0) === 0
        ) {
          work.helpersIdleAt = now
        } else {
          delete work.helpersIdleAt
        }
      } else {
        open.add(conversationId)
        delete work.helpersIdleAt
      }
    }
    return null
  }
  if (
    existingWork?.subagentParent &&
    conversationId &&
    conversationId !== existingWork.subagentParent
  ) {
    clearAntigravityChildWork(state, paneKey)
  }
  // Recover helper ownership across restarts when the restored row was held open by subagents.
  if (
    conversationId &&
    !state.antigravityChildWorkByPaneKey.get(paneKey)?.subagentParent &&
    lastStatus?.payload.agentType === 'antigravity' &&
    lastStatus.providerSession?.id === conversationId &&
    lastStatus.payload.workingMode !== 'monitoring' &&
    isAgentStatusHeldOpenByChildWork(lastStatus.payload)
  ) {
    const work = antigravityChildWork(state, paneKey)
    work.subagentParent = conversationId
    delete work.subagentParentProvisional
  }
  const latestEntry = state.antigravityChildWorkByPaneKey.get(paneKey)
  // The parent's busy or swarm_wait Stop may land after its last subagent's; only other parent work reopens the run.
  if (
    latestEntry &&
    !(
      eventName === 'Stop' &&
      (isAntigravityStopStillBusy(hookPayload) || latestEntry.swarmWaitParked === true)
    )
  ) {
    delete latestEntry.helpersIdleAt
  }
  if (eventName === 'PreInvocation') {
    state.antigravityCompletedTranscriptByPaneKey.delete(paneKey)
    if (latestEntry) {
      delete latestEntry.swarmWaitParked
    }
  } else if (
    transcriptPath &&
    eventName !== 'Stop' &&
    state.antigravityCompletedTranscriptByPaneKey.get(paneKey) === transcriptPath
  ) {
    // Ignore bookkeeping PostToolUse after Stop so finished rows do not resurrect.
    return null
  }

  const toolCall = readAntigravityToolCall(hookPayload)
  const stepIdx = hookPayload.stepIdx
  const hasToolError = typeof hookPayload.error === 'string' && hookPayload.error.trim().length > 0
  const isRootOrigin = hasUserInput || transcriptOrigin === 'root'
  trackAntigravityParentSubagentTools(
    state,
    paneKey,
    eventName,
    conversationId,
    isRootOrigin,
    stepIdx,
    toolCall,
    hasToolError,
    now
  )
  if (isAntigravitySwarmWaitTool(toolCall.toolName)) {
    if (eventName === 'PreToolUse') {
      antigravityChildWork(state, paneKey).swarmWaitParked = true
    } else if (eventName === 'PostToolUse') {
      const work = antigravityChildWork(state, paneKey)
      // A failed or invalid swarm_wait lets the turn continue instead of parking on Stop.
      if (hasToolError) {
        delete work.swarmWaitParked
      } else {
        work.swarmWaitParked = true
      }
    }
  }
  trackAntigravityBackgroundCommand(
    state,
    paneKey,
    eventName,
    conversationId,
    stepIdx,
    toolCall,
    antigravityChildWork
  )

  const stopStillBusy = eventName === 'Stop' && isAntigravityStopStillBusy(hookPayload)
  const stopFailed = eventName === 'Stop' && isAntigravityStopFailed(hookPayload)
  const childWork = state.antigravityChildWorkByPaneKey.get(paneKey)
  // swarm_wait ends the coordinator's turn via TERMINAL_CUSTOM_HOOK while waiting for swarm posts;
  // it can report fullyIdle=true even though the swarm is not finished.
  const stopParkedBySwarmWait =
    eventName === 'Stop' &&
    childWork?.swarmWaitParked === true &&
    !stopFailed &&
    !isAntigravityStopCanceled(hookPayload)
  const stopContinuesRun = stopStillBusy || stopParkedBySwarmWait
  if (stopContinuesRun && childWork) {
    childWork.parentStoppedAt ??= now
  } else if (childWork && isAntigravityStepEvent(eventName)) {
    childWork.parentStoppedAt = undefined
  }
  // agy ends the parent's turn with fullyIdle=false while its helpers run, or on swarm_wait while
  // parked for swarm posts; either way helpers hold the pane open.
  const heldOpenByHelpers =
    stopParkedBySwarmWait ||
    (stopStillBusy &&
      !stopFailed &&
      ((childWork?.subagents?.size ?? 0) > 0 ||
        (childWork?.openSubagents?.size ?? 0) > 0 ||
        childWork?.helpersIdleAt !== undefined ||
        childWork?.subagentParent !== undefined))
  // A backgrounded command holds it the same way, as monitoring so silence can still bound it.
  const heldOpenByCommands =
    stopStillBusy && !stopFailed && !heldOpenByHelpers && (childWork?.commands?.size ?? 0) > 0
  const stateName =
    eventName === 'PreToolUse' && isAntigravityFeedbackTool(toolCall.toolName)
      ? 'waiting'
      : eventName === 'Stop'
        ? stopContinuesRun
          ? 'working'
          : 'done'
        : isAntigravityStepEvent(eventName)
          ? 'working'
          : null

  if (!stateName) {
    return null
  }

  const failed = stateName === 'done' && stopFailed
  const resetsTurn = isNewTurnEvent('antigravity', eventName)
  // Cache prompts per turn instead of rescanning large transcripts per hook.
  const cachedPrompt = resetsTurn ? undefined : state.lastPromptByPaneKey.get(paneKey)
  const effectivePrompt =
    promptText ||
    cachedPrompt ||
    (transcriptPath
      ? antigravityTranscriptReadsPrefetched()
        ? prefetchedAntigravityUserPrompt(transcriptPath)?.prompt
        : readLastUserPromptFromTranscript(transcriptPath)
      : undefined) ||
    ''
  const snapshot = resolveToolState(
    state,
    paneKey,
    stopContinuesRun ? {} : extractToolFields('antigravity', eventName, hookPayload),
    { resetOnNewTurn: resetsTurn }
  )

  const subagents = stateName === 'done' ? undefined : activeAntigravitySubagents(childWork)
  const payload = normalizeAgentStatusPayload({
    state: stateName,
    prompt: resolvePrompt(state, paneKey, effectivePrompt, {
      resetOnNewTurn: resetsTurn
    }),
    agentType: 'antigravity',
    toolName: snapshot.toolName,
    toolInput: snapshot.toolInput,
    interactivePrompt: snapshot.interactivePrompt,
    lastAssistantMessage: snapshot.lastAssistantMessage,
    lastAssistantMessageIsToolOutput: snapshot.lastAssistantMessageIsToolOutput,
    ...(subagents ? { subagents } : {}),
    ...(heldOpenByCommands ? { workingMode: 'monitoring' as const } : {}),
    mainAgent:
      failed || heldOpenByHelpers || heldOpenByCommands
        ? {
            state: 'done',
            stateStartedAt: failed ? now : (childWork?.parentStoppedAt ?? now),
            outcome: failed ? 'failure' : undefined
          }
        : undefined
  })
  // Stop between tools or after swarm_wait keeps the run open; only a non-parked idle Stop is terminal.
  if (eventName === 'Stop' && !stopContinuesRun) {
    state.antigravityChildWorkByPaneKey.delete(paneKey)
    if (transcriptPath) {
      state.antigravityCompletedTranscriptByPaneKey.set(paneKey, transcriptPath)
    }
  }
  return payload
}
