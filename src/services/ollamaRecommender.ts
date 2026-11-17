/**
 * Local Ollama adapter. Talks only to a loopback endpoint (default http://localhost:11434) and
 * sends only minimized field metadata. It never installs, starts or downloads anything: if
 * Ollama or the model is absent, isAvailable() resolves false and the app stays deterministic.
 */

import type { AIMapping, AIRecommender, FieldMetadataPayload } from '@/types/mapping'
import { AI_TIMEOUT_MS, assertMinimizedPayload, parseAIResponse } from './aiRecommender'

export const OLLAMA_ENDPOINT = 'http://localhost:11434'
export const DEFAULT_OLLAMA_MODEL = 'llama3.2'
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]']
const MODEL_PATTERN = /^[A-Za-z0-9._:/-]{1,64}$/

export function isValidModelName(model: string): boolean {
  return MODEL_PATTERN.test(model)
}

/** Throws unless the endpoint is an http(s) loopback origin. Returns its normalized origin. */
export function assertLocalEndpoint(endpoint: string): string {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    throw new Error('Invalid AI endpoint')
  }
  if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK_HOSTS.includes(url.hostname)) {
    throw new Error('AI endpoint must be a localhost address')
  }
  if (url.username || url.password) throw new Error('AI endpoint must not contain credentials')
  return url.origin
}

export function buildPrompt(fields: FieldMetadataPayload[]): string {
  assertMinimizedPayload(fields)
  return [
    'You suggest modern camelCase field names for legacy database columns.',
    'You only see column metadata. Reply with JSON only, shaped as:',
    '{"mappings":[{"fieldName":"<legacy name>","modernName":"<camelCase letters and digits>",',
    '"targetType":"string|integer|decimal|boolean|date|null","nullable":true,',
    '"reasoning":"<one short sentence>","confidence":0.0}]}',
    'Rules: modernName must start with a lowercase letter and contain only letters and digits.',
    'Keep identifier and money-like columns as integer or string exactly as the type implies.',
    'Do not invent columns.',
    `Columns: ${JSON.stringify(fields)}`
  ].join('\n')
}

export interface OllamaOptions {
  model?: string
  endpoint?: string
  fetchImpl?: typeof fetch
  timeout?: number
}

export function createOllamaRecommender(options: OllamaOptions = {}): AIRecommender {
  const model = options.model ?? DEFAULT_OLLAMA_MODEL
  if (!isValidModelName(model)) throw new Error('Invalid model name')
  const origin = assertLocalEndpoint(options.endpoint ?? OLLAMA_ENDPOINT)
  const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args))

  return {
    timeout: options.timeout ?? AI_TIMEOUT_MS,

    async isAvailable(signal?: AbortSignal): Promise<boolean> {
      try {
        const response = await doFetch(`${origin}/api/tags`, {
          method: 'GET',
          signal,
          credentials: 'omit'
        })
        if (!response.ok) return false
        const data = (await response.json()) as { models?: { name?: string }[] }
        const names = (data.models ?? []).map(m => m.name ?? '')
        return names.some(n => n === model || n.startsWith(`${model}:`))
      } catch {
        return false
      }
    },

    async recommendMappings(
      fields: FieldMetadataPayload[],
      signal?: AbortSignal
    ): Promise<AIMapping[]> {
      const response = await doFetch(`${origin}/api/generate`, {
        method: 'POST',
        signal,
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          prompt: buildPrompt(fields),
          stream: false,
          format: 'json',
          options: { temperature: 0 }
        })
      })
      if (!response.ok) throw new Error(`AI endpoint returned ${response.status}`)
      const data = (await response.json()) as { response?: unknown }
      if (typeof data.response !== 'string') throw new Error('Unparseable AI response')
      return parseAIResponse(data.response).suggestions
    }
  }
}
