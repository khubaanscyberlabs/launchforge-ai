import { StrictMode, useCallback, useState } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import App from '../App'
import MappingEditor from './MappingEditor'
import { RECON_TABLES } from '@/services/reconciliation'
import { generateSyntheticDBFFiles } from '@/services/syntheticData'
import { parseSampleFiles } from '@/test/fixtures/parsedSample'
import type { ConfirmedMapping, TableEditState } from '@/types/mapping'
import type { ParsedFile } from '@/types/schema'

const editorSelect = () => screen.getByLabelText('Select table to map')
const selectTable = (name: string) => fireEvent.change(editorSelect(), { target: { value: name } })
const confirmBtn = () => screen.getByRole('button', { name: 'Confirm mapping' })
const required = () => screen.getByRole('list', { name: 'Required confirmed mappings' })
const dashState = (t: string) =>
  required().querySelector(`[data-table="${t}"]`)?.getAttribute('data-state')
const editorConfirmed = () => screen.queryByText(/confirmed in memory/) !== null
const loadSamples = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
  await screen.findByText(/Confirmed automatically/)
}

describe('regression: confirmation survives table selection (Chrome defect 05BJ)', () => {
  it('confirm products -> select suppliers -> return to products keeps the confirmation', async () => {
    render(
      <StrictMode>
        <App />
      </StrictMode>
    )
    await loadSamples()
    fireEvent.click(confirmBtn())
    expect(await screen.findByTestId('source-pane')).toBeInTheDocument()
    expect(dashState('products')).toBe('confirmed')

    selectTable('suppliers.dbf')
    expect(editorConfirmed()).toBe(false) // suppliers itself is not confirmed
    expect(dashState('products')).toBe('confirmed')
    expect(screen.getByTestId('source-pane')).toBeInTheDocument()

    selectTable('products.dbf')
    expect(editorConfirmed()).toBe(true)
    expect(
      screen.getByText(
        'Mapping for products.dbf confirmed in memory. No data has been migrated or stored.'
      )
    ).toBeInTheDocument()
    expect(screen.getByTestId('source-pane')).toBeInTheDocument()
    expect(dashState('products')).toBe('confirmed')
    expect(
      within(required())
        .getAllByRole('listitem')
        .filter(i => i.getAttribute('data-state') === 'confirmed')
    ).toHaveLength(1)
  })

  it('survives real pointer and keyboard selection, debounce windows, and repeated switching', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    await user.click(confirmBtn())
    for (const name of [
      'suppliers.dbf',
      'purchases.dbf',
      'products.dbf',
      'payments.dbf',
      'products.dbf'
    ]) {
      await user.selectOptions(editorSelect(), name)
      await new Promise(r => setTimeout(r, 350)) // past the 300 ms validation debounce
      expect(dashState('products')).toBe('confirmed')
    }
    expect(editorConfirmed()).toBe(true)
    editorSelect().focus()
    await user.keyboard('{ArrowDown}{ArrowUp}')
    expect(dashState('products')).toBe('confirmed')
  })

  it('keeps the confirmation when other panels change their own table selection', async () => {
    render(<App />)
    await loadSamples()
    fireEvent.click(confirmBtn())
    await screen.findByTestId('source-pane')
    fireEvent.change(screen.getByLabelText('Select table to preview'), {
      target: { value: 'payments.dbf' }
    })
    fireEvent.change(screen.getByLabelText('Select file to inspect'), {
      target: { value: 'payments.dbf' }
    })
    fireEvent.change(screen.getByLabelText('Select table to preview'), {
      target: { value: 'products.dbf' }
    })
    expect(screen.getByTestId('source-pane')).toBeInTheDocument()
    expect(dashState('products')).toBe('confirmed')
  })
})

