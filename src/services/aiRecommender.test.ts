import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AI_TIMEOUT_MS,
  assertMinimizedPayload,
  parseAIResponse,
  requestAIMappings,
  validateAISuggestions
} from './aiRecommender'
import { generateMappings } from './mappingEngine'
import {
  OLLAMA_ENDPOINT,
  assertLocalEndpoint,
  buildPrompt,
  createOllamaRecommender,
  isValidModelName
} from './ollamaRecommender'
import type { FieldDescriptor } from '@/types/dbf'
import type { AIMapping, AIRecommender } from '@/types/mapping'

const fd = (name: string, type: string, length = 10, decimalCount = 0): FieldDescriptor => ({
  name,
  type,
  length,
  decimalCount,
  byteOffset: 32
})
const fields = [
  fd('CUST_NAME', 'C', 30),
  fd('CUST_ID', 'C', 8),
  fd('TOTAL_AMT', 'N', 12),
  fd('QTY', 'N', 6),
  fd('RAW', 'F', 10, 2)
]
const deterministic = () => generateMappings(fields, { denomination: 'minor-units' })
const suggestion = (
  fieldName: string,
  modernName: string,
  targetType: AIMapping['recommendation']['targetType'] = 'string',
  confidence = 0.9
): AIMapping => ({
  fieldName,
  recommendation: { modernName, targetType, nullable: true },
  reasoning: 'Reads like a display name.',
  confidence
})
const recommender = (over: Partial<AIRecommender> = {}): AIRecommender => ({
  timeout: AI_TIMEOUT_MS,
  isAvailable: async () => true,
  recommendMappings: async () => [suggestion('CUST_NAME', 'customerName')],
  ...over
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('privacy', () => {
  it('sends only name, type, length and decimals to the recommender', async () => {
    const recommendMappings = vi.fn(async (_payload: unknown[]) => [] as AIMapping[])
    await requestAIMappings(fields, deterministic(), recommender({ recommendMappings }), 'm')
    const payload = recommendMappings.mock.calls[0][0]
    expect(payload).toEqual(
      fields.map(f => ({
        name: f.name,
        type: f.type,
        length: f.length,
        decimalCount: f.decimalCount
      }))
    )
    for (const entry of payload as object[]) {
      expect(Object.keys(entry).sort()).toEqual(['decimalCount', 'length', 'name', 'type'])
    }
  })

  it('rejects payloads carrying extra or non-metadata data', () => {
    expect(() =>
      assertMinimizedPayload([
        { name: 'A', type: 'C', length: 1, decimalCount: 0, value: 'x' } as never
      ])
    ).toThrow()
    expect(() =>
      assertMinimizedPayload([{ name: 'A', type: 'C', length: '1', decimalCount: 0 } as never])
    ).toThrow()
  })

  it('never puts record values, file names or denominations in the HTTP request', async () => {
    const calls: { url: string; body: string }[] = []
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url)
      calls.push({ url: u, body: String(init?.body ?? '') })
      if (u.endsWith('/api/tags')) {
        return new Response(JSON.stringify({ models: [{ name: 'llama3.2:latest' }] }))
      }
      return new Response(JSON.stringify({ response: JSON.stringify({ mappings: [] }) }))
    }) as unknown as typeof fetch
    // Descriptors only. Records and the file name are not even parameters of the AI path.
    const secretFields = [fd('SECRET_COL', 'C', 12)]
    await requestAIMappings(
      secretFields,
      generateMappings(secretFields),
      createOllamaRecommender({ model: 'llama3.2', fetchImpl }),
      'llama3.2'
    )
    expect(calls.length).toBe(2)
    for (const c of calls) {
      expect(c.url.startsWith(`${OLLAMA_ENDPOINT}/api/`)).toBe(true)
      expect(c.body).not.toMatch(/SECRET-VALUE|customers\.dbf|minor-units|major-units|records/i)
    }
    const generate = calls.find(c => c.url.endsWith('/api/generate'))!
    expect(JSON.parse(generate.body).prompt).toContain('SECRET_COL')
    expect(generate.body).not.toMatch(/"values"|rawValues/)
  })

  it('builds a prompt from metadata only', () => {
    const prompt = buildPrompt([{ name: 'A', type: 'N', length: 5, decimalCount: 2 }])
    expect(prompt).toContain('"decimalCount":2')
    expect(() =>
      buildPrompt([{ name: 'A', type: 'N', length: 5, decimalCount: 2, x: 1 } as never])
    ).toThrow()
  })

  it('only talks to loopback endpoints, without credentials', () => {
    expect(assertLocalEndpoint('http://localhost:11434')).toBe('http://localhost:11434')
    expect(assertLocalEndpoint('http://127.0.0.1:11434')).toBe('http://127.0.0.1:11434')
    for (const bad of [
      'https://api.example.com',
      'http://localhost.evil.com:11434',
      'http://192.168.1.5:11434',
      'http://user:pw@localhost:11434',
      'ftp://localhost',
      'not a url'
    ]) {
      expect(() => assertLocalEndpoint(bad)).toThrow()
      expect(() => createOllamaRecommender({ endpoint: bad })).toThrow()
    }
    expect(isValidModelName('llama3.2:1b')).toBe(true)
    expect(isValidModelName('x"; rm -rf')).toBe(false)
    expect(() => createOllamaRecommender({ model: 'bad name' })).toThrow()
  })
})

