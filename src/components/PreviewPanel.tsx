import { useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, UIEvent } from 'react'
import {
  PREVIEW_PAGE_SIZE,
  buildPreview,
  filterNullTransformations,
  paginate
} from '@/services/previewTransform'
import type { PreviewResult } from '@/services/previewTransform'
import type { ConfirmedMapping } from '@/types/mapping'
import type { ParsedFile } from '@/types/schema'

interface PreviewPanelProps {
  files: ParsedFile[]
  /** Exact confirmed mappings, keyed by the loaded file. Absent or null means not confirmed. */
  confirmations: Map<ParsedFile, ConfirmedMapping>
}

type Pane = 'source' | 'transformed'

export default function PreviewPanel({ files, confirmations }: PreviewPanelProps) {
  const uid = useId()
  const [selectedName, setSelectedName] = useState('')
  const [page, setPage] = useState(1)
  const [onlyNulls, setOnlyNulls] = useState(false)
  const [activeRow, setActiveRow] = useState(0)
  const sourceScroll = useRef<HTMLDivElement>(null)
  const transformedScroll = useRef<HTMLDivElement>(null)
  const rowRefs = useRef<Record<Pane, Map<number, HTMLTableRowElement>>>({
    source: new Map(),
    transformed: new Map()
  })

  // Until the user picks a table, follow the first confirmed one so confirming a mapping shows it.
  const file =
    files.find(f => f.fileName === selectedName) ??
    files.find(f => confirmations.has(f)) ??
    files[0]
  const confirmed = file ? confirmations.get(file) : undefined

  // Transform once per confirmed mapping. Only the visible page is rendered.
  const preview = useMemo<{ result: PreviewResult | null; error: string | null }>(() => {
    if (!confirmed) return { result: null, error: null }
    try {
      return { result: buildPreview(confirmed), error: null }
    } catch (e) {
      return { result: null, error: e instanceof Error ? e.message : 'Preview failed' }
    }
  }, [confirmed])

  const rows = useMemo(() => preview.result?.rows ?? [], [preview.result])
  const nullRows = useMemo(() => filterNullTransformations(rows), [rows])
  const visible = onlyNulls ? nullRows : rows
  const paged = paginate(visible, page, PREVIEW_PAGE_SIZE)

  if (!file) {
    return (
      <section
        aria-labelledby={`${uid}-title`}
        className="mb-10 rounded-xl border border-slate-200 bg-slate-50 p-5 md:p-7"
      >
        <h2 id={`${uid}-title`} className="mb-2 text-2xl font-semibold text-slate-900">
          Transformation Preview
        </h2>
        <p className="text-sm text-slate-600">
          Load files and confirm a mapping to preview the transformation.
        </p>
      </section>
    )
  }

  function resetView() {
    setPage(1)
    setActiveRow(0)
  }

  function syncScroll(from: Pane, event: UIEvent<HTMLDivElement>) {
    const other = from === 'source' ? transformedScroll.current : sourceScroll.current
    const top = event.currentTarget.scrollTop
    if (other && other.scrollTop !== top) other.scrollTop = top
  }

  function onRowKeyDown(pane: Pane, index: number, event: KeyboardEvent<HTMLTableRowElement>) {
    const last = paged.records.length - 1
    const targets: Record<string, number> = {
      ArrowDown: Math.min(index + 1, last),
      ArrowUp: Math.max(index - 1, 0),
      Home: 0,
      End: last
    }
    const next = targets[event.key]
    if (next === undefined) return
    event.preventDefault()
    setActiveRow(next)
    rowRefs.current[pane].get(next)?.focus()
  }

  const sourceFields = confirmed?.table.fields.map(f => f.mapping.legacyField.name) ?? []
  const targetFields = confirmed?.table.fields.map(f => f.mapping) ?? []
  const confirmation = confirmed?.table.confirmation

  const renderPane = (pane: Pane) => {
    const isSource = pane === 'source'
    return (
      <div className="min-w-0">
        <h3 id={`${uid}-${pane}-h`} className="mb-1 font-semibold text-slate-800">
          {isSource ? 'Source records (DBF, unchanged)' : 'Transformed records'}
        </h3>
        <div
          ref={isSource ? sourceScroll : transformedScroll}
          onScroll={e => syncScroll(pane, e)}
          data-testid={`${pane}-pane`}
          role="region"
          aria-labelledby={`${uid}-${pane}-h`}
          className="h-96 overflow-auto rounded-md border border-slate-300 bg-white"
        >
          <table className="w-full min-w-max border-collapse text-left text-sm">
            <caption className="sr-only">
              {isSource ? 'Source records' : 'Transformed records'}, page {paged.currentPage} of{' '}
              {paged.totalPages}
            </caption>
            <thead className="sticky top-0 bg-slate-100">
              <tr>
                <th scope="col" className="p-2">
                  Row
                </th>
                {isSource
                  ? sourceFields.map(name => (
                      <th key={name} scope="col" className="p-2 font-mono">
                        {name}
                      </th>
                    ))
                  : targetFields.map(m => (
                      <th key={m.modernName} scope="col" className="p-2 font-mono">
                        {m.modernName}
                        <span className="block text-xs font-sans font-normal text-slate-600">
                          {m.targetType}
                        </span>
                      </th>
                    ))}
              </tr>
            </thead>
            <tbody>
              {paged.records.map((row, i) => (
                <tr
                  key={row.id}
                  ref={el => {
                    if (el) rowRefs.current[pane].set(i, el)
                    else rowRefs.current[pane].delete(i)
                  }}
                  tabIndex={activeRow === i ? 0 : -1}
                  onFocus={() => setActiveRow(i)}
                  onKeyDown={e => onRowKeyDown(pane, i, e)}
                  data-row-id={row.id}
                  data-null-row={row.hasNullTransformation ? 'true' : undefined}
                  className={
                    'h-10 border-b border-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-700 ' +
                    (row.hasNullTransformation
                      ? 'border-l-4 border-l-red-700 bg-amber-100 text-slate-900'
                      : 'text-slate-900')
                  }
                >
                  <th scope="row" className="p-2 font-normal">
                    {row.id + 1}
                    {row.hasNullTransformation && (
                      <span className="ml-1 font-semibold text-red-800">
                        {isSource ? '(null result)' : '(contains null)'}
                      </span>
                    )}
                  </th>
                  {isSource
                    ? sourceFields.map(name => (
                        <td key={name} className="max-w-[16rem] truncate p-2 font-mono">
                          {row.sourceValues[name] === '' ? '(blank)' : row.sourceValues[name]}
                        </td>
                      ))
                    : targetFields.map(m => {
                        const cell = row.transformedValues[m.modernName]
                        return (
                          <td key={m.modernName} className="max-w-[16rem] truncate p-2 font-mono">
                            {cell.nullFromValue ? (
                              <span
                                role="alert"
                                className="font-semibold text-red-800"
                                aria-label={`Null result for ${m.modernName} in row ${row.id + 1}: ${cell.error ?? 'value could not be transformed'}`}
                              >
                                {cell.display}
                              </span>
                            ) : (
                              cell.display
                            )}
                          </td>
                        )
                      })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    )
  }

  return (
    <section
      aria-labelledby={`${uid}-title`}
      className="mb-10 rounded-xl border border-slate-200 bg-slate-50 p-5 md:p-7"
    >
      <h2 id={`${uid}-title`} className="text-2xl font-semibold text-slate-900">
        Transformation Preview
      </h2>
      <p className="mt-1 text-sm text-slate-600">
        Read-only preview of the confirmed mapping, held in browser memory. Nothing is stored,
        approved or migrated. Amount formatting is display only: the bundled synthetic dataset shows
        its fictional USD symbol (1250 → $12.50); other files show 1250 → 12.50 because their
        currency is unverified.
      </p>

      <div className="mt-4">
        <label htmlFor={`${uid}-table`} className="mr-2 text-sm font-medium text-slate-800">
          Select table to preview
        </label>
        <select
          id={`${uid}-table`}
          name="preview-table"
          value={file.fileName}
          onChange={e => {
            setSelectedName(e.currentTarget.value)
            resetView()
          }}
          className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm"
        >
          {files.map(f => (
            <option key={f.fileName} value={f.fileName}>
              {f.fileName}
              {confirmations.has(f) ? ' (confirmed)' : ''}
            </option>
          ))}
        </select>
      </div>

      {!confirmed || (!confirmation && confirmed.table.hasMonetaryFields) ? (
        <p
          role="status"
          className="mt-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          No confirmed mapping for {file.fileName}. Confirm a valid mapping in the Mapping Editor
          first. Mappings that are invalid, contain unsupported fields, have an unconfirmed monetary
          denomination, or were edited after confirmation cannot be previewed.
        </p>
      ) : preview.error ? (
        <p
          role="alert"
          className="mt-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900"
        >
          {preview.error}
        </p>
      ) : (
        <>
          <dl
            aria-label="Confirmed mapping details"
            className="mt-4 grid grid-cols-2 gap-2 text-xs text-slate-800 sm:grid-cols-4"
          >
            <div>
              <dt className="text-slate-600">Denomination</dt>
              <dd className="font-mono">{confirmation?.denomination ?? 'not applicable'}</dd>
            </div>
            <div>
              <dt className="text-slate-600">denominationSource</dt>
              <dd className="font-mono">{confirmation?.denominationSource ?? 'not applicable'}</dd>
            </div>
            <div>
              <dt className="text-slate-600">File origin</dt>
              <dd className="font-mono">{confirmation?.fileOrigin ?? file.origin ?? 'unknown'}</dd>
            </div>
            <div>
              <dt className="text-slate-600">Confirmed at</dt>
              <dd className="font-mono">
                {confirmation
                  ? (confirmation.confirmedAt ?? 'automatic (trusted bundle)')
                  : 'not applicable'}
              </dd>
            </div>
          </dl>

          <div className="mt-4 flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm text-slate-900">
              <input
                id={`${uid}-only-nulls`}
                name="only-null-rows"
                type="checkbox"
                checked={onlyNulls}
                aria-controls={`${uid}-panes`}
                onChange={e => {
                  setOnlyNulls(e.currentTarget.checked)
                  resetView()
                }}
              />
              Show only rows with null transformations ({nullRows.length})
            </label>
            <p role="status" className="text-sm text-slate-800">
              {paged.totalRecords} {paged.totalRecords === 1 ? 'record' : 'records'}
              {onlyNulls ? ' with null transformations' : ''}. Page {paged.currentPage} of{' '}
              {paged.totalPages}.
            </p>
          </div>

          {preview.result && preview.result.deletedExcluded > 0 && (
            <p className="mt-2 text-sm text-slate-700">
              {preview.result.deletedExcluded} deleted record(s) are not shown.
            </p>
          )}
          {nullRows.length > 0 ? (
            <p role="note" className="mt-2 text-sm font-medium text-red-900">
              {nullRows.length} row(s) have a non-null source value that became null. They are
              highlighted and marked in text.
            </p>
          ) : (
            <p className="mt-2 text-sm text-slate-700">No null transformations detected.</p>
          )}

          <nav aria-label="Preview pagination" className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setPage(paged.currentPage - 1)
                setActiveRow(0)
              }}
              disabled={paged.currentPage <= 1}
              className="rounded border border-slate-400 px-3 py-1 text-sm hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-700 disabled:opacity-50"
            >
              Previous page
            </button>
            <span className="text-sm text-slate-800">
              Page {paged.currentPage} of {paged.totalPages}
            </span>
            <button
              type="button"
              onClick={() => {
                setPage(paged.currentPage + 1)
                setActiveRow(0)
              }}
              disabled={paged.currentPage >= paged.totalPages}
              className="rounded border border-slate-400 px-3 py-1 text-sm hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-700 disabled:opacity-50"
            >
              Next page
            </button>
          </nav>

          {paged.totalRecords === 0 ? (
            <p className="mt-3 text-sm text-slate-700">
              {onlyNulls
                ? 'No rows have null transformations.'
                : 'This file has no records to preview.'}
            </p>
          ) : (
            <div id={`${uid}-panes`} className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-2">
              {renderPane('source')}
              {renderPane('transformed')}
            </div>
          )}
          <p className="mt-2 text-xs text-slate-600">
            Keyboard: Tab moves between the two panes. Arrow Up and Down move between rows, Home and
            End jump to the first and last row on the page. Scrolling one pane scrolls the other.
          </p>
        </>
      )}
    </section>
  )
}