describe('five-table sequential confirmation', () => {
  it('keeps all five independent confirmations with their own provenance, and enables reconciliation', async () => {
    render(<App />)
    await loadSamples()
    for (const t of RECON_TABLES) {
      selectTable(`${t}.dbf`)
      fireEvent.click(confirmBtn())
    }
    for (const t of RECON_TABLES) {
      expect(dashState(t)).toBe('confirmed')
      expect(required().querySelector(`[data-table="${t}"]`)).toHaveTextContent(
        'origin bundled-synthetic, denomination minor-units, source synthetic-schema-match'
      )
    }
    // Walking back through every table shows each one still confirmed.
    for (const t of [...RECON_TABLES].reverse()) {
      selectTable(`${t}.dbf`)
      expect(
        screen.getByText(
          `Mapping for ${t}.dbf confirmed in memory. No data has been migrated or stored.`
        )
      ).toBeInTheDocument()
    }
    const run = screen.getByRole('button', { name: 'Run reconciliation' })
    expect(run).toBeEnabled()
    fireEvent.click(run)
    expect(
      within(screen.getByTestId('reconciliation-result')).getByLabelText('Reconciliation totals')
    ).toHaveTextContent('Supplier accounts24')
  })

  it('keeps each user-confirmed denomination and its audit record when switching tables (manual files)', async () => {
    render(<App />)
    const bytes = generateSyntheticDBFFiles()
    for (const name of ['payments.dbf', 'purchases.dbf']) {
      const b = bytes.find(f => f.fileName === name)!
      fireEvent.change(screen.getByLabelText('Choose DBF file'), {
        target: { files: [new File([b.bytes as BlobPart], name)] }
      })
      await waitFor(() =>
        expect(within(editorSelect()).getByRole('option', { name })).toBeInTheDocument()
      )
    }
    for (const [name, denom] of [
      ['payments.dbf', /Minor units/],
      ['purchases.dbf', /Minor units/]
    ] as const) {
      selectTable(name)
      fireEvent.click(screen.getByRole('radio', { name: denom }))
      fireEvent.click(screen.getByRole('button', { name: 'Confirm denomination' }))
      fireEvent.click(confirmBtn())
    }
    selectTable('payments.dbf')
    const audit = screen.getByLabelText('Denomination audit record (memory only)')
    expect(audit).toHaveTextContent('user-confirmed')
    expect(audit).toHaveTextContent('manual-upload')
    expect(editorConfirmed()).toBe(true)
    expect(dashState('payments')).toBe('confirmed')
    expect(dashState('purchases')).toBe('confirmed')
    expect(required().querySelector('[data-table="payments"]')).toHaveTextContent(
      'origin manual-upload, denomination minor-units, source user-confirmed'
    )
  })
})

describe('invalidation stays targeted', () => {
  it('editing one confirmed table withdraws only that table and the dependent reconciliation', async () => {
    render(<App />)
    await loadSamples()
    for (const t of RECON_TABLES) {
      selectTable(`${t}.dbf`)
      fireEvent.click(confirmBtn())
    }
    fireEvent.click(screen.getByRole('button', { name: 'Run reconciliation' }))
    expect(screen.getByTestId('reconciliation-result')).toBeInTheDocument()

    selectTable('suppliers.dbf')
    fireEvent.change(screen.getByLabelText('Modern name for CITY'), { target: { value: 'town' } })
    expect(dashState('suppliers')).toBe('unconfirmed')
    for (const t of RECON_TABLES.filter(t => t !== 'suppliers'))
      expect(dashState(t)).toBe('confirmed')
    expect(screen.queryByTestId('reconciliation-result')).not.toBeInTheDocument()
    expect(screen.getByText(/previous reconciliation result was withdrawn/)).toBeInTheDocument()

    // The edit is kept when switching away and back; the table stays unconfirmed until re-confirmed.
    selectTable('products.dbf')
    selectTable('suppliers.dbf')
    expect(screen.getByLabelText('Modern name for CITY')).toHaveValue('town')
    expect(editorConfirmed()).toBe(false)
    fireEvent.click(confirmBtn())
    expect(dashState('suppliers')).toBe('confirmed')
    expect(screen.getByRole('button', { name: 'Run reconciliation' })).toBeEnabled()
  })

  it('reverting an edit does not silently restore the confirmation', async () => {
    render(<App />)
    await loadSamples()
    fireEvent.click(confirmBtn())
    fireEvent.change(screen.getByLabelText('Modern name for PROD_NAME'), {
      target: { value: 'title' }
    })
    fireEvent.change(screen.getByLabelText('Modern name for PROD_NAME'), {
      target: { value: 'prodName' }
    })
    expect(dashState('products')).toBe('unconfirmed')
    selectTable('suppliers.dbf')
    selectTable('products.dbf')
    expect(dashState('products')).toBe('unconfirmed')
  })

  it('replacing a dataset by manual upload invalidates only that table, which then starts untrusted', async () => {
    render(<App />)
    await loadSamples()
    for (const t of RECON_TABLES) {
      selectTable(`${t}.dbf`)
      fireEvent.click(confirmBtn())
    }
    const b = generateSyntheticDBFFiles().find(f => f.fileName === 'payments.dbf')!
    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [new File([b.bytes as BlobPart], 'payments.dbf')] }
    })
    await waitFor(() => expect(dashState('payments')).toBe('unconfirmed'))
    for (const t of RECON_TABLES.filter(t => t !== 'payments'))
      expect(dashState(t)).toBe('confirmed')
    selectTable('payments.dbf')
    expect(screen.getByText(/Manual upload \(untrusted/)).toBeInTheDocument()
    expect(confirmBtn()).toBeDisabled()
  })

  it('reloading the sample bundle replaces every table and clears all confirmations and edits', async () => {
    render(<App />)
    await loadSamples()
    fireEvent.change(screen.getByLabelText('Modern name for PROD_NAME'), {
      target: { value: 'title' }
    })
    fireEvent.click(confirmBtn())
    selectTable('suppliers.dbf')
    fireEvent.click(confirmBtn())
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await waitFor(() => expect(dashState('products')).toBe('unconfirmed'))
    expect(dashState('suppliers')).toBe('unconfirmed')
    selectTable('products.dbf')
    expect(screen.getByLabelText('Modern name for PROD_NAME')).toHaveValue('prodName')
  })
})

