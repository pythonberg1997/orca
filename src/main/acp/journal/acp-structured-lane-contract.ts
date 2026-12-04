import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { ProviderTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { AcpChildStops, AcpDialect } from '../acp-dialects/acp-dialect'
import type { SessionNotification } from '../generated/acp-protocol.generated'

export type AcpLaneObserver = {
  filterSessionNotification?: (notification: SessionNotification) => SessionNotification | null
  onApplied: (events: readonly ProviderTimelineEvent[]) => void
  onDisposed: () => void
}

// Publish child-work evidence only after preceding journal events commit.
type OwnershipPublication = { type: 'ownership.publish'; publish: () => void }
type SubagentWork = { type: 'subagent.work'; evidence: AgentChildWorkEvidence[] }
type TurnAdoption = { type: 'turn.adopt'; turn: string; userItemId: string; at: number }
export type AcpLaneEntry =
  | ProviderTimelineEvent
  | SubagentWork
  | OwnershipPublication
  | TurnAdoption

export type AcpStructuredLaneDeps = {
  sink: ProviderTimelineSink
  sessionId: string
  agent: string
  agentName: string
  generation: string
  /** A relayed agent's requests are its process's: a reattach keeps their cards. */
  requestGeneration?: string
  providerSessionId: string
  dialect: AcpDialect
  logger: StructuredAgentSessionLogger
  /** First provider event confirms receipt of an Orca send. */
  onInputAccepted: (clientMessageId: string) => void
  /** Permanent sink refusal prevents further journaling. */
  onFailed: (reason: string) => void
  onChildWorkEvidence?: (evidence: AgentChildWorkEvidence[]) => void
  onChildWorkFailure?: (error: unknown) => void
  now?: () => number
  childStops?: () => AcpChildStops
  /** An agent-started turn ended (quiet, Stop or a send): its messages stream no more. */
  onAgentTurnEnded?: () => void
}