describe('timeout and fallback', () => {
  it('falls back at exactly the 5 second limit when the recommender never answers', async () => {
    vi.useFakeTimers()
    let settled: string | null = null
    const pending = requestAIMappings(
      fields,
      deterministic(),
      recommender({ recommendMappings: () => new Promise<AIMapping[]>(() => undefined) }),
      'm'
    ).then(r => {
      settled = r.status
      return r
    })
    await vi.advanceTimersByTimeAsync(4999)
    expect(settled).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    const result = await pending
    expect(result.status).toBe('timeout')
    expect(result.suggestions).toEqual([])
    expect(result.modelResponded).toBe(false)
    expect(result.message).toMatch(/deterministic mapping is in use/)
  })

  it('aborts the in-flight request on timeout', async () => {
    vi.useFakeTimers()
    let aborted = false
    const slow = recommender({
      isAvailable: (signal?: AbortSignal) =>
        new Promise<boolean>((_, reject) => {
          signal?.addEventListener('abort', () => {
            aborted = true
            reject(new Error('aborted'))
          })
        })
    })
    const pending = requestAIMappings(fields, deterministic(), slow, 'm')
    await vi.advanceTimersByTimeAsync(5000)
    expect((await pending).status).toBe('timeout')
    expect(aborted).toBe(true)
  })

  it('falls back when the model is unavailable', async () => {
    const recommendMappings = vi.fn(async () => [] as AIMapping[])
    const r = await requestAIMappings(
      fields,
      deterministic(),
      recommender({ isAvailable: async () => false, recommendMappings }),
      'm'
    )
    expect(r.status).toBe('unavailable')
    expect(recommendMappings).not.toHaveBeenCalled()
    expect(r.modelResponded).toBe(false)
  })

  it('reports Ollama as unavailable when the connection fails or the model is missing', async () => {
    const down = createOllamaRecommender({
      fetchImpl: (async () => {
        throw new TypeError('Failed to fetch')
      }) as unknown as typeof fetch
    })
    expect(await down.isAvailable()).toBe(false)
    const missing = createOllamaRecommender({
      model: 'llama3.2',
      fetchImpl: (async () =>
        new Response(JSON.stringify({ models: [{ name: 'other:7b' }] }))) as unknown as typeof fetch
    })
    expect(await missing.isAvailable()).toBe(false)
    const httpError = createOllamaRecommender({
      fetchImpl: (async () => new Response('x', { status: 500 })) as unknown as typeof fetch
    })
    expect(await httpError.isAvailable()).toBe(false)
  })

  it.each([
    ['non-JSON', 'this is not json'],
    ['wrong shape', JSON.stringify({ answer: 42 })],
    ['empty', '']
  ])('falls back on an unparseable %s response', async (_label, text) => {
    const fetchImpl = (async (url: RequestInfo | URL) =>
      String(url).endsWith('/api/tags')
        ? new Response(JSON.stringify({ models: [{ name: 'llama3.2' }] }))
        : new Response(JSON.stringify({ response: text }))) as unknown as typeof fetch
    const r = await requestAIMappings(
      fields,
      deterministic(),
      createOllamaRecommender({ model: 'llama3.2', fetchImpl }),
      'llama3.2'
    )
    expect(r.status).toBe('invalid-response')
    expect(r.suggestions).toEqual([])
  })

  it('falls back on an HTTP error or a thrown recommender', async () => {
    const r = await requestAIMappings(
      fields,
      deterministic(),
      recommender({
        recommendMappings: async () => {
          throw new Error('boom')
        }
      }),
      'm'
    )
    expect(r.status).toBe('error')
    expect(r.suggestions).toEqual([])
  })

  it('falls back when the model returns nothing or nothing valid', async () => {
    const none = await requestAIMappings(
      fields,
      deterministic(),
      recommender({ recommendMappings: async () => [] }),
      'm'
    )
    expect(none.status).toBe('no-valid-suggestions')
    const bad = await requestAIMappings(
      fields,
      deterministic(),
      recommender({ recommendMappings: async () => [suggestion('CUST_NAME', 'bad name!')] }),
      'm'
    )
    expect(bad.status).toBe('no-valid-suggestions')
    expect(bad.rejected).toHaveLength(1)
    expect(bad.suggestions).toEqual([])
  })
})