describe('root cause: editor state loss can no longer delete application confirmations', () => {
  let files: ParsedFile[]
  beforeAll(async () => {
    files = (await parseSampleFiles()).map(f => ({ ...f, origin: 'bundled-synthetic' as const }))
  })

  function Harness({ editorKey }: { editorKey: number }) {
    const [confirmations, setConfirmations] = useState<Map<ParsedFile, ConfirmedMapping>>(new Map())
    const [editStates, setEditStates] = useState<Map<ParsedFile, TableEditState>>(new Map())
    const onConfirm = useCallback(
      (f: ParsedFile, c: ConfirmedMapping) => setConfirmations(p => new Map(p).set(f, c)),
      []
    )
    const onWithdraw = useCallback(
      (f: ParsedFile) =>
        setConfirmations(p => {
          const n = new Map(p)
          n.delete(f)
          return n
        }),
      []
    )
    return (
      <>
        <p data-testid="count">{confirmations.size}</p>
        <MappingEditor
          key={editorKey}
          files={files}
          confirmations={confirmations}
          onConfirm={onConfirm}
          onWithdraw={onWithdraw}
          editStates={editStates}
          setEditStates={setEditStates}
        />
      </>
    )
  }

  it('keeps confirmations and edits when the editor component is remounted', () => {
    const { rerender } = render(<Harness editorKey={1} />)
    selectTable('suppliers.dbf')
    fireEvent.change(screen.getByLabelText('Modern name for CITY'), { target: { value: 'town' } })
    fireEvent.click(confirmBtn())
    selectTable('products.dbf')
    fireEvent.click(confirmBtn())
    expect(screen.getByTestId('count')).toHaveTextContent('2')
    rerender(<Harness editorKey={2} />) // previously this wiped the editor and deleted the app copy
    expect(screen.getByTestId('count')).toHaveTextContent('2')
    expect(editorConfirmed()).toBe(true)
    selectTable('suppliers.dbf')
    expect(screen.getByLabelText('Modern name for CITY')).toHaveValue('town')
    expect(editorConfirmed()).toBe(true)
  })

  it('the confirmed snapshot carries the exact mapping, denomination and audit metadata', () => {
    let captured: ConfirmedMapping | undefined
    function Capture() {
      const [c, setC] = useState<Map<ParsedFile, ConfirmedMapping>>(new Map())
      return (
        <MappingEditor
          files={files}
          confirmations={c}
          onConfirm={(f, m) => {
            captured = m
            setC(p => new Map(p).set(f, m))
          }}
        />
      )
    }
    render(<Capture />)
    fireEvent.change(screen.getByLabelText('Modern name for PROD_NAME'), {
      target: { value: 'title' }
    })
    fireEvent.click(confirmBtn())
    expect(captured?.file.fileName).toBe('products.dbf')
    expect(
      captured?.table.fields.find(f => f.mapping.legacyField.name === 'PROD_NAME')?.mapping
        .modernName
    ).toBe('title')
    expect(captured?.table.confirmation).toMatchObject({
      denomination: 'minor-units',
      denominationSource: 'synthetic-schema-match',
      fileOrigin: 'bundled-synthetic'
    })
    expect(captured?.signature.length).toBeGreaterThan(10)
  })
})
