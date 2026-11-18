import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import PreviewPanel from './PreviewPanel'
import App from '../App'
import { generateSyntheticDataset } from '@/services/syntheticData'
import { parseSampleFiles } from '@/test/fixtures/parsedSample'
import { DBFTestHelper } from '@/test/fixtures/dbfTestHelpers'
import { confirmFile, fd, makeFile } from '@/test/fixtures/previewFixtures'
import type { ConfirmedMapping } from '@/types/mapping'
import type { ParsedFile } from '@/types/schema'

let sample: ParsedFile[]
beforeAll(async () => {
  sample = await parseSampleFiles()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const bundled = (name: string): ParsedFile => ({
  ...sample.find(f => f.fileName === name)!,
  origin: 'bundled-synthetic'
})
const mapOf = (...entries: ConfirmedMapping[]) => new Map(entries.map(e => [e.file, e]))
const pane = (kind: 'source' | 'transformed') => screen.getByTestId(`${kind}-pane`)
const bodyRows = (kind: 'source' | 'transformed') => within(pane(kind)).getAllByRole('row').slice(1)

// Independent reference formatter for expected display text (test-side, string math only).
const money = (minor: number): string => {
  const s = String(Math.abs(minor)).padStart(3, '0')
  const whole = s.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${minor < 0 ? '-' : ''}$${whole}.${s.slice(-2)}`
}

describe('confirmed mapping gate', () => {
  it('shows an empty state without files', () => {
    render(<PreviewPanel files={[]} confirmations={new Map()} />)
    expect(screen.getByText(/Load files and confirm a mapping/)).toBeInTheDocument()
  })

  it('refuses to preview an unconfirmed mapping', () => {
    render(<PreviewPanel files={[bundled('products.dbf')]} confirmations={new Map()} />)
    expect(screen.getByRole('status')).toHaveTextContent(/No confirmed mapping for products\.dbf/)
    expect(screen.queryByTestId('source-pane')).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })

  it('previews exactly the confirmed mapping, with denomination and audit metadata', () => {
    const file = bundled('products.dbf')
    render(<PreviewPanel files={[file]} confirmations={mapOf(confirmFile(file))} />)
    const details = screen.getByLabelText('Confirmed mapping details')
    expect(details).toHaveTextContent('minor-units')
    expect(details).toHaveTextContent('synthetic-schema-match')
    expect(details).toHaveTextContent('bundled-synthetic')
    expect(details).toHaveTextContent('automatic (trusted bundle)')
  })

  it('uses the confirmed (edited) names rather than the default proposal', () => {
    const file = bundled('suppliers.dbf')
    const confirmed = confirmFile(file, 'minor-units', { CITY: { modernName: 'town' } })
    render(<PreviewPanel files={[file]} confirmations={mapOf(confirmed)} />)
    const headers = within(pane('transformed'))
      .getAllByRole('columnheader')
      .map(h => h.textContent)
    expect(headers.some(h => h?.startsWith('town'))).toBe(true)
    expect(headers.some(h => h?.startsWith('city'))).toBe(false)
  })

  it('shows user-confirmed audit data for an untrusted manual file', () => {
    const file = { ...bundled('products.dbf'), origin: 'manual-upload' as const }
    render(<PreviewPanel files={[file]} confirmations={mapOf(confirmFile(file))} />)
    const details = screen.getByLabelText('Confirmed mapping details')
    expect(details).toHaveTextContent('user-confirmed')
    expect(details).toHaveTextContent('manual-upload')
  })

  it('rejects a snapshot that is invalid or has an unconfirmed denomination', () => {
    const file = { ...bundled('purchases.dbf'), origin: 'manual-upload' as const }
    const confirmed = confirmFile(file)
    const stripped: ConfirmedMapping = {
      ...confirmed,
      table: { ...confirmed.table, confirmation: null, canProceed: true }
    }
    render(<PreviewPanel files={[file]} confirmations={mapOf(stripped)} />)
    expect(screen.queryByTestId('source-pane')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/No confirmed mapping/)

    const bad: ConfirmedMapping = { ...confirmed, table: { ...confirmed.table, canProceed: false } }
    render(<PreviewPanel files={[file]} confirmations={mapOf(bad)} />)
    expect(screen.getByRole('alert')).toHaveTextContent(/invalid/)
  })
})

describe('side-by-side display and money', () => {
  it('shows raw source values on the left and transformed values on the right', () => {
    const file = bundled('purchases.dbf')
    const dataset = generateSyntheticDataset()
    render(<PreviewPanel files={[file]} confirmations={mapOf(confirmFile(file))} />)
    expect(
      screen.getByRole('heading', { name: /Source records \(DBF, unchanged\)/ })
    ).toBeInTheDocument()
    const src = within(bodyRows('source')[0])
      .getAllByRole('cell')
      .map(c => c.textContent)
    const dst = within(bodyRows('transformed')[0])
      .getAllByRole('cell')
      .map(c => c.textContent)
    const first = dataset.purchases[0]
    expect(src).toContain(String(first.TOTAL_AMT))
    expect(src).toContain(String(first.PURCH_DATE))
    expect(dst).toContain(`${first.TOTAL_AMT} → ${money(first.TOTAL_AMT as number)}`)
    const date = String(first.PURCH_DATE)
    expect(dst).toContain(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`)
  })

  it('shows minor-unit amounts unchanged and formats them for display only', () => {
    const file = bundled('payments.dbf')
    const dataset = generateSyntheticDataset()
    render(<PreviewPanel files={[file]} confirmations={mapOf(confirmFile(file))} />)
    bodyRows('transformed')
      .slice(0, 10)
      .forEach((row, i) => {
        const amount = dataset.payments[i].PAY_AMT as number
        expect(within(row).getByText(`${amount} → ${money(amount)}`)).toBeInTheDocument()
        expect(within(bodyRows('source')[i]).getByText(String(amount))).toBeInTheDocument()
        // Never scaled: the raw integer appears before the arrow exactly as stored.
        expect(row.textContent).not.toContain(String(amount * 100))
      })
  })

  it('preserves negative amounts and exact major-unit conversion for a manual file', () => {
    const neg = makeFile(
      'neg.dbf',
      [fd('ID', 'C', 4), fd('PAY_AMT', 'N', 10)],
      [{ raw: { ID: 'a', PAY_AMT: '-1250' } }]
    )
    const { unmount } = render(
      <PreviewPanel files={[neg]} confirmations={mapOf(confirmFile(neg))} />
    )
    expect(screen.getByText('-1250 → -$12.50')).toBeInTheDocument()
    unmount()
    const major = makeFile(
      'maj.dbf',
      [fd('ID', 'C', 4), fd('PAY_AMT', 'N', 10, 2)],
      [{ raw: { ID: 'a', PAY_AMT: '1.15' } }]
    )
    render(
      <PreviewPanel files={[major]} confirmations={mapOf(confirmFile(major, 'major-units'))} />
    )
    expect(screen.getByText('115 → $1.15')).toBeInTheDocument()
  })
})

