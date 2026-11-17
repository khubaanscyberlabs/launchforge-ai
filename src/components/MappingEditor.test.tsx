import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import MappingEditor from './MappingEditor'
import App from '../App'
import { generateSyntheticDBFFiles } from '@/services/syntheticData'
import { parseSampleFiles } from '@/test/fixtures/parsedSample'
import { DBFTestHelper } from '@/test/fixtures/dbfTestHelpers'
import type { ParsedFile } from '@/types/schema'

let sample: ParsedFile[]
beforeAll(async () => {
  sample = await parseSampleFiles()
})
afterEach(() => {
  vi.useRealTimers()
})

const bundled = (): ParsedFile[] =>
  sample.map(f => ({ ...f, origin: 'bundled-synthetic' as const }))
const manual = (): ParsedFile[] => sample.map(f => ({ ...f, origin: 'manual-upload' as const }))
const nameInput = (field: string) => screen.getByLabelText(`Modern name for ${field}`)
const selectTable = (name: string) =>
  fireEvent.change(screen.getByLabelText('Select table to map'), { target: { value: name } })
const confirmBtn = () => screen.getByRole('button', { name: 'Confirm mapping' })

describe('rendering', () => {
  it('shows an empty state without files', () => {
    render(<MappingEditor files={[]} />)
    expect(screen.getByText(/Load files to review/)).toBeInTheDocument()
  })

  it('renders every proposal column, deterministic provenance and Explain actions', () => {
    render(<MappingEditor files={bundled()} />)
    const table = screen.getByRole('table', { name: 'Mapping proposals for products.dbf' })
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map(h => h.textContent)
    ).toEqual([
      'Source field',
      'DBF type',
      'Modern name',
      'Target type',
      'Nullable',
      'Transformation note',
      'Provenance',
      'Explain'
    ])
    expect(within(table).getAllByRole('row')).toHaveLength(8) // header + 7 fields
    expect(nameInput('SUPP_ID')).toHaveValue('suppId')
    expect(screen.getByLabelText('Target type for UNIT_COST')).toHaveValue('integer')
    expect(within(table).getAllByText('Deterministic')).toHaveLength(7)
    expect(screen.queryByText('AI-assisted')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Explain / })).toHaveLength(7)
  })
})

