import { useEffect, useId, useMemo, useState } from 'react'
import type { KeyboardEvent } from 'react'
import {
  NAME_VALIDATION_DEBOUNCE_MS,
  applyFieldEdit,
  buildEditedTable,
  createUserConfirmation,
  tableSignature,
  targetTypeLabel
} from '@/services/mappingEditor'
import { EMPTY_EDIT_STATE } from '@/services/mappingEditor'
import type { EditedTable, TableEditState, TargetType } from '@/types/mapping'
import type { ParsedFile } from '@/types/schema'

interface MappingEditorProps {
  files: ParsedFile[]
  /** Called when the user confirms a table's mapping. Memory only: nothing is stored or migrated. */
  onTableConfirmed?: (table: EditedTable) => void
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(timer)
  }, [value, delayMs])
  return debounced
}

const DENOMINATION_TEXT = {
  'minor-units':
    'Integer minor units (for example 1250 means 12.50). Values are preserved unchanged.',
  'major-units':
    'Major units (for example 12.50). Values are converted to integer minor units by an exact decimal-string shift of 2 places, never floating-point.'
} as const

export default function MappingEditor({ files, onTableConfirmed }: MappingEditorProps) {
  const uid = useId()
  const [states, setStates] = useState<Map<ParsedFile, TableEditState>>(new Map())
  const [selectedName, setSelectedName] = useState('')
  const [explainOpen, setExplainOpen] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState<Map<ParsedFile, string>>(new Map())

  // State is keyed by the ParsedFile object. A replaced file is a new object, so a previous
  // confirmation or edit never carries over to different content. Entries for files that are no
  // longer loaded are dropped on the next update.
  const file = files.find(f => f.fileName === selectedName) ?? files[0]
  const state = (file && states.get(file)) || EMPTY_EDIT_STATE
  const debouncedState = useDebouncedValue(state, NAME_VALIDATION_DEBOUNCE_MS)

  // Gating and values use the live state. Only the displayed error text is debounced.
  const table = useMemo(() => (file ? buildEditedTable(file, state) : null), [file, state])
  const shownTable = useMemo(
    () => (file ? buildEditedTable(file, debouncedState) : null),
    [file, debouncedState]
  )

  if (!file || !table || !shownTable) {
    return (
      <section
        aria-labelledby={`${uid}-title`}
        className="mb-10 rounded-xl border border-slate-200 bg-slate-50 p-5 md:p-7"
      >
        <h2 id={`${uid}-title`} className="mb-2 text-2xl font-semibold text-slate-900">
          Mapping Editor
        </h2>
        <p className="text-sm text-slate-600">Load files to review and edit mapping proposals.</p>
      </section>
    )
  }

  const update = (fn: (s: TableEditState) => TableEditState) =>
    setStates(prev => {
      const next = new Map([...prev].filter(([f]) => files.includes(f)))
      return next.set(file, fn(prev.get(file) ?? EMPTY_EDIT_STATE))
    })

  const signature = tableSignature(table)
  const isConfirmed = confirmed.get(file) === signature
  const pending = state.pendingDenomination
  const debouncing = debouncedState !== state

  function confirmDenomination() {
    if (!pending) return
    update(s => ({
      ...s,
      confirmation: createUserConfirmation(file, pending),
      pendingDenomination: undefined
    }))
  }

  function confirmMapping() {
    if (!table?.canProceed) return
    setConfirmed(prev => new Map([...prev].filter(([f]) => files.includes(f))).set(file, signature))
    onTableConfirmed?.(table)
  }

  function onExplainKey(event: KeyboardEvent, legacyName: string) {
    if (event.key === 'Escape' && explainOpen === legacyName) {
      event.stopPropagation()
      setExplainOpen(null)
      document.getElementById(`${uid}-explain-btn-${legacyName}`)?.focus()
    }
  }

  const confirmation = table.confirmation
  const origin =
    file.origin === 'bundled-synthetic'
      ? 'Bundled synthetic sample (trusted Load Sample Data action)'
      : file.origin === 'manual-upload'
        ? 'Manual upload (untrusted: denomination must be confirmed)'
        : 'Unknown origin (untrusted: denomination must be confirmed)'

  return (
    <section
      aria-labelledby={`${uid}-title`}
      className="mb-10 rounded-xl border border-slate-200 bg-slate-50 p-5 md:p-7"
    >
      <h2 id={`${uid}-title`} className="text-2xl font-semibold text-slate-900">
        Mapping Editor
      </h2>
      <p className="mt-1 text-sm text-slate-600">
        Review and edit the deterministic mapping proposal. Edits stay in browser memory. Nothing is
        stored, migrated or sent anywhere.
      </p>

      <div className="mt-4">
        <label htmlFor={`${uid}-table`} className="mr-2 text-sm font-medium text-slate-800">
          Select table to map
        </label>
        <select
          id={`${uid}-table`}
          value={file.fileName}
          onChange={e => {
            setSelectedName(e.currentTarget.value)
            setExplainOpen(null)
          }}
          className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm"
        >
          {files.map(f => (
            <option key={f.fileName} value={f.fileName}>
              {f.fileName}
            </option>
          ))}
        </select>
        <p className="mt-2 text-sm text-slate-700">
          Source: <span className="font-medium">{origin}</span>
        </p>
      </div>

      {table.hasMonetaryFields && (
        <fieldset
          className="mt-4 rounded-md border border-slate-300 bg-white p-4"
          aria-describedby={`${uid}-denom-status`}
        >
          <legend className="px-1 font-semibold text-slate-900">Monetary denomination</legend>
          <p id={`${uid}-denom-status`} className="text-sm text-slate-800">
            {confirmation
              ? `Denomination: ${confirmation.denomination}. Source: ${confirmation.denominationSource}.`
              : 'Denomination: unconfirmed. Monetary conversion is blocked until you confirm.'}
          </p>
          {table.autoTrusted ? (
            <p className="mt-2 text-sm text-slate-700">
              Confirmed automatically because this table came from the bundled synthetic data action
              and matches its exact schema. {DENOMINATION_TEXT['minor-units']}
            </p>
          ) : (
            <div className="mt-3 space-y-2">
              <p className="text-sm text-slate-700">
                Choose what the stored monetary numbers mean. This is never guessed from names or
                values.
              </p>
              {(['minor-units', 'major-units'] as const).map(option => (
                <label key={option} className="flex items-start gap-2 text-sm text-slate-800">
                  <input
                    type="radio"
                    name={`${uid}-denom`}
                    value={option}
                    checked={(pending ?? confirmation?.denomination) === option}
                    onChange={() => update(s => ({ ...s, pendingDenomination: option }))}
                    className="mt-1"
                  />
                  <span>
                    <span className="font-medium">
                      {option === 'minor-units' ? 'Minor units' : 'Major units'}.
                    </span>{' '}
                    {DENOMINATION_TEXT[option]}
                  </span>
                </label>
              ))}
              <button
                type="button"
                onClick={confirmDenomination}
                disabled={!pending}
                className="rounded-md bg-blue-700 px-3 py-1 text-sm font-medium text-white hover:bg-blue-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-400"
              >
                Confirm denomination
              </button>
            </div>
          )}
          {confirmation && (
            <dl
              aria-label="Denomination audit record (memory only)"
              className="mt-3 grid grid-cols-2 gap-2 text-xs text-slate-700 sm:grid-cols-4"
            >
              <div>
                <dt className="text-slate-500">denominationSource</dt>
                <dd className="font-mono">{confirmation.denominationSource}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Denomination</dt>
                <dd className="font-mono">{confirmation.denomination}</dd>
              </div>
              <div>
                <dt className="text-slate-500">File origin</dt>
                <dd className="font-mono">{confirmation.fileOrigin}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Confirmed at</dt>
                <dd className="font-mono">
                  {confirmation.confirmedAt ?? 'automatic (trusted bundle)'}
                </dd>
              </div>
            </dl>
          )}
        </fieldset>
      )}

      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[56rem] border-collapse text-left text-sm">
          <caption className="sr-only">Mapping proposals for {file.fileName}</caption>
          <thead>
            <tr className="border-b border-slate-300">
              {[
                'Source field',
                'DBF type',
                'Modern name',
                'Target type',
                'Nullable',
                'Transformation note',
                'Provenance',
                'Explain'
              ].map(h => (
                <th key={h} scope="col" className="p-2">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.fields.map((field, i) => {
              const { mapping } = field
              const legacy = mapping.legacyField.name
              const shown = shownTable.fields[i]
              const nameErrors = shown.errors.name
              const noteErrors = shown.errors.note
              const unsupported = mapping.status === 'unsupported'
              const key = `${uid}-${legacy}`
              return (
                <tr key={legacy} className="border-b border-slate-200 align-top">
                  <th scope="row" className="p-2 font-mono font-medium">
                    {legacy}
                    {mapping.role === 'identifier' && (
                      <span className="ml-1 rounded bg-slate-200 px-1 text-xs font-sans">
                        identifier
                      </span>
                    )}
                    {mapping.role === 'monetary' && (
                      <span className="ml-1 rounded bg-emerald-100 px-1 text-xs font-sans text-emerald-900">
                        monetary
                      </span>
                    )}
                  </th>
                  <td className="p-2">{mapping.legacyField.type}</td>
                  <td className="p-2">
                    <input
                      type="text"
                      aria-label={`Modern name for ${legacy}`}
                      value={mapping.modernName}
                      aria-invalid={nameErrors.length > 0}
                      aria-describedby={nameErrors.length > 0 ? `${key}-name-err` : undefined}
                      onChange={e => {
                        const value = e.currentTarget.value
                        update(s => applyFieldEdit(s, legacy, { modernName: value }))
                      }}
                      className="w-40 rounded border border-slate-300 px-2 py-1 font-mono"
                    />
                    {nameErrors.length > 0 && (
                      <p id={`${key}-name-err`} role="alert" className="mt-1 text-xs text-red-800">
                        {nameErrors.join(' ')}
                      </p>
                    )}
                  </td>
                  <td className="p-2">
                    <select
                      aria-label={`Target type for ${legacy}`}
                      value={mapping.targetType}
                      disabled={field.allowedTypes.length <= 1}
                      onChange={e => {
                        const value = e.currentTarget.value as TargetType
                        update(s => applyFieldEdit(s, legacy, { targetType: value }))
                      }}
                      className="rounded border border-slate-300 bg-white px-1 py-1 disabled:bg-slate-100"
                    >
                      {field.allowedTypes.map(t => (
                        <option key={t} value={t}>
                          {targetTypeLabel(t)}
                        </option>
                      ))}
                    </select>
                    {field.allowedTypes.length <= 1 && (
                      <p className="mt-1 text-xs text-slate-600">
                        {unsupported ? 'Unsupported: excluded' : 'Locked for safety'}
                      </p>
                    )}
                  </td>
                  <td className="p-2">
                    <input
                      type="checkbox"
                      aria-label={`Nullable for ${legacy}`}
                      checked={mapping.nullable}
                      disabled={unsupported}
                      onChange={e => {
                        const value = e.currentTarget.checked
                        update(s => applyFieldEdit(s, legacy, { nullable: value }))
                      }}
                    />
                  </td>
                  <td className="p-2">
                    <textarea
                      aria-label={`Transformation note for ${legacy}`}
                      value={mapping.transformationNote}
                      rows={3}
                      aria-invalid={noteErrors.length > 0}
                      aria-describedby={noteErrors.length > 0 ? `${key}-note-err` : undefined}
                      onChange={e => {
                        const value = e.currentTarget.value
                        update(s => applyFieldEdit(s, legacy, { transformationNote: value }))
                      }}
                      className="w-64 rounded border border-slate-300 px-2 py-1"
                    />
                    {noteErrors.length > 0 && (
                      <p id={`${key}-note-err`} role="alert" className="mt-1 text-xs text-red-800">
                        {noteErrors.join(' ')}
                      </p>
                    )}
                    {mapping.monetary && (
                      <p className="mt-1 text-xs text-slate-600">
                        Denomination {mapping.monetary.denomination}, source{' '}
                        {mapping.monetary.denominationSource}, conversion{' '}
                        {mapping.monetary.conversion}. The note is documentation; the conversion
                        follows the confirmed denomination.
                      </p>
                    )}
                    {shown.errors.targetType.length > 0 && (
                      <p role="alert" className="mt-1 text-xs text-red-800">
                        {shown.errors.targetType.join(' ')}
                      </p>
                    )}
                  </td>
                  <td className="p-2">
                    <span className="rounded bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-900">
                      {mapping.provenance === 'ai-assisted' ? 'AI-assisted' : 'Deterministic'}
                    </span>
                    {field.editedKeys.length > 0 && (
                      <p className="mt-1 text-xs text-slate-600">edited by user</p>
                    )}
                  </td>
                  <td className="p-2" onKeyDown={e => onExplainKey(e, legacy)}>
                    <button
                      type="button"
                      id={`${uid}-explain-btn-${legacy}`}
                      aria-expanded={explainOpen === legacy}
                      aria-controls={`${key}-explain`}
                      onClick={() => setExplainOpen(explainOpen === legacy ? null : legacy)}
                      className="rounded border border-slate-400 px-2 py-1 text-xs hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                    >
                      Explain {legacy}
                    </button>
                    {explainOpen === legacy && (
                      <div
                        id={`${key}-explain`}
                        role="region"
                        aria-label={`Explanation for ${legacy}`}
                        className="mt-2 w-64 rounded border border-slate-300 bg-white p-2 text-xs text-slate-800"
                      >
                        {mapping.explanation}
                      </div>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="mt-4" aria-live="polite">
        {table.blockers.length > 0 ? (
          <div
            role="region"
            aria-label="Progression blockers"
            className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900"
          >
            <p className="font-semibold">Cannot confirm this mapping yet:</p>
            <ul className="mt-1 list-disc pl-5">
              {table.blockers.map(b => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </div>
        ) : isConfirmed ? (
          <p role="status" className="text-sm font-medium text-emerald-800">
            Mapping for {file.fileName} confirmed in memory. No data has been migrated or stored.
          </p>
        ) : (
          <p className="text-sm text-slate-700">All checks pass.</p>
        )}
        {debouncing && <p className="sr-only">Validating…</p>}
      </div>

      <button
        type="button"
        onClick={confirmMapping}
        disabled={!table.canProceed}
        className="mt-3 rounded-md bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-400"
      >
        Confirm mapping
      </button>
    </section>
  )
}