describe('response parsing', () => {
  it('parses a well-formed response and drops malformed entries', () => {
    const text = JSON.stringify({
      mappings: [
        {
          fieldName: 'A',
          modernName: 'a',
          targetType: 'string',
          nullable: true,
          confidence: 0.5,
          reasoning: 'ok\u0000\n'
        },
        { fieldName: 'B', modernName: 7 },
        null
      ]
    })
    const r = parseAIResponse(text)
    expect(r.suggestions).toHaveLength(1)
    expect(r.malformed).toBe(2)
    expect(r.suggestions[0].reasoning).toBe('ok')
    expect(
      parseAIResponse(
        JSON.stringify([
          { fieldName: 'A', modernName: 'a', targetType: 'string', nullable: false, confidence: 1 }
        ])
      ).suggestions
    ).toHaveLength(1)
  })

  it('truncates reasoning and rejects oversize or non-JSON text', () => {
    const long = 'x'.repeat(2000)
    const r = parseAIResponse(
      JSON.stringify([
        {
          fieldName: 'A',
          modernName: 'a',
          targetType: 'string',
          nullable: true,
          confidence: 1,
          reasoning: long
        }
      ])
    )
    expect(r.suggestions[0].reasoning.length).toBeLessThanOrEqual(300)
    expect(() => parseAIResponse('x'.repeat(200_000))).toThrow()
    expect(() => parseAIResponse('{')).toThrow()
  })
})

