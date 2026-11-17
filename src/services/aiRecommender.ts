/**
 * Optional local AI mapping recommender: orchestration, response parsing and safety validation.
 *
 * Privacy: only field metadata (name, type, length, decimals) is ever passed to a recommender.
 * Records, values, file names and denominations never reach this module's recommender calls.
 * Safety: AI output is untrusted. Every suggestion is validated before it can affect a mapping,
 * and the deterministic mapping is always the fallback.
 */

import type {
  AIMapping,
  AIMergeResult,
  AIRecommender,
  FieldMapping,
  FieldMetadataPayload,
  TargetType
} from '@/types/mapping'
import { allowedTargetTypes, buildMinimizedPayload, mergeAIRecommendations } from './mappingEngine'
import type { FieldDescriptor } from '@/types/dbf'

export const AI_TIMEOUT_MS = 5000
export const MAX_REASONING_CHARS = 300
export const MAX_AI_NAME_CHARS = 64
const MAX_RESPONSE_CHARS = 100_000
const AI_TARGET_TYPES: TargetType[] = ['string', 'integer', 'decimal', 'boolean', 'date', 'null']
const PAYLOAD_KEYS = ['decimalCount', 'length', 'name', 'type']

export type AIAttemptStatus =
  'ok' | 'unavailable' | 'timeout' | 'invalid-response' | 'no-valid-suggestions' | 'error'

export interface AIAttemptResult {
  status: AIAttemptStatus
  model: string
  /** Shape-valid suggestions to keep in memory. Empty on any fallback. */
  suggestions: AIMapping[]
  accepted: string[]
  rejected: { fieldName: string; reason: string }[]
  /** True only when the recommender actually returned a parseable response in this attempt. */
  modelResponded: boolean
  message: string
}

/** Throws unless the payload holds exactly the permitted metadata keys with primitive values. */
export function assertMinimizedPayload(payload: FieldMetadataPayload[]): void {
  for (const entry of payload) {
    const keys = Object.keys(entry).sort()
    if (keys.join() !== PAYLOAD_KEYS.join()) throw new Error('Payload contains non-metadata keys')
    if (
      typeof entry.name !== 'string' ||
      typeof entry.type !== 'string' ||
      typeof entry.length !== 'number' ||
      typeof entry.decimalCount !== 'number'
    ) {
      throw new Error('Payload contains non-metadata values')
    }
  }
}

function clean(text: string): string {
  let out = ''
  for (const ch of text) {
    const code = ch.charCodeAt(0)
    out += code < 0x20 || code === 0x7f ? ' ' : ch
  }
  return out.replace(/\s+/g, ' ').trim()
}

/**
 * Parses the model's JSON text into suggestions. Throws on unparseable or structurally wrong
 * top-level output. Individual malformed entries are dropped and reported by the caller.
 */
export function parseAIResponse(text: string): { suggestions: AIMapping[]; malformed: number } {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_RESPONSE_CHARS) {
    throw new Error('Unparseable AI response')
  }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('Unparseable AI response')
  }
  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as { mappings?: unknown }).mappings)
      ? (data as { mappings: unknown[] }).mappings
      : null
  if (!list) throw new Error('Unparseable AI response')

  const suggestions: AIMapping[] = []
  let malformed = 0
  for (const item of list) {
    const o = item as Record<string, unknown> | null
    if (
      !o ||
      typeof o !== 'object' ||
      typeof o.fieldName !== 'string' ||
      typeof o.modernName !== 'string' ||
      typeof o.targetType !== 'string' ||
      typeof o.nullable !== 'boolean' ||
      typeof o.confidence !== 'number'
    ) {
      malformed++
      continue
    }
    suggestions.push({
      fieldName: o.fieldName,
      recommendation: {
        modernName: o.modernName,
        targetType: o.targetType as TargetType,
        nullable: o.nullable
      },
      reasoning:
        typeof o.reasoning === 'string' ? clean(o.reasoning).slice(0, MAX_REASONING_CHARS) : '',
      confidence: o.confidence
    })
  }
  return { suggestions, malformed }
}

/**
 * Validates suggestions against the deterministic mappings and merges the safe ones.
 * Rejects: duplicate suggestions per field, unknown or unsupported fields, over-long or invalid
 * or duplicate names, unknown target types, any target type outside the field's allowed set
 * (so monetary and identifier fields keep their type), and out-of-range confidence.
 * Never changes denomination, monetary conversion, role, status, issues or transformation note.
 */
