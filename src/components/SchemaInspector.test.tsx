import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import SchemaInspector from './SchemaInspector'
import SampleDataLoader from './SampleDataLoader'
import DBFUpload from './DBFUpload'
import App from '../App'
import { DBFParser } from '@/services/dbfParser'
import { parseSampleFiles } from '@/test/fixtures/parsedSample'
import { DBFTestHelper } from '@/test/fixtures/dbfTestHelpers'
import type { ParsedFile } from '@/types/schema'

let sample: ParsedFile[]
let simple: ParsedFile

beforeAll(async () => {
  sample = await parseSampleFiles()
  const r = await new DBFParser().parseFile(
    DBFTestHelper.bufferToFile(DBFTestHelper.createSimpleDBF(), 'simple.dbf')
  )
  simple = {
    fileName: 'simple.dbf',
    header: r.header!,
    descriptors: r.descriptors!,
    records: r.records!,
    warnings: []
  }
})

describe('SchemaInspector', () => {
  it('shows an empty-state prompt with no files', () => {
    render(<SchemaInspector files={[]} />)
    expect(screen.getByText(/Load the sample data or upload/)).toBeInTheDocument()
    expect(screen.queryByRole('grid')).not.toBeInTheDocument()
  })

  it('displays metadata and every field attribute', () => {
    render(<SchemaInspector files={[simple]} />)
    const meta = screen.getByLabelText('Metadata for simple.dbf')
    expect(meta).toHaveTextContent('simple.dbf')
    expect(meta).toHaveTextContent('dBase III (0x03)')
    expect(meta).toHaveTextContent('2024-01-15')
    expect(meta).toHaveTextContent('2')
    expect(meta).toHaveTextContent('50 bytes')

    const grid = screen.getByRole('grid', { name: 'Fields of simple.dbf' })
    expect(
      within(grid)
        .getAllByRole('columnheader')
        .map(h => h.textContent)
    ).toEqual(['Field', 'Type', 'Length', 'Decimals', 'Indicators'])
    const amountRow = within(grid)
      .getByRole('gridcell', { name: 'AMOUNT' })
      .closest('[role=row]') as HTMLElement
    const cells = within(amountRow).getAllByRole('gridcell')
    expect(cells.map(c => c.textContent)).toEqual([
      'AMOUNT',
      'N',
      '10',
      '2',
      'monetary fieldfloating-point candidate'
    ])
  })

  it('shows the floating-point recommendation only when relevant', () => {
    const { unmount } = render(<SchemaInspector files={[simple]} />)
    expect(screen.getByText(/convert floating-point candidate fields/)).toBeInTheDocument()
    unmount()
    render(<SchemaInspector files={[sample[0]]} />)
    expect(screen.queryByText(/convert floating-point candidate fields/)).not.toBeInTheDocument()
  })

  it('shows the single-file notice inside the diagram area and no edges', () => {
    render(<SchemaInspector files={[simple]} />)
    const region = screen.getByRole('region', { name: 'Schema diagram (scrollable)' })
    expect(within(region).getByText(/requires loading additional files/)).toBeInTheDocument()
    expect(screen.getByRole('img')).toHaveAccessibleName(/No relationships inferred/)
    expect(screen.queryByText('Inferred relationships')).not.toBeInTheDocument()
  })

  it('lists directed relationships and describes them in the diagram label', () => {
    render(<SchemaInspector files={sample} />)
    const list = screen.getByRole('list', { name: 'Inferred relationships' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(7)
    expect(list).toHaveTextContent('purchases.PROD_ID → products.PROD_ID')
    expect(list).toHaveTextContent('payments.SUPP_ID → suppliers.SUPP_ID')
    const img = screen.getByRole('img')
    expect(img).toHaveAccessibleName(/5 tables/)
    expect(img).toHaveAccessibleName(/7 inferred relationships/)
    expect(img).toHaveAccessibleName(/supplier_credits\.PURCH_ID → purchases\.PURCH_ID/)
    expect(screen.queryByText(/requires loading additional files/)).not.toBeInTheDocument()
  })

  it('shows a no-relationship message for unrelated multi-file sets', () => {
    const other: ParsedFile = { ...simple, fileName: 'other.dbf' }
    render(<SchemaInspector files={[simple, other]} />)
    expect(screen.getByText(/No candidate relationships were inferred/)).toBeInTheDocument()
  })

  it('switches the inspected file with the accessible selector', () => {
    render(<SchemaInspector files={sample} />)
    const select = screen.getByLabelText('Select file to inspect')
    fireEvent.change(select, { target: { value: 'payments.dbf' } })
    expect(screen.getByRole('grid', { name: 'Fields of payments.dbf' })).toBeInTheDocument()
    expect(screen.getByLabelText('Metadata for payments.dbf')).toHaveTextContent('120')
  })

  it('supports roving-tabindex arrow-key navigation in the grid', () => {
    render(<SchemaInspector files={[simple]} />)
    const grid = screen.getByRole('grid')
    const header = within(grid).getAllByRole('columnheader')
    expect(header[0]).toHaveAttribute('tabindex', '0')
    expect(header[1]).toHaveAttribute('tabindex', '-1')
    expect(grid.querySelectorAll('[tabindex="0"]')).toHaveLength(1)

    header[0].focus()
    fireEvent.keyDown(header[0], { key: 'ArrowRight' })
    expect(header[1]).toHaveFocus()
    fireEvent.keyDown(header[1], { key: 'ArrowDown' })
    const typeCell = within(grid).getAllByRole('gridcell')[1]
    expect(typeCell).toHaveFocus()
    fireEvent.keyDown(typeCell, { key: 'End' })
    expect(within(grid).getAllByRole('gridcell')[4]).toHaveFocus()
    fireEvent.keyDown(document.activeElement as Element, { key: 'Home' })
    expect(within(grid).getAllByRole('gridcell')[0]).toHaveFocus()
    fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowUp' })
    expect(header[0]).toHaveFocus()
    fireEvent.keyDown(header[0], { key: 'ArrowLeft' })
    fireEvent.keyDown(header[0], { key: 'ArrowUp' })
    expect(header[0]).toHaveFocus()
    fireEvent.keyDown(header[0], { key: 'End', ctrlKey: true })
    const all = within(grid).getAllByRole('gridcell')
    expect(all[all.length - 1]).toHaveFocus()
    expect(grid.querySelectorAll('[tabindex="0"]')).toHaveLength(1)
  })

  it('makes the diagram region keyboard-focusable', () => {
    render(<SchemaInspector files={sample} />)
    expect(screen.getByRole('region', { name: 'Schema diagram (scrollable)' })).toHaveAttribute(
      'tabindex',
      '0'
    )
  })
})

async function parseWithWarnings(buffer: ArrayBuffer, name: string): Promise<ParsedFile> {
  const r = await new DBFParser().parseFile(DBFTestHelper.bufferToFile(buffer, name))
  return {
    fileName: name,
    header: r.header!,
    descriptors: r.descriptors!,
    records: r.records!,
    warnings: r.validationReport.findings.filter(f => f.severity === 'WARNING').map(f => f.message)
  }
}

describe('monetary classification display', () => {
  it('shows CREDIT_ID as a name-based hint and amounts as monetary fields', () => {
    render(<SchemaInspector files={sample} />)
    fireEvent.change(screen.getByLabelText('Select file to inspect'), {
      target: { value: 'supplier_credits.dbf' }
    })
    const grid = screen.getByRole('grid')
    const rowOf = (name: string) =>
      within(within(grid).getByRole('gridcell', { name }).closest('[role=row]') as HTMLElement)
    expect(rowOf('CREDIT_ID').getAllByRole('gridcell')[4]).toHaveTextContent(
      'name-based hint (identifier, not an amount)'
    )
    expect(rowOf('CREDIT_ID').getAllByRole('gridcell')[4]).not.toHaveTextContent(/monetary field/)
    expect(rowOf('CRED_AMT').getAllByRole('gridcell')[4]).toHaveTextContent('monetary field')
  })
})

describe('validation warnings', () => {
  it('shows no warnings region for clean files', () => {
    render(<SchemaInspector files={sample} />)
    expect(screen.queryByText('Validation warnings')).not.toBeInTheDocument()
  })

  it('shows the parser warning for an unsupported F field and does not treat it as monetary', async () => {
    const file = await parseWithWarnings(DBFTestHelper.createInvalidFieldTypeDBF(), 'float.dbf')
    expect(file.warnings.length).toBeGreaterThan(0)
    render(<SchemaInspector files={[file]} />)

    const region = screen.getByRole('region', { name: 'Validation warnings for float.dbf' })
    expect(region).toHaveTextContent("Unsupported field type: 'F'")
    expect(region).toBeVisible()

    const grid = screen.getByRole('grid')
    const amountRow = within(grid)
      .getByRole('gridcell', { name: 'AMOUNT' })
      .closest('[role=row]') as HTMLElement
    const indicators = within(amountRow).getAllByRole('gridcell')[4]
    expect(indicators).toHaveTextContent('unsupported type (skipped)')
    expect(indicators).not.toHaveTextContent('monetary field')
    expect(indicators).not.toHaveTextContent('floating-point candidate')
  })

  it('shows warnings for the selected file only', async () => {
    const file = await parseWithWarnings(DBFTestHelper.createInvalidFieldTypeDBF(), 'float.dbf')
    render(<SchemaInspector files={[file, simple]} />)
    expect(screen.getByRole('region', { name: 'Validation warnings for float.dbf' })).toBeVisible()
    fireEvent.change(screen.getByLabelText('Select file to inspect'), {
      target: { value: 'simple.dbf' }
    })
    expect(screen.queryByText('Validation warnings')).not.toBeInTheDocument()
  })

  it('surfaces the warning end-to-end after a manual upload', async () => {
    render(<App />)
    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: {
        files: [DBFTestHelper.bufferToFile(DBFTestHelper.createInvalidFieldTypeDBF(), 'f.dbf')]
      }
    })
    const region = await screen.findByRole('region', { name: 'Validation warnings for f.dbf' })
    expect(region).toHaveTextContent("Unsupported field type: 'F'")
  })
})