describe('pagination', () => {
  it('pages 120 records as 100 + 20 with boundary controls', () => {
    const file = bundled('payments.dbf')
    render(<PreviewPanel files={[file]} confirmations={mapOf(confirmFile(file))} />)
    expect(bodyRows('source')).toHaveLength(100)
    expect(bodyRows('transformed')).toHaveLength(100)
    expect(screen.getByText(/120 records\. Page 1 of 2\./)).toBeInTheDocument()
    const prev = screen.getByRole('button', { name: 'Previous page' })
    const next = screen.getByRole('button', { name: 'Next page' })
    expect(prev).toBeDisabled()
    expect(next).toBeEnabled()
    fireEvent.click(next)
    expect(bodyRows('source')).toHaveLength(20)
    expect(within(bodyRows('source')[0]).getAllByRole('rowheader')[0]).toHaveTextContent('101')
    expect(within(bodyRows('transformed')[19]).getAllByRole('rowheader')[0]).toHaveTextContent(
      '120'
    )
    expect(next).toBeDisabled()
    expect(prev).toBeEnabled()
    fireEvent.click(prev)
    expect(bodyRows('source')).toHaveLength(100)
    expect(screen.getByRole('navigation', { name: 'Preview pagination' })).toBeInTheDocument()
  })

  it('shows a single page for 60 records and 23 records', () => {
    const file = bundled('supplier_credits.dbf')
    render(<PreviewPanel files={[file]} confirmations={mapOf(confirmFile(file))} />)
    expect(bodyRows('source')).toHaveLength(23)
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled()
  })

  it('previews all five synthetic tables through the selector', () => {
    const files = [
      'products.dbf',
      'suppliers.dbf',
      'purchases.dbf',
      'payments.dbf',
      'supplier_credits.dbf'
    ].map(bundled)
    render(<PreviewPanel files={files} confirmations={mapOf(...files.map(f => confirmFile(f)))} />)
    const counts: Record<string, number> = {
      'products.dbf': 60,
      'suppliers.dbf': 24,
      'purchases.dbf': 100,
      'payments.dbf': 100,
      'supplier_credits.dbf': 23
    }
    for (const [name, rowsOnPage] of Object.entries(counts)) {
      fireEvent.change(screen.getByLabelText('Select table to preview'), {
        target: { value: name }
      })
      expect(bodyRows('source')).toHaveLength(rowsOnPage)
      expect(bodyRows('transformed')).toHaveLength(rowsOnPage)
    }
  })

  it('resets to page 1 when switching tables', () => {
    const files = [bundled('payments.dbf'), bundled('products.dbf')]
    render(<PreviewPanel files={files} confirmations={mapOf(...files.map(f => confirmFile(f)))} />)
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
    fireEvent.change(screen.getByLabelText('Select table to preview'), {
      target: { value: 'products.dbf' }
    })
    expect(screen.getByText(/60 records\. Page 1 of 1\./)).toBeInTheDocument()
  })

  it('shows an empty-dataset message', () => {
    const empty = makeFile('empty.dbf', [fd('ID', 'C', 4)], [])
    render(<PreviewPanel files={[empty]} confirmations={mapOf(confirmFile(empty))} />)
    expect(screen.getByText('This file has no records to preview.')).toBeInTheDocument()
    expect(screen.getByText(/0 records\. Page 1 of 1\./)).toBeInTheDocument()
    expect(screen.queryByTestId('source-pane')).not.toBeInTheDocument()
  })
})

