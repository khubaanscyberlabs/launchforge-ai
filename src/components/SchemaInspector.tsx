import { useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { analyzeSchema, tableNameFromFile } from '@/services/schemaInspector'
import type { ParsedFile, Relationship } from '@/types/schema'

interface SchemaInspectorProps {
  files: ParsedFile[]
  onClear?: () => void
}

const COLUMNS = ['Field', 'Type', 'Length', 'Decimals', 'Indicators'] as const

const BOX_W = 190
const BOX_H = 56
const GAP_X = 70
const GAP_Y = 90
const PER_ROW = 3

function layout(files: ParsedFile[]) {
  return files.map((file, i) => ({
    file,
    table: tableNameFromFile(file.fileName),
    x: 20 + (i % PER_ROW) * (BOX_W + GAP_X),
    y: 20 + Math.floor(i / PER_ROW) * (BOX_H + GAP_Y)
  }))
}

function edgeEnd(
  from: { cx: number; cy: number },
  to: { cx: number; cy: number }
): { x: number; y: number } {
  const dx = from.cx - to.cx
  const dy = from.cy - to.cy
  const tx = dx === 0 ? Infinity : BOX_W / 2 / Math.abs(dx)
  const ty = dy === 0 ? Infinity : BOX_H / 2 / Math.abs(dy)
  const t = Math.min(tx, ty)
  return { x: to.cx + dx * t, y: to.cy + dy * t }
}

function relationshipLabel(r: Relationship): string {
  return `${tableNameFromFile(r.sourceFile)}.${r.sourceField} → ${tableNameFromFile(r.targetFile)}.${r.targetField}`
}

export default function SchemaInspector({ files, onClear }: SchemaInspectorProps) {
  const uid = useId()
  const [selected, setSelected] = useState<string>('')
  const [active, setActive] = useState({ row: 0, col: 0 })
  const cellRefs = useRef<Map<string, HTMLElement>>(new Map())

  const analysis = useMemo(() => analyzeSchema(files), [files])
  const current = analysis.files.find(f => f.metadata.fileName === selected) ?? analysis.files[0]

  if (!current) {
    return (
      <section
        aria-labelledby={`${uid}-title`}
        className="mb-10 rounded-xl border border-slate-200 bg-slate-50 p-5 md:p-7"
      >
        <h2 id={`${uid}-title`} className="mb-2 text-2xl font-semibold text-slate-900">
          Schema Inspector
        </h2>
        <p className="text-sm text-slate-600">
          Load the sample data or upload a valid DBF file to inspect its schema.
        </p>
      </section>
    )
  }

  const { metadata, fields } = current
  const rowCount = fields.length + 1 // header row + body rows
  const colCount = COLUMNS.length
  const hasFloating = fields.some(f => f.floatingPointCandidate)
  const boxes = layout(files)
  const byFile = new Map(boxes.map(b => [b.file.fileName, b]))
  const svgW =
    20 * 2 + Math.min(files.length, PER_ROW) * BOX_W + (Math.min(files.length, PER_ROW) - 1) * GAP_X
  const svgH =
    20 * 2 +
    Math.ceil(files.length / PER_ROW) * BOX_H +
    (Math.ceil(files.length / PER_ROW) - 1) * GAP_Y

  const diagramLabel =
    `Schema diagram with ${files.length} ${files.length === 1 ? 'table' : 'tables'}: ` +
    files.map(f => tableNameFromFile(f.fileName)).join(', ') +
    '. ' +
    (analysis.relationships.length === 0
      ? 'No relationships inferred.'
      : `${analysis.relationships.length} inferred relationships: ` +
        analysis.relationships.map(relationshipLabel).join('; ') +
        '.')

  function focusCell(row: number, col: number) {
    setActive({ row, col })
    cellRefs.current.get(`${row}:${col}`)?.focus()
  }

  function onGridKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const { row, col } = active
    const moves: Record<string, [number, number]> = {
      ArrowDown: [Math.min(row + 1, rowCount - 1), col],
      ArrowUp: [Math.max(row - 1, 0), col],
      ArrowRight: [row, Math.min(col + 1, colCount - 1)],
      ArrowLeft: [row, Math.max(col - 1, 0)],
      Home: event.ctrlKey ? [0, 0] : [row, 0],
      End: event.ctrlKey ? [rowCount - 1, colCount - 1] : [row, colCount - 1],
      PageDown: [Math.min(row + 5, rowCount - 1), col],
      PageUp: [Math.max(row - 5, 0), col]
    }
    const target = moves[event.key]
    if (!target) return
    event.preventDefault()
    focusCell(target[0], target[1])
  }

  function cellProps(row: number, col: number) {
    return {
      tabIndex: active.row === row && active.col === col ? 0 : -1,
      ref: (el: HTMLElement | null) => {
        if (el) cellRefs.current.set(`${row}:${col}`, el)
        else cellRefs.current.delete(`${row}:${col}`)
      },
      onFocus: () => setActive(a => (a.row === row && a.col === col ? a : { row, col }))
    }
  }

  return (
    <section
      aria-labelledby={`${uid}-title`}
      className="mb-10 rounded-xl border border-slate-200 bg-slate-50 p-5 md:p-7"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={`${uid}-title`} className="text-2xl font-semibold text-slate-900">
          Schema Inspector
        </h2>
        {onClear && (
          <button
            type="button"
            onClick={onClear}
            className="rounded-md border border-slate-400 px-3 py-1 text-sm text-slate-800 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            Clear loaded files
          </button>
        )}
      </div>

      <p className="mt-1 text-sm text-slate-600">
        {files.length} {files.length === 1 ? 'file' : 'files'} loaded in browser memory. Nothing is
        stored or uploaded. Relationships are name-based candidates, not confirmed keys.
      </p>

      <div className="mt-4">
        <label htmlFor={`${uid}-file`} className="mr-2 text-sm font-medium text-slate-800">
          Select file to inspect
        </label>
        <select
          id={`${uid}-file`}
          name="inspect-file"
          value={metadata.fileName}
          onChange={event => {
            setSelected(event.currentTarget.value)
            setActive({ row: 0, col: 0 })
          }}
          className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm"
        >
          {analysis.files.map(f => (
            <option key={f.metadata.fileName} value={f.metadata.fileName}>
              {f.metadata.fileName}
            </option>
          ))}
        </select>
      </div>

      <dl
        aria-label={`Metadata for ${metadata.fileName}`}
        className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5"
      >
        {[
          ['File name', metadata.fileName],
          ['DBF version', metadata.version],
          ['Last update', metadata.lastUpdate],
          ['Record count', String(metadata.recordCount)],
          ['Record size', `${metadata.recordSize} bytes`]
        ].map(([label, value]) => (
          <div key={label} className="rounded-md bg-white p-3">
            <dt className="text-xs text-slate-500">{label}</dt>
            <dd className="font-semibold text-slate-900">{value}</dd>
          </div>
        ))}
      </dl>

      <h3 className="mt-6 mb-2 font-semibold text-slate-800">
        Fields of {metadata.fileName} ({metadata.fieldCount})
      </h3>
      <p id={`${uid}-gridhelp`} className="mb-2 text-xs text-slate-500">
        Use arrow keys to move between cells, Home and End for row edges, Ctrl+Home and Ctrl+End for
        grid corners.
      </p>

      <div className="max-h-96 overflow-auto rounded-md border border-slate-200 bg-white">
        <div
          role="grid"
          aria-label={`Fields of ${metadata.fileName}`}
          aria-describedby={`${uid}-gridhelp`}
          aria-rowcount={rowCount}
          aria-colcount={colCount}
          onKeyDown={onGridKeyDown}
          className="min-w-[32rem] text-left text-sm"
        >
          <div
            role="row"
            aria-rowindex={1}
            className="grid grid-cols-[2fr_1fr_1fr_1fr_3fr] border-b border-slate-300 bg-slate-100"
          >
            {COLUMNS.map((name, col) => (
              <div
                key={name}
                role="columnheader"
                aria-colindex={col + 1}
                className="p-2 font-semibold"
                {...cellProps(0, col)}
              >
                {name}
              </div>
            ))}
          </div>
          {fields.map((field, i) => {
            const row = i + 1
            const values = [
              field.name,
              field.type,
              String(field.length),
              String(field.decimalCount)
            ]
            return (
              <div
                key={field.name}
                role="row"
                aria-rowindex={row + 1}
                className="grid grid-cols-[2fr_1fr_1fr_1fr_3fr] border-b border-slate-200"
              >
                {values.map((value, col) => (
                  <div
                    key={col}
                    role="gridcell"
                    aria-colindex={col + 1}
                    className={'p-2' + (col === 0 ? ' font-mono' : '')}
                    {...cellProps(row, col)}
                  >
                    {value}
                  </div>
                ))}
                <div
                  role="gridcell"
                  aria-colindex={5}
                  className="flex flex-wrap gap-1 p-2"
                  {...cellProps(row, 4)}
                >
                  {field.monetary && (
                    <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs text-emerald-900">
                      monetary field
                    </span>
                  )}
                  {field.floatingPointCandidate && (
                    <span className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-900">
                      floating-point candidate
                    </span>
                  )}
                  {field.monetaryNameHint && (
                    <span className="rounded bg-slate-200 px-2 py-0.5 text-xs text-slate-800">
                      name-based hint (identifier, not an amount)
                    </span>
                  )}
                  {field.unsupportedType && (
                    <span className="rounded bg-red-100 px-2 py-0.5 text-xs text-red-900">
                      unsupported type (skipped)
                    </span>
                  )}
                  {!field.monetary &&
                    !field.monetaryNameHint &&
                    !field.unsupportedType &&
                    !field.floatingPointCandidate && <span className="text-slate-500">None</span>}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {metadata.warnings.length > 0 && (
        <div
          role="region"
          aria-label={`Validation warnings for ${metadata.fileName}`}
          className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          <h4 className="font-semibold">Validation warnings</h4>
          <ul className="mt-1 list-disc pl-5">
            {metadata.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      {hasFloating && (
        <p
          role="note"
          className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
        >
          Recommendation: convert floating-point candidate fields to integer minor-unit values in
          the mapping step.
        </p>
      )}

      <h3 className="mt-6 mb-2 font-semibold text-slate-800">Schema diagram</h3>
      <div
        role="region"
        aria-label="Schema diagram (scrollable)"
        tabIndex={0}
        className="max-h-[28rem] overflow-auto rounded-md border border-slate-200 bg-white p-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
      >
        <svg
          role="img"
          aria-label={diagramLabel}
          width={svgW}
          height={svgH}
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="min-w-full"
        >
          <defs>
            <marker
              id={`${uid}-arrow`}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill="#1e3a8a" />
            </marker>
          </defs>
          {analysis.relationships.map((r, i) => {
            const a = byFile.get(r.sourceFile)
            const b = byFile.get(r.targetFile)
            if (!a || !b) return null
            const from = { cx: a.x + BOX_W / 2, cy: a.y + BOX_H / 2 }
            const to = { cx: b.x + BOX_W / 2, cy: b.y + BOX_H / 2 }
            const start = edgeEnd(to, from)
            const end = edgeEnd(from, to)
            return (
              <g key={i}>
                <line
                  x1={start.x}
                  y1={start.y}
                  x2={end.x}
                  y2={end.y}
                  stroke="#1e3a8a"
                  strokeWidth={1.5}
                  markerEnd={`url(#${uid}-arrow)`}
                />
                <text
                  x={(start.x + end.x) / 2}
                  y={(start.y + end.y) / 2 - 4 + (i % 3) * 11}
                  fontSize={10}
                  textAnchor="middle"
                  fill="#1e3a8a"
                  stroke="#fff"
                  strokeWidth={3}
                  paintOrder="stroke"
                >
                  {r.sourceField}
                </text>
              </g>
            )
          })}
          {boxes.map(b => (
            <g key={b.file.fileName}>
              <rect
                x={b.x}
                y={b.y}
                width={BOX_W}
                height={BOX_H}
                rx={6}
                fill="#f1f5f9"
                stroke="#334155"
              />
              <text
                x={b.x + BOX_W / 2}
                y={b.y + 24}
                textAnchor="middle"
                fontSize={13}
                fontWeight="bold"
                fill="#0f172a"
              >
                {b.table}
              </text>
              <text
                x={b.x + BOX_W / 2}
                y={b.y + 42}
                textAnchor="middle"
                fontSize={10}
                fill="#475569"
              >
                {b.file.descriptors.length} fields · {b.file.header.recordCount} records
              </text>
            </g>
          ))}
        </svg>
        {files.length < 2 && (
          <p role="note" className="mt-2 text-sm text-slate-700">
            Multi-file relationship inference requires loading additional files.
          </p>
        )}
      </div>

      {files.length >= 2 && (
        <div className="mt-4">
          <h3 className="mb-2 font-semibold text-slate-800">Inferred relationships</h3>
          {analysis.relationships.length === 0 ? (
            <p className="text-sm text-slate-700">
              No candidate relationships were inferred among the loaded files.
            </p>
          ) : (
            <ul
              aria-label="Inferred relationships"
              className="list-disc pl-5 text-sm text-slate-800"
            >
              {analysis.relationships.map(r => (
                <li key={`${r.sourceFile}:${r.sourceField}:${r.targetFile}`}>
                  <span className="font-mono">{relationshipLabel(r)}</span> (source field{' '}
                  {r.sourceField} references table {tableNameFromFile(r.targetFile)}, pattern{' '}
                  {r.pattern}, {r.confidence} confidence)
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}