describe('project status', () => {
  it('marks Task 1.5 as pending browser acceptance and later work as not started', () => {
    render(<App />)
    expect(
      screen.getByText(
        /Task 1\.5: Schema Inspector implemented; pending independent browser acceptance/
      )
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Not started: mapping, reconciliation, approval, migration and IndexedDB/)
    ).toBeInTheDocument()
    expect(
      screen.queryByText(
        /Task 1\.[345]: (File Upload and Validation UI|Synthetic Data Generation|Schema Inspector Component)$/
      )
    ).not.toBeInTheDocument()
  })
})

describe('state handoff in App', () => {
  it('feeds the inspector from the sample loader and keeps the 347 total', async () => {
    render(<App />)
    expect(screen.getByText(/Load the sample data or upload/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    expect(await screen.findByText(/Total records: 347/)).toBeInTheDocument()
    expect(await screen.findByRole('list', { name: 'Inferred relationships' })).toBeInTheDocument()
    expect(screen.getByLabelText('Select file to inspect')).toHaveValue('products.dbf')
    expect(screen.getByText(/5 files loaded in browser memory/)).toBeInTheDocument()
  })

  it('feeds the inspector from a manual upload and reaches the single-file state', async () => {
    render(<App />)
    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [DBFTestHelper.bufferToFile(DBFTestHelper.createSimpleDBF(), 'manual.dbf')] }
    })
    expect(await screen.findByRole('grid', { name: 'Fields of manual.dbf' })).toBeInTheDocument()
    expect(screen.getByText(/requires loading additional files/)).toBeInTheDocument()
  })

  it('combines sample and manual files and replaces a re-uploaded name', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/5 files loaded/)
    for (let i = 0; i < 2; i++) {
      fireEvent.change(screen.getByLabelText('Choose DBF file'), {
        target: {
          files: [DBFTestHelper.bufferToFile(DBFTestHelper.createSimpleDBF(), 'manual.dbf')]
        }
      })
      await screen.findByText(i === 0 ? /6 files loaded/ : /6 files loaded/)
    }
    expect(
      within(screen.getByLabelText('Select file to inspect')).getByRole('option', {
        name: 'manual.dbf'
      })
    ).toBeInTheDocument()
    expect(screen.getByText(/Total records: 347/)).toBeInTheDocument()
  })

  it('does not hand off malformed files and keeps existing ones', async () => {
    render(<App />)
    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [DBFTestHelper.bufferToFile(DBFTestHelper.createSimpleDBF(), 'good.dbf')] }
    })
    await screen.findByRole('grid', { name: 'Fields of good.dbf' })
    for (const buffer of [
      DBFTestHelper.createTruncatedDBF(),
      DBFTestHelper.createUnsupportedVersionDBF(),
      new Uint8Array([0x03]).buffer as ArrayBuffer
    ]) {
      fireEvent.change(screen.getByLabelText('Choose DBF file'), {
        target: { files: [DBFTestHelper.bufferToFile(buffer, 'bad.dbf')] }
      })
      expect(await screen.findByRole('alert')).toBeInTheDocument()
      expect(screen.getByText(/1 file loaded in browser memory/)).toBeInTheDocument()
      expect(screen.queryByRole('option', { name: 'bad.dbf' })).not.toBeInTheDocument()
    }
  })

  it('clears loaded files without touching storage or the network', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/5 files loaded/)
    fireEvent.click(screen.getByRole('button', { name: 'Clear loaded files' }))
    expect(screen.getByText(/Load the sample data or upload/)).toBeInTheDocument()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
    setItem.mockRestore()
  })

  it('still works standalone without handoff callbacks', async () => {
    render(
      <>
        <SampleDataLoader />
        <DBFUpload />
      </>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    expect(await screen.findByText(/Total records: 347/)).toBeInTheDocument()
  })
})