describe('validation of unsafe recommendations', () => {
  const cases: [string, AIMapping, RegExp][] = [
    ['invalid characters', suggestion('CUST_NAME', 'cust_name'), /Invalid or duplicate/],
    ['leading digit', suggestion('CUST_NAME', '1name'), /Invalid or duplicate/],
    ['empty name', suggestion('CUST_NAME', ''), /Invalid or duplicate/],
    ['too-long name', suggestion('CUST_NAME', 'a'.repeat(65)), /too long/],
    [
      'duplicate of another field (case-insensitive)',
      suggestion('CUST_NAME', 'QTY'),
      /Invalid or duplicate/
    ],
    ['unknown type', suggestion('CUST_NAME', 'name', 'float' as never), /Invalid target type/],
    [
      'unsupported type word',
      suggestion('CUST_NAME', 'name', 'unsupported'),
      /Invalid target type/
    ],
    [
      'type not allowed for a character field',
      suggestion('CUST_NAME', 'name', 'integer'),
      /not allowed/
    ],
    ['monetary type change', suggestion('TOTAL_AMT', 'total', 'decimal'), /not allowed/],
    ['monetary to string', suggestion('TOTAL_AMT', 'total', 'string'), /not allowed/],
    ['identifier to integer', suggestion('CUST_ID', 'custId', 'integer'), /not allowed/],
    [
      'unsupported field remap',
      suggestion('RAW', 'rawValue', 'decimal'),
      /not allowed|Unsupported/
    ],
    ['unknown field', suggestion('NOPE', 'nope'), /Unknown field/],
    ['bad confidence', suggestion('CUST_NAME', 'name', 'string', 7), /Confidence/]
  ]
  it.each(cases)('rejects %s', (_label, s, reason) => {
    const base = deterministic()
    const r = validateAISuggestions(base, [s], 'm')
    expect(r.accepted).toEqual([])
    expect(r.rejected[0].reason).toMatch(reason)
    expect(r.mappings).toEqual(base)
    expect(r.mappings.every(m => m.provenance === 'deterministic')).toBe(true)
  })

  it('rejects duplicate suggestions and duplicate names across suggestions', () => {
    const r = validateAISuggestions(
      deterministic(),
      [
        suggestion('CUST_NAME', 'title'),
        suggestion('CUST_NAME', 'other'),
        suggestion('CUST_ID', 'Title')
      ],
      'm'
    )
    expect(r.accepted).toEqual(['CUST_NAME'])
    expect(r.rejected.map(x => x.fieldName)).toEqual(['CUST_NAME', 'CUST_ID'])
  })

  it('never lets AI change denomination, conversion, role, status, note or issues', () => {
    const base = deterministic()
    const r = validateAISuggestions(
      base,
      [suggestion('TOTAL_AMT', 'orderTotal', 'integer'), suggestion('CUST_ID', 'customerId')],
      'm'
    )
    expect(r.accepted).toEqual(['TOTAL_AMT', 'CUST_ID'])
    const total = r.mappings.find(m => m.legacyField.name === 'TOTAL_AMT')!
    const baseTotal = base.find(m => m.legacyField.name === 'TOTAL_AMT')!
    expect(total.modernName).toBe('orderTotal')
    expect(total.targetType).toBe('integer')
    expect(total.monetary).toEqual(baseTotal.monetary)
    expect(total.transformationNote).toBe(baseTotal.transformationNote)
    expect(total.role).toBe('monetary')
    expect(total.provenance).toBe('ai-assisted')
    const id = r.mappings.find(m => m.legacyField.name === 'CUST_ID')!
    expect(id.role).toBe('identifier')
    expect(id.targetType).toBe('string')
    const raw = r.mappings.find(m => m.legacyField.name === 'RAW')!
    expect(raw.status).toBe('unsupported')
    expect(raw.provenance).toBe('deterministic')
  })

  it('labels only accepted suggestions as AI-assisted and never mislabels the rest', () => {
    const r = validateAISuggestions(
      deterministic(),
      [suggestion('CUST_NAME', 'customerName')],
      'phi'
    )
    expect(
      r.mappings.filter(m => m.provenance === 'ai-assisted').map(m => m.legacyField.name)
    ).toEqual(['CUST_NAME'])
    expect(r.mappings.find(m => m.legacyField.name === 'CUST_NAME')).toMatchObject({
      aiModel: 'phi',
      aiConfidence: 0.9
    })
    expect(r.mappings.find(m => m.legacyField.name === 'QTY')!.aiModel).toBeUndefined()
  })
})

describe('Ollama adapter request shape', () => {
  it('uses loopback only, non-streaming JSON, credentials omitted, and a parseable round trip', async () => {
    const seen: { url: string; init?: RequestInit }[] = []
    const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(url), init })
      return String(url).endsWith('/api/tags')
        ? new Response(JSON.stringify({ models: [{ name: 'llama3.2:latest' }] }))
        : new Response(
            JSON.stringify({
              response: JSON.stringify({
                mappings: [
                  {
                    fieldName: 'CUST_NAME',
                    modernName: 'customerName',
                    targetType: 'string',
                    nullable: true,
                    confidence: 0.8,
                    reasoning: 'Name.'
                  }
                ]
              })
            })
          )
    }) as unknown as typeof fetch
    const r = await requestAIMappings(
      fields,
      deterministic(),
      createOllamaRecommender({ model: 'llama3.2', fetchImpl }),
      'llama3.2'
    )
    expect(r.status).toBe('ok')
    expect(r.modelResponded).toBe(true)
    expect(r.accepted).toEqual(['CUST_NAME'])
    const generate = seen.find(s => s.url.endsWith('/api/generate'))!
    const body = JSON.parse(String(generate.init?.body))
    expect(body).toMatchObject({ model: 'llama3.2', stream: false, format: 'json' })
    expect(generate.init?.credentials).toBe('omit')
    seen.forEach(s => expect(new URL(s.url).hostname).toBe('localhost'))
  })
})

describe('network policy', () => {
  it('declares a production CSP limiting connect-src to self and the local AI endpoint', () => {
    const config = readFileSync(join(process.cwd(), 'vite.config.ts'), 'utf8')
    expect(config).toContain("connect-src 'self' http://localhost:11434 http://127.0.0.1:11434")
    expect(config).toContain("script-src 'self'")
    expect(config).not.toMatch(/script-src[^"]*unsafe-(inline|eval)/)
    expect(config).not.toMatch(/'unsafe-eval'/)
  })
})
