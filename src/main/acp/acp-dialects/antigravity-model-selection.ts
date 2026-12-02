import type { ModelInfo } from '../generated/acp-protocol.generated'
import type { StructuredAgentListedSelection } from '../../native-chat/agent-session-wire/providers/structured-agent-definition'
import type { AcpAdvertisedEfforts } from './acp-dialect'
import {
  ANTIGRAVITY_EFFORT_LEVELS,
  ANTIGRAVITY_LEVEL_SUFFIX
} from '../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'

// Model options list families; availableModels lists each level as "<family>-<level>".
export function antigravityFamilyEfforts(
  family: string,
  models: readonly ModelInfo[]
): AcpAdvertisedEfforts | undefined {
  const efforts = ANTIGRAVITY_EFFORT_LEVELS.flatMap((value) => {
    const variant = models.find((model) => model.modelId === `${family}-${value}`)
    return variant ? [{ value, label: /\(([^()]+)\)$/.exec(variant.name)?.[1] ?? value }] : []
  })
  if (efforts.length === 0) {
    return undefined
  }
  const prefix = `${family}-`
  const defaultEffort = models
    .map((model) => (model.modelId.startsWith(prefix) ? model.modelId.slice(prefix.length) : ''))
    .find((suffix) => efforts.some((choice) => choice.value === suffix))
  return {
    efforts,
    ...(defaultEffort ? { defaultEffort, declaredDefaultEffort: defaultEffort } : {})
  }
}

/** The model choices a chat offers: a family for levels listed as "<family>-<level>" (two or
 *  more, and the family isn't a model itself), every other model on its own. */
export function antigravityModelChoices(
  models: readonly Pick<ModelInfo, 'modelId' | 'name'>[]
): { id: string; label: string }[] {
  const ids = new Set(models.map((model) => model.modelId))
  const levels = new Map<string, number>()
  for (const model of models) {
    const family = ANTIGRAVITY_LEVEL_SUFFIX.exec(model.modelId)?.[1]
    if (family && !ids.has(family)) {
      levels.set(family, (levels.get(family) ?? 0) + 1)
    }
  }
  const choices = new Map<string, string>()
  for (const model of models) {
    const family = ANTIGRAVITY_LEVEL_SUFFIX.exec(model.modelId)?.[1]
    if (family && (levels.get(family) ?? 0) > 1) {
      if (!choices.has(family)) {
        choices.set(family, model.name.replace(/\s*\([^()]+\)$/, ''))
      }
    } else {
      choices.set(model.modelId, model.name)
    }
  }
  return [...choices].map(([id, label]) => ({ id, label }))
}

/** A level id as the family row and level a chat lists in its place; null when the listing names
 *  the id itself or the family does not offer that level and the requested effort. */
export const antigravityListedFamilySelection: StructuredAgentListedSelection = (
  options,
  listed
) => {
  const [, family, level] = ANTIGRAVITY_LEVEL_SUFFIX.exec(options.model ?? '') ?? []
  const offered = listed.find((model) => model.id === family)?.efforts.map(({ value }) => value)
  const effort = options.effort ?? level
  return offered?.includes(level) &&
    offered.includes(effort) &&
    !listed.some((model) => model.id === options.model)
    ? { ...options, model: family, effort }
    : null
}