describe('trusted bundled data', () => {
  it('confirms minor units automatically with an audit record and allows confirmation', () => {
    const onTableConfirmed = vi.fn()
    render(<MappingEditor files={bundled()} onTableConfirmed={onTableConfirmed} />)
    expect(screen.getByText(/Confirmed automatically/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirm denomination' })).not.toBeInTheDocument()
    const audit = screen.getByLabelText('Denomination audit record (memory only)')
    expect(audit).toHaveTextContent('synthetic-schema-match')
    expect(audit).toHaveTextContent('bundled-synthetic')
    expect(audit).toHaveTextContent('automatic (trusted bundle)')
    expect(confirmBtn()).toBeEnabled()
    fireEvent.click(confirmBtn())
    expect(onTableConfirmed).toHaveBeenCalledTimes(1)
    expect(onTableConfirmed.mock.calls[0][0].fileName).toBe('products.dbf')
    expect(screen.getByText(/confirmed in memory\. No data has been migrated/)).toBeInTheDocument()
  })
})

describe('manual-file schema impersonation', () => {
  it('defaults an impersonating manual file to unconfirmed and blocks progression', () => {
    render(<MappingEditor files={manual()} />)
    expect(screen.getByText(/Manual upload \(untrusted/)).toBeInTheDocument()
    expect(screen.queryByText(/Confirmed automatically/)).not.toBeInTheDocument()
    expect(screen.getByText(/Denomination: unconfirmed/)).toBeInTheDocument()
    expect(confirmBtn()).toBeDisabled()
    expect(screen.getByRole('region', { name: 'Progression blockers' })).toHaveTextContent(
      /denomination has not been confirmed/
    )
    expect(
      screen.queryByLabelText('Denomination audit record (memory only)')
    ).not.toBeInTheDocument()
  })

  it('requires explicit confirmation, then records user-confirmed audit metadata', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-04T05:06:07Z'))
    render(<MappingEditor files={manual()} />)
    const confirmDenom = screen.getByRole('button', { name: 'Confirm denomination' })
    expect(confirmDenom).toBeDisabled()
    fireEvent.click(screen.getByRole('radio', { name: /Minor units/ }))
    expect(confirmDenom).toBeEnabled()
    expect(confirmBtn()).toBeDisabled() // selection alone is not confirmation
    fireEvent.click(confirmDenom)
    expect(confirmBtn()).toBeEnabled()
    const audit = screen.getByLabelText('Denomination audit record (memory only)')
    expect(audit).toHaveTextContent('user-confirmed')
    expect(audit).toHaveTextContent('manual-upload')
    expect(audit).toHaveTextContent('2026-03-04T05:06:07.000Z')
  })

  it('shows the actual denomination, conversion and source beside monetary fields', () => {
    render(<MappingEditor files={manual()} />)
    fireEvent.click(screen.getByRole('radio', { name: /Minor units/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm denomination' }))
    const note = screen.getByLabelText('Transformation note for UNIT_COST')
    const cell = note.closest('td') as HTMLElement
    expect(cell).toHaveTextContent(
      'Denomination minor-units, source user-confirmed, conversion none'
    )
    expect((note as HTMLTextAreaElement).value).toMatch(/preserved unchanged\. No x100/)
  })

  it('treats a replaced file as new: a prior confirmation does not carry over', () => {
    const files = manual()
    const { rerender } = render(<MappingEditor files={files} />)
    fireEvent.click(screen.getByRole('radio', { name: /Minor units/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm denomination' }))
    expect(confirmBtn()).toBeEnabled()
    rerender(<MappingEditor files={files.map(f => ({ ...f }))} />)
    expect(screen.getByText(/Denomination: unconfirmed/)).toBeInTheDocument()
    expect(confirmBtn()).toBeDisabled()
  })

  it('offers major units with the exact-conversion explanation', () => {
    render(<MappingEditor files={manual()} />)
    expect(screen.getByRole('radio', { name: /Major units/ })).toBeInTheDocument()
    expect(
      screen.getByText(/exact decimal-string shift of 2 places, never floating-point/)
    ).toBeInTheDocument()
  })
})

describe('editing and 300 ms validation', () => {
  it('shows inline name errors only after the 300 ms debounce and keeps the typed value', () => {
    vi.useFakeTimers()
    render(<MappingEditor files={bundled()} />)
    selectTable('suppliers.dbf')
    act(() => {
      vi.advanceTimersByTime(400)
    })
    fireEvent.change(nameInput('CITY'), { target: { value: '1 bad' } })
    expect(nameInput('CITY')).toHaveValue('1 bad') // edit kept immediately
    expect(confirmBtn()).toBeDisabled() // gating is not debounced
    act(() => {
      vi.advanceTimersByTime(299)
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(1)
    })
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(/only letters/)
    expect(alert).toHaveTextContent(/start with a digit/)
    expect(nameInput('CITY')).toHaveAttribute('aria-invalid', 'true')
    expect(nameInput('CITY')).toHaveAccessibleDescription(/only letters/)
    expect(nameInput('CITY')).toHaveValue('1 bad')
  })

  it('restarts the debounce on each keystroke', () => {
    vi.useFakeTimers()
    render(<MappingEditor files={bundled()} />)
    selectTable('suppliers.dbf')
    act(() => {
      vi.advanceTimersByTime(400)
    })
    fireEvent.change(nameInput('CITY'), { target: { value: '' } })
    act(() => {
      vi.advanceTimersByTime(200)
    })
    fireEvent.change(nameInput('CITY'), { target: { value: 'x y' } })
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(100)
    })
    expect(screen.getByRole('alert')).toHaveTextContent(/only letters/)
  })

  it('detects empty names and case-insensitive duplicates on both fields', () => {
    vi.useFakeTimers()
    render(<MappingEditor files={bundled()} />)
    selectTable('suppliers.dbf')
    fireEvent.change(nameInput('CITY'), { target: { value: '' } })
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(screen.getByRole('alert')).toHaveTextContent(/must not be empty/)
    fireEvent.change(nameInput('CITY'), { target: { value: 'ACTIVE' } })
    act(() => {
      vi.advanceTimersByTime(300)
    })
    const alerts = screen.getAllByRole('alert')
    expect(alerts).toHaveLength(2)
    alerts.forEach(a => expect(a).toHaveTextContent(/duplicates another field/))
    expect(nameInput('ACTIVE')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('region', { name: 'Progression blockers' })).toBeInTheDocument()
    fireEvent.change(nameInput('CITY'), { target: { value: 'town' } })
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(confirmBtn()).toBeEnabled()
  })

  it('keeps every edit when switching tables and back', () => {
    render(<MappingEditor files={bundled()} />)
    selectTable('suppliers.dbf')
    fireEvent.change(nameInput('CITY'), { target: { value: 'town' } })
    fireEvent.click(screen.getByLabelText('Nullable for CITY'))
    fireEvent.change(screen.getByLabelText('Transformation note for CITY'), {
      target: { value: 'My note' }
    })
    selectTable('products.dbf')
    expect(nameInput('SUPP_ID')).toHaveValue('suppId')
    selectTable('suppliers.dbf')
    expect(nameInput('CITY')).toHaveValue('town')
    expect(screen.getByLabelText('Nullable for CITY')).toBeChecked()
    expect(screen.getByLabelText('Transformation note for CITY')).toHaveValue('My note')
    expect(nameInput('SUPP_NAME')).toHaveValue('suppName')
    expect(screen.getAllByText('edited by user')).toHaveLength(1)
    expect(screen.getAllByText('Deterministic').length).toBeGreaterThan(0)
  })

  it('invalidates an earlier confirmation when the mapping is edited afterwards', () => {
    render(<MappingEditor files={bundled()} />)
    fireEvent.click(confirmBtn())
    expect(screen.getByText(/confirmed in memory/)).toBeInTheDocument()
    fireEvent.change(nameInput('PROD_NAME'), { target: { value: 'title' } })
    expect(screen.queryByText(/confirmed in memory/)).not.toBeInTheDocument()
  })

  it('rejects an empty transformation note with an inline error', () => {
    vi.useFakeTimers()
    render(<MappingEditor files={bundled()} />)
    fireEvent.change(screen.getByLabelText('Transformation note for PROD_NAME'), {
      target: { value: '' }
    })
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(screen.getByRole('alert')).toHaveTextContent(/must not be empty/)
    expect(confirmBtn()).toBeDisabled()
  })
})

describe('financial and identifier safeguards', () => {
  it('locks CREDIT_ID and monetary target types and marks them', () => {
    render(<MappingEditor files={bundled()} />)
    selectTable('supplier_credits.dbf')
    const idSelect = screen.getByLabelText('Target type for CREDIT_ID')
    expect(idSelect).toBeDisabled()
    expect(idSelect).toHaveValue('string')
    expect(within(idSelect).getAllByRole('option')).toHaveLength(1)
    const row = idSelect.closest('tr') as HTMLElement
    expect(within(row).getByText('identifier')).toBeInTheDocument()
    expect(within(row).queryByText('monetary')).not.toBeInTheDocument()
    const amt = screen.getByLabelText('Target type for CRED_AMT')
    expect(amt).toBeDisabled()
    expect(amt).toHaveValue('integer')
    expect(within(amt.closest('tr') as HTMLElement).getByText('monetary')).toBeInTheDocument()
  })

  it('lets general fields change only to safe types', () => {
    render(<MappingEditor files={bundled()} />)
    selectTable('suppliers.dbf')
    const terms = screen.getByLabelText('Target type for TERMS_DAYS')
    expect(
      within(terms)
        .getAllByRole('option')
        .map(o => o.textContent)
    ).toEqual(['integer', 'decimal', 'string'])
    fireEvent.change(terms, { target: { value: 'string' } })
    expect(terms).toHaveValue('string')
  })
})

describe('unsupported fields', () => {
  it('shows an unsupported field as excluded and blocks progression', () => {
    const file: ParsedFile = {
      ...sample[0],
      origin: 'manual-upload',
      fileName: 'float.dbf',
      descriptors: [
        { ...sample[0].descriptors[0] },
        {
          ...sample[0].descriptors[1],
          name: 'TOTAL_AMOUNT',
          type: 'F',
          length: 10,
          decimalCount: 2
        }
      ]
    }
    render(<MappingEditor files={[file]} />)
    const select = screen.getByLabelText('Target type for TOTAL_AMOUNT')
    expect(select).toBeDisabled()
    expect(select).toHaveValue('unsupported')
    expect(screen.getByLabelText('Nullable for TOTAL_AMOUNT')).toBeDisabled()
    expect(screen.getByText('Unsupported: excluded')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Progression blockers' })).toHaveTextContent(
      /unsupported type 'F'/
    )
    expect(confirmBtn()).toBeDisabled()
    expect(screen.queryByText('monetary')).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Monetary denomination' })).not.toBeInTheDocument()
  })
})

describe('accessibility and keyboard', () => {
  it('has labelled controls and a table caption', () => {
    render(<MappingEditor files={bundled()} />)
    expect(screen.getByRole('region', { name: 'Mapping Editor' })).toBeInTheDocument()
    expect(screen.getByLabelText('Select table to map')).toBeInTheDocument()
    for (const f of sample[0].descriptors) {
      expect(screen.getByLabelText(`Modern name for ${f.name}`)).toBeInTheDocument()
      expect(screen.getByLabelText(`Nullable for ${f.name}`)).toBeInTheDocument()
      expect(screen.getByLabelText(`Transformation note for ${f.name}`)).toBeInTheDocument()
    }
    expect(screen.getAllByRole('rowheader')).toHaveLength(7)
  })

  it('opens Explain with Enter/Space-style activation and closes it with Escape, restoring focus', () => {
    render(<MappingEditor files={bundled()} />)
    const button = screen.getByRole('button', { name: 'Explain SUPP_ID' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    button.focus()
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    const region = screen.getByRole('region', { name: 'Explanation for SUPP_ID' })
    expect(region).toHaveTextContent(/Legacy field SUPP_ID has type C/)
    expect(region).toHaveTextContent(/deterministic rule-based/)
    expect(region.textContent!.trim().split(/\s+/).length).toBeLessThanOrEqual(100)
    fireEvent.keyDown(button, { key: 'Escape' })
    expect(
      screen.queryByRole('region', { name: 'Explanation for SUPP_ID' })
    ).not.toBeInTheDocument()
    expect(button).toHaveFocus()
  })

  it('explains monetary fields without mentioning AI and says how money is handled', () => {
    render(<MappingEditor files={bundled()} />)
    selectTable('payments.dbf')
    fireEvent.click(screen.getByRole('button', { name: 'Explain PAY_AMT' }))
    const region = screen.getByRole('region', { name: 'Explanation for PAY_AMT' })
    expect(region).toHaveTextContent(/preserved unchanged/)
    expect(region).not.toHaveTextContent(/AI-assisted/)
  })

  it('uses native tabbable controls in row order', () => {
    render(<MappingEditor files={bundled()} />)
    const row = screen.getByLabelText('Modern name for SUPP_ID').closest('tr') as HTMLElement
    const controls = within(row)
      .getAllByRole('textbox')
      .concat(within(row).getAllByRole('combobox'), within(row).getAllByRole('checkbox'))
    controls.forEach(c => expect(c).not.toHaveAttribute('tabindex', '-1'))
  })
})

describe('both loading workflows in the App', () => {
  const uploadBundleFile = (fileName: string) => {
    const generated = generateSyntheticDBFFiles().find(f => f.fileName === fileName)!
    const file = new File([generated.bytes as BlobPart], fileName)
    fireEvent.change(screen.getByLabelText('Choose DBF file'), { target: { files: [file] } })
  }

  it('keeps Schema Inspector, sample loader and upload alongside the editor', () => {
    render(<App />)
    expect(screen.getByRole('button', { name: 'Load Sample Data' })).toBeInTheDocument()
    expect(screen.getByLabelText('Choose DBF file')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Schema Inspector' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Mapping Editor' })).toBeInTheDocument()
  })

  it('sample loading trusts the bundle and keeps the 347 total', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    expect(await screen.findByText(/Total records: 347/)).toBeInTheDocument()
    expect(await screen.findByText(/Confirmed automatically/)).toBeInTheDocument()
    expect(screen.getByText(/Bundled synthetic sample/)).toBeInTheDocument()
    expect(confirmBtn()).toBeEnabled()
    expect(screen.getByRole('grid', { name: 'Fields of products.dbf' })).toBeInTheDocument()
  })

  it('a manually uploaded byte-identical synthetic file is untrusted', async () => {
    render(<App />)
    uploadBundleFile('suppliers.dbf')
    expect(await screen.findByText(/Manual upload \(untrusted/)).toBeInTheDocument()
    expect(screen.queryByText(/Confirmed automatically/)).not.toBeInTheDocument()
    expect(screen.getByText(/Denomination: unconfirmed/)).toBeInTheDocument()
    expect(confirmBtn()).toBeDisabled()
  })

  it('uploading a look-alike over a sample table removes its automatic trust', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    expect(confirmBtn()).toBeEnabled()
    uploadBundleFile('products.dbf')
    await screen.findByText(/Manual upload \(untrusted/)
    expect(screen.queryByText(/Confirmed automatically/)).not.toBeInTheDocument()
    expect(confirmBtn()).toBeDisabled()
    // The other four sample tables remain trusted.
    selectTable('suppliers.dbf')
    expect(screen.getByText(/Confirmed automatically/)).toBeInTheDocument()
  })

  it('maps a manually uploaded non-synthetic file only after denomination confirmation', async () => {
    render(<App />)
    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: {
        files: [DBFTestHelper.bufferToFile(DBFTestHelper.createSimpleDBF(), 'simple.dbf')]
      }
    })
    await screen.findByText(/Manual upload \(untrusted/)
    expect(nameInput('AMOUNT')).toHaveValue('amount')
    // AMOUNT has 2 decimals: minor-unit confirmation is rejected, major units are accepted.
    fireEvent.click(screen.getByRole('radio', { name: /Minor units/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm denomination' }))
    expect(confirmBtn()).toBeDisabled()
    expect(screen.getByRole('region', { name: 'Progression blockers' })).toHaveTextContent(
      /minor units but has 2 decimal places/
    )
    fireEvent.click(screen.getByRole('radio', { name: /Major units/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm denomination' }))
    expect(confirmBtn()).toBeEnabled()
  })

  it('performs no storage writes or network calls', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    fireEvent.change(nameInput('PROD_NAME'), { target: { value: 'title' } })
    fireEvent.click(confirmBtn())
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
    setItem.mockRestore()
  })
})