describe('synchronized scrolling', () => {
  it('mirrors vertical scroll between the panes in both directions', () => {
    const file = bundled('payments.dbf')
    render(<PreviewPanel files={[file]} confirmations={mapOf(confirmFile(file))} />)
    const source = pane('source')
    const transformed = pane('transformed')
    source.scrollTop = 240
    fireEvent.scroll(source)
    expect(transformed.scrollTop).toBe(240)
    transformed.scrollTop = 80
    fireEvent.scroll(transformed)
    expect(source.scrollTop).toBe(80)
  })

  it('exposes both panes as labelled scrollable regions', () => {
    const file = bundled('payments.dbf')
    render(<PreviewPanel files={[file]} confirmations={mapOf(confirmFile(file))} />)
    expect(screen.getByRole('region', { name: /Source records/ })).toBe(pane('source'))
    expect(screen.getByRole('region', { name: 'Transformed records' })).toBe(pane('transformed'))
  })
})

describe('null transformations', () => {
  const fields = [fd('ID', 'C', 8), fd('WHEN', 'D', 8), fd('QTY', 'N', 6)]
  const rows = [
    { raw: { ID: 'good', WHEN: '20260131', QTY: '5' } },
    { raw: { ID: 'baddate', WHEN: '20261345', QTY: '5' } },
    { raw: { ID: 'blank', WHEN: '', QTY: '' } },
    { raw: { ID: 'badqty', WHEN: '20260131', QTY: '5x' } },
    { raw: { ID: 'gone', WHEN: '20260131', QTY: '1' }, deleted: true }
  ]
  const file = makeFile('nulls.dbf', fields, rows)
  const renderIt = () =>
    render(<PreviewPanel files={[file]} confirmations={mapOf(confirmFile(file))} />)

  it('highlights affected rows, marks them in text, and annotates cells with alerts', () => {
    renderIt()
    const flagged = bodyRows('transformed').filter(r => r.getAttribute('data-null-row') === 'true')
    expect(flagged).toHaveLength(2)
    expect(bodyRows('source').filter(r => r.getAttribute('data-null-row') === 'true')).toHaveLength(
      2
    )
    flagged.forEach(row => expect(row).toHaveTextContent('(contains null)'))
    const alerts = within(pane('transformed')).getAllByRole('alert')
    expect(alerts).toHaveLength(2)
    expect(alerts[0]).toHaveAccessibleName(/Null result for when in row 2: Invalid date/)
    expect(alerts[1]).toHaveAccessibleName(/Null result for qty in row 4: Not a valid whole number/)
    // Blank source values are expected nulls and are not flagged.
    expect(bodyRows('transformed')[2]).not.toHaveAttribute('data-null-row')
    expect(screen.getByRole('note')).toHaveTextContent(
      /2 row\(s\) have a non-null source value that became null/
    )
  })

  it('does not rely on colour alone and uses high-contrast classes', () => {
    renderIt()
    const row = bodyRows('transformed')[1]
    expect(row).toHaveTextContent(/null/)
    expect(row.className).toMatch(/bg-amber-100/)
    expect(row.className).toMatch(/text-slate-900/)
    expect(row.className).toMatch(/border-l-red-700/)
  })

  it('filters to only null-transformation rows and updates the pagination', () => {
    renderIt()
    const filter = screen.getByRole('checkbox', {
      name: /Show only rows with null transformations \(2\)/
    })
    expect(bodyRows('source')).toHaveLength(4) // deleted record excluded
    expect(screen.getByText(/4 records\. Page 1 of 1\./)).toBeInTheDocument()
    fireEvent.click(filter)
    expect(bodyRows('source')).toHaveLength(2)
    expect(bodyRows('transformed')).toHaveLength(2)
    expect(
      screen.getByText(/2 records with null transformations\. Page 1 of 1\./)
    ).toBeInTheDocument()
    fireEvent.click(filter)
    expect(bodyRows('source')).toHaveLength(4)
  })

  it('reports deleted records and an empty filter result', () => {
    const clean = makeFile('clean.dbf', fields, [
      { raw: { ID: 'a', WHEN: '20260131', QTY: '1' } },
      { raw: { ID: 'b', WHEN: '20260101', QTY: '2' }, deleted: true }
    ])
    render(<PreviewPanel files={[clean]} confirmations={mapOf(confirmFile(clean))} />)
    expect(screen.getByText('1 deleted record(s) are not shown.')).toBeInTheDocument()
    expect(screen.getByText('No null transformations detected.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox'))
    expect(screen.getByText('No rows have null transformations.')).toBeInTheDocument()
  })

  it('handles memo stubs without flagging them', () => {
    const memo = makeFile(
      'memo.dbf',
      [fd('ID', 'C', 4), fd('NOTES', 'M', 10)],
      [{ raw: { ID: 'a', NOTES: '0000000007' } }]
    )
    render(<PreviewPanel files={[memo]} confirmations={mapOf(confirmFile(memo))} />)
    expect(within(pane('transformed')).queryByRole('alert')).not.toBeInTheDocument()
    expect(within(bodyRows('transformed')[0]).getByText('null')).toBeInTheDocument()
  })

  it('pages the filtered rows across the 100-row boundary', () => {
    const many = makeFile(
      'many.dbf',
      [fd('ID', 'C', 6), fd('QTY', 'N', 6)],
      Array.from({ length: 130 }, (_, i) => ({
        raw: { ID: `r${i}`, QTY: i % 1 === 0 ? 'bad' : '1' }
      }))
    )
    render(<PreviewPanel files={[many]} confirmations={mapOf(confirmFile(many))} />)
    expect(screen.getByText(/130 records\. Page 1 of 2\./)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox'))
    expect(
      screen.getByText(/130 records with null transformations\. Page 1 of 2\./)
    ).toBeInTheDocument()
    expect(bodyRows('source')).toHaveLength(100)
  })
})

describe('keyboard accessibility', () => {
  const setup = () => {
    const file = bundled('products.dbf')
    render(<PreviewPanel files={[file]} confirmations={mapOf(confirmFile(file))} />)
  }
  const stops = (kind: 'source' | 'transformed') =>
    bodyRows(kind).filter(r => r.getAttribute('tabindex') === '0')

  it('has exactly one tab stop per pane so Tab moves between panes', () => {
    setup()
    expect(stops('source')).toHaveLength(1)
    expect(stops('transformed')).toHaveLength(1)
    expect(bodyRows('source')[0]).toHaveAttribute('tabindex', '0')
    expect(bodyRows('source')[1]).toHaveAttribute('tabindex', '-1')
  })

  it('moves between rows with the arrow, Home and End keys, and stays within bounds', () => {
    setup()
    const rows = bodyRows('source')
    rows[0].focus()
    fireEvent.keyDown(rows[0], { key: 'ArrowUp' })
    expect(rows[0]).toHaveFocus()
    fireEvent.keyDown(rows[0], { key: 'ArrowDown' })
    expect(rows[1]).toHaveFocus()
    fireEvent.keyDown(rows[1], { key: 'ArrowDown' })
    expect(rows[2]).toHaveFocus()
    fireEvent.keyDown(rows[2], { key: 'ArrowUp' })
    expect(rows[1]).toHaveFocus()
    fireEvent.keyDown(rows[1], { key: 'End' })
    expect(rows[rows.length - 1]).toHaveFocus()
    fireEvent.keyDown(rows[rows.length - 1], { key: 'ArrowDown' })
    expect(rows[rows.length - 1]).toHaveFocus()
    fireEvent.keyDown(rows[rows.length - 1], { key: 'Home' })
    expect(rows[0]).toHaveFocus()
    expect(stops('source')).toHaveLength(1)
  })

  it('keeps the other pane aligned on the same row', () => {
    setup()
    const src = bodyRows('source')
    src[0].focus()
    fireEvent.keyDown(src[0], { key: 'ArrowDown' })
    fireEvent.keyDown(src[1], { key: 'ArrowDown' })
    expect(bodyRows('transformed')[2]).toHaveAttribute('tabindex', '0')
    const dst = bodyRows('transformed')
    dst[2].focus()
    fireEvent.keyDown(dst[2], { key: 'ArrowUp' })
    expect(dst[1]).toHaveFocus()
    expect(bodyRows('source')[1]).toHaveAttribute('tabindex', '0')
  })

  it('labels controls, headers and the keyboard help', () => {
    setup()
    expect(screen.getByLabelText('Select table to preview')).toBeInTheDocument()
    expect(screen.getByText(/Tab moves between the two panes/)).toBeInTheDocument()
    expect(within(pane('source')).getAllByRole('columnheader').length).toBeGreaterThan(1)
    expect(within(pane('source')).getByRole('table')).toBeInTheDocument()
  })
})

describe('App integration: handoff and invalidation', () => {
  const confirmBtn = () => screen.getByRole('button', { name: 'Confirm mapping' })
  const nameInput = (f: string) => screen.getByLabelText(`Modern name for ${f}`)

  it('does not preview until the mapping is confirmed, then shows the confirmed table', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    expect(screen.queryByTestId('source-pane')).not.toBeInTheDocument()
    expect(screen.getByText(/No confirmed mapping for products\.dbf/)).toBeInTheDocument()
    fireEvent.click(confirmBtn())
    expect(await screen.findByTestId('source-pane')).toBeInTheDocument()
    expect(screen.getByLabelText('Confirmed mapping details')).toHaveTextContent(
      'synthetic-schema-match'
    )
    expect(bodyRows('source')).toHaveLength(60)
    expect(screen.getByText(/Total records: 347/)).toBeInTheDocument()
  })

  it('withdraws the preview as soon as a confirmed mapping is edited, and does not restore it on revert', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    fireEvent.click(confirmBtn())
    await screen.findByTestId('source-pane')
    fireEvent.change(nameInput('PROD_NAME'), { target: { value: 'title' } })
    expect(screen.queryByTestId('source-pane')).not.toBeInTheDocument()
    expect(screen.getByText(/No confirmed mapping for products\.dbf/)).toBeInTheDocument()
    expect(screen.queryByText(/confirmed in memory/)).not.toBeInTheDocument()
    // Editing back to the original text must not silently re-confirm.
    fireEvent.change(nameInput('PROD_NAME'), { target: { value: 'prodName' } })
    expect(screen.queryByTestId('source-pane')).not.toBeInTheDocument()
    expect(confirmBtn()).toBeEnabled()
    fireEvent.click(confirmBtn())
    expect(await screen.findByTestId('source-pane')).toBeInTheDocument()
  })

  it('previews the edited names after re-confirmation', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    fireEvent.change(nameInput('PROD_NAME'), { target: { value: 'title' } })
    fireEvent.click(confirmBtn())
    await screen.findByTestId('source-pane')
    const headers = within(pane('transformed'))
      .getAllByRole('columnheader')
      .map(h => h.textContent ?? '')
    expect(headers.some(h => h.startsWith('title'))).toBe(true)
  })

  it('keeps manual impersonating files blocked until the denomination is confirmed, then previews', async () => {
    render(<App />)
    const bytes = (await import('@/services/syntheticData'))
      .generateSyntheticDBFFiles()
      .find(f => f.fileName === 'payments.dbf')!
    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [new File([bytes.bytes as BlobPart], 'payments.dbf')] }
    })
    await screen.findByText(/Manual upload \(untrusted/)
    expect(confirmBtn()).toBeDisabled()
    expect(screen.queryByTestId('source-pane')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: /Minor units/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm denomination' }))
    fireEvent.click(confirmBtn())
    await screen.findByTestId('source-pane')
    const details = screen.getByLabelText('Confirmed mapping details')
    expect(details).toHaveTextContent('user-confirmed')
    expect(details).toHaveTextContent('manual-upload')
    expect(bodyRows('source')).toHaveLength(100)
  })

  it('previews a manual non-synthetic file with exact major-unit conversion', async () => {
    render(<App />)
    fireEvent.change(screen.getByLabelText('Choose DBF file'), {
      target: { files: [DBFTestHelper.bufferToFile(DBFTestHelper.createSimpleDBF(), 'simple.dbf')] }
    })
    await screen.findByText(/Manual upload \(untrusted/)
    fireEvent.click(screen.getByRole('radio', { name: /Major units/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm denomination' }))
    fireEvent.click(confirmBtn())
    await screen.findByTestId('source-pane')
    expect(screen.getByText('125000 → $1,250.00')).toBeInTheDocument()
    expect(screen.getByText('75050 → $750.50')).toBeInTheDocument()
  })

  it('renders a 120-record preview within the 3 second budget after confirmation', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    fireEvent.change(screen.getByLabelText('Select table to map'), {
      target: { value: 'payments.dbf' }
    })
    const start = performance.now()
    fireEvent.click(confirmBtn())
    await screen.findByTestId('source-pane')
    fireEvent.change(screen.getByLabelText('Select table to preview'), {
      target: { value: 'payments.dbf' }
    })
    expect(bodyRows('transformed')).toHaveLength(100)
    expect(performance.now() - start).toBeLessThan(3000)
  })

  it('performs no storage writes or network calls through load, confirm, preview and edit', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const idbOpen = vi.fn()
    vi.stubGlobal('indexedDB', { open: idbOpen })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Load Sample Data' }))
    await screen.findByText(/Confirmed automatically/)
    fireEvent.click(confirmBtn())
    await screen.findByTestId('source-pane')
    fireEvent.click(
      screen.getByRole('checkbox', { name: /Show only rows with null transformations/ })
    )
    fireEvent.change(nameInput('PROD_NAME'), { target: { value: 'title' } })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
    expect(idbOpen).not.toHaveBeenCalled()
    setItem.mockRestore()
  })
})