export function validateAISuggestions(
  deterministic: FieldMapping[],
  suggestions: AIMapping[],
  aiModel: string
): AIMergeResult {
  const seen = new Set<string>()
  const preRejected: AIMergeResult['rejected'] = []
  const passable: AIMapping[] = []

  for (const s of suggestions) {
    const base = deterministic.find(m => m.legacyField.name === s.fieldName)
    const reject = (reason: string) => preRejected.push({ fieldName: s.fieldName, reason })
    if (seen.has(s.fieldName)) {
      reject('Duplicate suggestion for field')
      continue
    }
    seen.add(s.fieldName)
    if (!base) {
      reject('Unknown field')
    } else if (s.recommendation.modernName.length > MAX_AI_NAME_CHARS) {
      reject('Name too long')
    } else if (!AI_TARGET_TYPES.includes(s.recommendation.targetType)) {
      reject('Invalid target type')
    } else if (!allowedTargetTypes(base).includes(s.recommendation.targetType)) {
      reject('Target type not allowed for this field')
    } else {
      passable.push(s)
    }
  }

  const merged = mergeAIRecommendations(deterministic, passable, aiModel)
  // Defence in depth: nothing financial may differ from the deterministic proposal.
  const mappings = merged.mappings.map((m, i) => {
    const base = deterministic[i]
    return {
      ...m,
      role: base.role,
      status: base.status,
      monetary: base.monetary,
      transformationNote: base.transformationNote,
      issues: base.issues
    }
  })
  return {
    mappings,
    accepted: merged.accepted,
    rejected: [...preRejected, ...merged.rejected]
  }
}

function fallback(
  status: Exclude<AIAttemptStatus, 'ok'>,
  model: string,
  message: string,
  modelResponded = false
): AIAttemptResult {
  return {
    status,
    model,
    suggestions: [],
    accepted: [],
    rejected: [],
    modelResponded,
    message: `${message} The deterministic mapping is in use.`
  }
}

/**
 * Explicitly requested AI attempt. Only descriptor metadata is sent. One overall 5-second budget
 * covers the availability check and the recommendation. Any failure returns a deterministic
 * fallback result with no suggestions.
 */
export async function requestAIMappings(
  descriptors: FieldDescriptor[],
  deterministic: FieldMapping[],
  recommender: AIRecommender,
  model: string,
  timeoutMs: number = AI_TIMEOUT_MS
): Promise<AIAttemptResult> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>(resolve => {
    timer = setTimeout(() => {
      controller.abort()
      resolve('timeout')
    }, timeoutMs)
  })

  const run = async (): Promise<AIAttemptResult> => {
    const payload = buildMinimizedPayload(descriptors)
    assertMinimizedPayload(payload)
    if (!(await recommender.isAvailable(controller.signal))) {
      return fallback('unavailable', model, 'The local AI model is unavailable.')
    }
    const raw = await recommender.recommendMappings(payload, controller.signal)
    if (!Array.isArray(raw)) {
      return fallback('invalid-response', model, 'The local AI model returned an invalid response.')
    }
    const merged = validateAISuggestions(deterministic, raw, model)
    if (merged.accepted.length === 0) {
      return {
        ...fallback(
          'no-valid-suggestions',
          model,
          raw.length === 0
            ? 'The local AI model returned no suggestions.'
            : 'No AI suggestion passed validation.',
          true
        ),
        rejected: merged.rejected
      }
    }
    return {
      status: 'ok',
      model,
      suggestions: raw,
      accepted: merged.accepted,
      rejected: merged.rejected,
      modelResponded: true,
      message: `${merged.accepted.length} AI suggestion(s) passed validation.`
    }
  }

  try {
    const outcome = await Promise.race([run(), timeout])
    if (outcome === 'timeout') {
      return fallback(
        'timeout',
        model,
        `The local AI model did not respond within ${timeoutMs / 1000} seconds.`
      )
    }
    return outcome
  } catch (error) {
    if (controller.signal.aborted) {
      return fallback(
        'timeout',
        model,
        `The local AI model did not respond within ${timeoutMs / 1000} seconds.`
      )
    }
    const invalid = error instanceof Error && /Unparseable/.test(error.message)
    return invalid
      ? fallback('invalid-response', model, 'The local AI model returned an unparseable response.')
      : fallback('error', model, 'The local AI request failed.')
  } finally {
    clearTimeout(timer)
  }
}
