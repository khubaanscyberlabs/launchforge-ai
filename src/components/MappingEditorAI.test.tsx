import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import MappingEditor from './MappingEditor'
import App from '../App'
import { parseSampleFiles } from '@/test/fixtures/parsedSample'
import type { AIMapping, AIRecommender } from '@/types/mapping'
import type { ParsedFile } from '@/types/schema'

let sample: ParsedFile[]
beforeAll(async () => {
  sample = await parseSampleFiles()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const bundled = () => sample.map(f => ({ ...f, origin: 'bundled-synthetic' as const }))
const manual = () => sample.map(f => ({ ...f, origin: 'manual-upload' as const }))

const s = (
  fieldName: string,
  modernName: string,
  targetType: AIMapping['recommendation']['targetType'] = 'string'
): AIMapping => ({
  fieldName,
  recommendation: { modernName, targetType, nullable: true },
  reasoning: 'Reads like a display name.',
  confidence: 0.85
})

const makeRecommender = (over: Partial<AIRecommender> = {}) => {
  const impl: AIRecommender = {
    timeout: 5000,
    isAvailable: vi.fn(async () => true),
    recommendMappings: vi.fn(async () => [s('SUPP_NAME', 'supplierName')]),
    ...over
  }
  return impl
}
const click = () => fireEvent.click(screen.getByRole('button', { name: 'Get AI suggestions' }))
const nameInput = (f: string) => screen.getByLabelText(`Modern name for ${f}`)
const provenanceOf = (f: string) =>
  within(nameInput(f).closest('tr') as HTMLElement).getByText(/^(Deterministic|AI-assisted)$/)
    .textContent
const selectTable = (name: string) =>
  fireEvent.change(screen.getByLabelText('Select table to map'), { target: { value: name } })

describe('opt-in and unavailable behavior', () => {
  it('never invokes the recommender on render or table changes', () => {
    const rec = makeRecommender()
    const factory = vi.fn(() => rec)
    render(<MappingEditor files={bundled()} createRecommender={factory} />)
    selectTable('suppliers.dbf')
    expect(factory).not.toHaveBeenCalled()
    expect(rec.isAvailable).not.toHaveBeenCalled()
    expect(screen.getByText(/Off by default and never run automatically/)).toBeInTheDocument()
    expect(screen.getByText('AI integration: implemented (optional).')).toBeInTheDocument()
    expect(screen.getByText('Local inference: not attempted.')).toBeInTheDocument()
  })

  it('works completely with no AI: edit and confirm stay deterministic', () => {
    render(<MappingEditor files={bundled()} />)
    expect(screen.getAllByText('Deterministic').length).toBeGreaterThan(0)
    expect(screen.queryByText('AI-assisted')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm mapping' }))
    expect(screen.getByText(/confirmed in memory/)).toBeInTheDocument()
  })

  it('reports model unavailable distinctly and keeps deterministic labels', async () => {
    render(
      <MappingEditor
        files={bundled()}
        createRecommender={() => makeRecommender({ isAvailable: async () => false })}
      />
    )
    selectTable('suppliers.dbf')
    click()
    expect(await screen.findByText(/The local AI model is unavailable/)).toBeInTheDocument()
    expect(
      screen.getByText(/Model unavailable \(Ollama not running or model not installed\)/)
    ).toBeInTheDocument()
    expect(screen.getByText('AI integration: implemented (optional).')).toBeInTheDocument()
    expect(screen.queryByText(/verified this session/)).not.toBeInTheDocument()
    expect(provenanceOf('SUPP_NAME')).toBe('Deterministic')
    expect(screen.queryByText('AI-assisted')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Get AI suggestions' })).toBeEnabled()
  })

  it('falls back after the 5 second timeout and stays usable', async () => {
    vi.useFakeTimers()
    render(
      <MappingEditor
        files={bundled()}
        createRecommender={() =>
          makeRecommender({ recommendMappings: () => new Promise<AIMapping[]>(() => undefined) })
        }
      />
    )
    selectTable('suppliers.dbf')
    click()
    expect(screen.getByRole('button', { name: /Asking local model/ })).toBeDisabled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4999)
    })
    expect(screen.queryByText(/did not respond within 5 seconds/)).not.toBeInTheDocument()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(screen.getByText(/did not respond within 5 seconds/)).toBeInTheDocument()
    expect(provenanceOf('SUPP_NAME')).toBe('Deterministic')
    expect(screen.getByRole('button', { name: 'Get AI suggestions' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm mapping' }))
    expect(screen.getByText(/confirmed in memory/)).toBeInTheDocument()
  })

  it('falls back when the recommender throws or the factory fails', async () => {
    const { rerender } = render(
      <MappingEditor
        files={bundled()}
        createRecommender={() =>
          makeRecommender({
            recommendMappings: async () => {
              throw new Error('boom')
            }
          })
        }
      />
    )
    click()
    expect(await screen.findByText(/The local AI request failed/)).toBeInTheDocument()
    rerender(
      <MappingEditor
        files={bundled()}
        createRecommender={() => {
          throw new Error('no endpoint')
        }}
      />
    )
    click()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Get AI suggestions' })).toBeEnabled()
    )
    expect(screen.queryByText('AI-assisted')).not.toBeInTheDocument()
  })

  it('rejects an invalid model name before any request', () => {
    const factory = vi.fn(() => makeRecommender())
    render(<MappingEditor files={bundled()} createRecommender={factory} />)
    fireEvent.change(screen.getByLabelText('Local model name'), { target: { value: 'bad name!' } })
    click()
    expect(screen.getByRole('alert')).toHaveTextContent(/Model name may contain only/)
    expect(factory).not.toHaveBeenCalled()
  })

  it('ignores rapid repeated clicks while a request is in flight', async () => {
    let release: (v: AIMapping[]) => void = () => undefined
    const rec = makeRecommender({
      recommendMappings: vi.fn(() => new Promise<AIMapping[]>(r => (release = r)))
    })
    const factory = vi.fn(() => rec)
    render(<MappingEditor files={bundled()} createRecommender={factory} />)
    selectTable('suppliers.dbf')
    const btn = screen.getByRole('button', { name: 'Get AI suggestions' })
    fireEvent.click(btn)
    fireEvent.click(btn)
    fireEvent.click(btn)
    await waitFor(() => expect(rec.recommendMappings).toHaveBeenCalledTimes(1))
    await act(async () => release([s('SUPP_NAME', 'supplierName')]))
    await screen.findByText(/AI-assisted suggestions applied/)
    expect(factory).toHaveBeenCalledTimes(1)
  })
})

describe('genuine AI recommendations', () => {
  it('shows validated suggestions as AI-assisted with model and confidence, others Deterministic', async () => {
    const rec = makeRecommender({
      recommendMappings: vi.fn(async () => [s('SUPP_NAME', 'supplierName'), s('CITY', 'town')])
    })
    render(<MappingEditor files={bundled()} createRecommender={() => rec} />)
    selectTable('suppliers.dbf')
    fireEvent.change(screen.getByLabelText('Local model name'), { target: { value: 'llama3.2' } })
    click()
    expect(
      await screen.findByText(/AI-assisted suggestions applied to 2 field/)
    ).toBeInTheDocument()
    expect(
      screen.getByText(/verified this session \(model llama3\.2 responded\)/)
    ).toBeInTheDocument()
    expect(nameInput('SUPP_NAME')).toHaveValue('supplierName')
    expect(nameInput('CITY')).toHaveValue('town')
    expect(provenanceOf('SUPP_NAME')).toBe('AI-assisted')
    expect(provenanceOf('CITY')).toBe('AI-assisted')
    expect(provenanceOf('SUPP_ID')).toBe('Deterministic')
    expect(
      within(nameInput('SUPP_NAME').closest('tr') as HTMLElement).getByText(
        /model llama3\.2, confidence 0\.85/
      )
    ).toBeInTheDocument()
    expect(screen.queryByText('edited by user')).not.toBeInTheDocument() // AI is not a user edit
  })

  it('sends the recommender only metadata for the selected table', async () => {
    const rec = makeRecommender()
    render(<MappingEditor files={bundled()} createRecommender={() => rec} />)
    selectTable('suppliers.dbf')
    click()
    await screen.findByText(/AI-assisted suggestions applied/)
    const [payload] = (rec.recommendMappings as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(payload).toHaveLength(7)
    const serialized = JSON.stringify(payload)
    for (const entry of payload) {
      expect(Object.keys(entry).sort()).toEqual(['decimalCount', 'length', 'name', 'type'])
    }
    const firstRecord = sample.find(f => f.fileName === 'suppliers.dbf')!.records[0]
    for (const raw of Object.values(firstRecord.rawValues)) {
      if (raw.trim().length > 3) expect(serialized).not.toContain(raw.trim())
    }
    expect(serialized).not.toMatch(/suppliers\.dbf|minor-units|bundled/)
  })

  it('rejects unsafe suggestions visibly and keeps those fields deterministic', async () => {
    const rec = makeRecommender({
      recommendMappings: async () => [
        s('CRED_LIMIT', 'limit', 'decimal'), // monetary type change
        s('SUPP_ID', 'id', 'integer'), // identifier type change
        s('CITY', 'bad_name'), // invalid name
        s('SUPP_NAME', 'ACTIVE'), // duplicate of another field name
        s('ACTIVE', 'isActive', 'boolean') // valid
      ]
    })
    render(<MappingEditor files={bundled()} createRecommender={() => rec} />)
    selectTable('suppliers.dbf')
    click()
    await screen.findByText(/applied to 1 field\(s\); 4 rejected/)
    expect(screen.getByText(/Rejected CRED_LIMIT: Target type not allowed/)).toBeInTheDocument()
    expect(screen.getByText(/Rejected SUPP_ID: Target type not allowed/)).toBeInTheDocument()
    expect(screen.getByText(/Rejected CITY: Invalid or duplicate field name/)).toBeInTheDocument()
    expect(provenanceOf('CRED_LIMIT')).toBe('Deterministic')
    expect(provenanceOf('SUPP_ID')).toBe('Deterministic')
    expect(provenanceOf('ACTIVE')).toBe('AI-assisted')
    expect(screen.getByLabelText('Target type for CRED_LIMIT')).toHaveValue('integer')
    expect(screen.getByLabelText('Target type for SUPP_ID')).toHaveValue('string')
    expect(nameInput('CITY')).toHaveValue('city')
  })

  it('cannot change monetary preservation, and the denomination block remains for manual files', async () => {
    const rec = makeRecommender({
      recommendMappings: async () => [s('CRED_LIMIT', 'creditLimit', 'integer')]
    })
    render(<MappingEditor files={manual()} createRecommender={() => rec} />)
    selectTable('suppliers.dbf')
    click()
    await screen.findByText(/AI-assisted suggestions applied to 1 field/)
    expect(nameInput('CRED_LIMIT')).toHaveValue('creditLimit')
    expect(provenanceOf('CRED_LIMIT')).toBe('AI-assisted')
    // Human approval and denomination rules still apply.
    expect(screen.getByText(/Denomination: unconfirmed/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirm mapping' })).toBeDisabled()
    fireEvent.click(screen.getByRole('radio', { name: /Minor units/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm denomination' }))
    const note = screen.getByLabelText('Transformation note for CRED_LIMIT') as HTMLTextAreaElement
    expect(note.value).toMatch(/preserved unchanged\. No x100/)
    expect(note.closest('td')).toHaveTextContent(
      'Denomination minor-units, source user-confirmed, conversion none'
    )
    expect(screen.getByRole('button', { name: 'Confirm mapping' })).toBeEnabled()
  })

  it('keeps user edits after AI, invalidates confirmation, and still blocks invalid edits', async () => {
    render(<MappingEditor files={bundled()} createRecommender={() => makeRecommender()} />)
    selectTable('suppliers.dbf')
    fireEvent.change(nameInput('CITY'), { target: { value: 'town' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm mapping' }))
    expect(screen.getByText(/confirmed in memory/)).toBeInTheDocument()
    click()
    await screen.findByText(/AI-assisted suggestions applied/)
    expect(screen.queryByText(/confirmed in memory/)).not.toBeInTheDocument() // must re-confirm
    expect(nameInput('CITY')).toHaveValue('town') // user edit preserved
    fireEvent.change(nameInput('SUPP_NAME'), { target: { value: '' } })
    expect(screen.getByRole('button', { name: 'Confirm mapping' })).toBeDisabled()
    expect(nameInput('SUPP_NAME')).toHaveValue('')
    expect(screen.getAllByText('edited by user')).toHaveLength(2)
  })

  it('explains an AI mapping as AI-assisted and discards suggestions on request', async () => {
    render(<MappingEditor files={bundled()} createRecommender={() => makeRecommender()} />)
    selectTable('suppliers.dbf')
    click()
    await screen.findByText(/AI-assisted suggestions applied/)
    fireEvent.click(screen.getByRole('button', { name: 'Explain SUPP_NAME' }))
    const region = screen.getByRole('region', { name: 'Explanation for SUPP_NAME' })
    expect(region).toHaveTextContent(/AI-assisted suggestion from llama3\.2/)
    expect(region.textContent!.trim().split(/\s+/).length).toBeLessThanOrEqual(100)
    fireEvent.click(screen.getByRole('button', { name: 'Discard AI suggestions' }))
    expect(nameInput('SUPP_NAME')).toHaveValue('suppName')
    expect(provenanceOf('SUPP_NAME')).toBe('Deterministic')
    expect(screen.queryByRole('button', { name: 'Discard AI suggestions' })).not.toBeInTheDocument()
    expect(screen.getByText('Local inference: not attempted.')).toBeInTheDocument()
  })

  it('explains deterministic mappings as deterministic even after an AI run elsewhere', async () => {
    render(<MappingEditor files={bundled()} createRecommender={() => makeRecommender()} />)
    selectTable('suppliers.dbf')
    click()
    await screen.findByText(/AI-assisted suggestions applied/)
    fireEvent.click(screen.getByRole('button', { name: 'Explain SUPP_ID' }))
    const region = screen.getByRole('region', { name: 'Explanation for SUPP_ID' })
    expect(region).toHaveTextContent(/deterministic rule-based/)
    expect(region).not.toHaveTextContent(/AI-assisted suggestion/)
  })
})

describe('application level', () => {
  it('makes no network call until AI is requested, and none for sample loading or editing', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    fireEvent.change(nameInput('PROD_NAME'), { target: { value: 'title' } })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('with no Ollama running, the default recommender yields an unavailable fallback', async () => {
    const fetchSpy = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    vi.stubGlobal('fetch', fetchSpy)
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    click()
    expect(await screen.findByText(/The local AI model is unavailable/)).toBeInTheDocument()
    const urls = (fetchSpy.mock.calls as unknown as [string][]).map(c => String(c[0]))
    expect(urls.length).toBeGreaterThan(0)
    urls.forEach(u => expect(u.startsWith('http://localhost:11434/api/')).toBe(true))
    expect(screen.queryByText('AI-assisted')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirm mapping' })).toBeEnabled()
  })
})
