import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Dispatch, KeyboardEvent, SetStateAction } from 'react'
import {
  NAME_VALIDATION_DEBOUNCE_MS,
  applyFieldEdit,
  buildEditedTable,
  createUserConfirmation,
  tableSignature,
  targetTypeLabel
} from '@/services/mappingEditor'
import { EMPTY_EDIT_STATE } from '@/services/mappingEditor'
import { AI_TIMEOUT_MS, requestAIMappings } from '@/services/aiRecommender'
import type { AIAttemptResult } from '@/services/aiRecommender'
import { generateTableMapping } from '@/services/mappingEngine'
import {
  DEFAULT_OLLAMA_MODEL,
  OLLAMA_ENDPOINT,
  createOllamaRecommender,
  isValidModelName
} from '@/services/ollamaRecommender'
import type {
  AIRecommender,
  ConfirmedMapping,
  EditedTable,
  TableEditState,
  TargetType
} from '@/types/mapping'
import type { ParsedFile } from '@/types/schema'

interface MappingEditorProps {
  files: ParsedFile[]
  /** Called when the user confirms a table's mapping. Memory only: nothing is stored or migrated. */
  onTableConfirmed?: (table: EditedTable) => void
  /**
   * Application-owned state (recommended). When provided, the application is the single source of
   * truth for every table's edits and confirmation, so they survive table switches and any remount
   * of this editor. Without these props the editor keeps its own local state (standalone use).
   */
  confirmations?: Map<ParsedFile, ConfirmedMapping>
  /** Called only when the user confirms a table, with the exact confirmed snapshot. */
  onConfirm?: (file: ParsedFile, confirmed: ConfirmedMapping) => void
  /** Called only when an edit or AI suggestion changes an already confirmed table. */
  onWithdraw?: (file: ParsedFile) => void
  editStates?: Map<ParsedFile, TableEditState>
  setEditStates?: Dispatch<SetStateAction<Map<ParsedFile, TableEditState>>>
  /** Builds the optional local AI recommender. Defaults to the localhost Ollama adapter. */
  createRecommender?: (model: string) => AIRecommender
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

function inferenceLine(result: AIAttemptResult | undefined, running: boolean): string {
  if (running) return 'Local inference: request in progress.'
  if (!result) return 'Local inference: not attempted.'
  if (result.modelResponded) {
    return `Local inference: verified this session (model ${result.model} responded).`
  }
  if (result.status === 'unavailable') {
    return 'Local inference: not verified. Model unavailable (Ollama not running or model not installed).'
  }
  return 'Local inference: not verified (no usable response).'
}

export default function MappingEditor({
  files,
  onTableConfirmed,
  confirmations,
  onConfirm,
  onWithdraw,
  editStates,
  setEditStates,
  createRecommender = model => createOllamaRecommender({ model })
}: MappingEditorProps) {
  const uid = useId()
  const [localStates, setLocalStates] = useState<Map<ParsedFile, TableEditState>>(new Map())
  const states = editStates ?? localStates
  const setStates = setEditStates ?? setLocalStates
  const [selectedName, setSelectedName] = useState('')
  const [explainOpen, setExplainOpen] = useState<string | null>(null)
  const [localConfirmed, setLocalConfirmed] = useState<Map<ParsedFile, string>>(new Map())
  // Signature of each table's confirmed mapping. Read from the application when it owns the state.
  const confirmedSignatureOf = (target: ParsedFile): string | undefined =>
    confirmations ? confirmations.get(target)?.signature : localConfirmed.get(target)
  const [aiModel, setAiModel] = useState(DEFAULT_OLLAMA_MODEL)
  const [aiRuns, setAiRuns] = useState<Map<ParsedFile, AIAttemptResult>>(new Map())
  const [aiRunning, setAiRunning] = useState(false)
  const [aiInputError, setAiInputError] = useState<string | null>(null)
  const aiBusy = useRef(false)

  // State is keyed by the ParsedFile object. A replaced file is a new object, so a previous
  // confirmation or edit never carries over to different content. Entries for files that are no
  // longer loaded are dropped on the next update.
  const file = files.find(f => f.fileName === selectedName) ?? files[0]
  const fileKey = file ? file.fileName.replace(/[^A-Za-z0-9_-]/g, '_') : ''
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

  // Withdraws only the given table's confirmation. Selecting another table never calls this.
  const withdrawConfirmation = (target: ParsedFile) => {
    if (confirmedSignatureOf(target) === undefined) return
    if (confirmations) {
      onWithdraw?.(target)
      return
    }
    setLocalConfirmed(prev => {
      const next = new Map(prev)
      next.delete(target)
      return next
    })
  }

  const update = (fn: (s: TableEditState) => TableEditState) => {
    // Any change to the mapping withdraws an existing confirmation for good. Editing back to the
    // original values does not silently restore it: the user must confirm again.
    const confirmedSignature = confirmedSignatureOf(file)
    if (
      confirmedSignature !== undefined &&
      tableSignature(buildEditedTable(file, fn(state))) !== confirmedSignature
    ) {
      withdrawConfirmation(file)
    }
    setStates(prev => {
      const next = new Map([...prev].filter(([f]) => files.includes(f)))
      return next.set(file, fn(prev.get(file) ?? EMPTY_EDIT_STATE))
    })
  }

  const signature = tableSignature(table)
  const isConfirmed = confirmedSignatureOf(file) === signature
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

  async function requestAI() {
    if (aiBusy.current) return // ignore rapid repeated clicks
    setAiInputError(null)
    if (!isValidModelName(aiModel)) {
      setAiInputError('Model name may contain only letters, digits and . _ : / -')
      return
    }
    aiBusy.current = true
    setAiRunning(true)
    const target = file
    try {
      // Deterministic proposal for this table; only descriptor metadata goes to the model.
      const deterministic = generateTableMapping(target, {
        denomination: table?.confirmation?.denomination ?? 'unconfirmed'
      }).mappings
      let result: AIAttemptResult
      try {
        result = await requestAIMappings(
          target.descriptors,
          deterministic,
          createRecommender(aiModel),
          aiModel
        )
      } catch {
        result = {
          status: 'error',
          model: aiModel,
          suggestions: [],
          accepted: [],
          rejected: [],
          modelResponded: false,
          message: 'The local AI request failed. The deterministic mapping is in use.'
        }
      }
      setAiRuns(prev => new Map(prev).set(target, result))
      if (result.status === 'ok') {
        withdrawConfirmation(target) // AI suggestions change the proposal: confirm again
        setStates(prev => {
          const next = new Map([...prev].filter(([f]) => files.includes(f)))
          const current = prev.get(target) ?? EMPTY_EDIT_STATE
          return next.set(target, {
            ...current,
            ai: { model: result.model, suggestions: result.suggestions }
          })
        })
      }
    } finally {
      aiBusy.current = false
      setAiRunning(false)
    }
  }

  function discardAI() {
    update(s => ({ ...s, ai: undefined }))
    setAiRuns(prev => {
      const next = new Map(prev)
      next.delete(file)
      return next
    })
  }

  function confirmMapping() {
    if (!table?.canProceed) return
    if (confirmations) {
      onConfirm?.(file, { file, table, signature })
    } else {
      setLocalConfirmed(prev =>
        new Map([...prev].filter(([f]) => files.includes(f))).set(file, signature)
      )
    }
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
          name="mapping-table"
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

      <div
        role="group"
        aria-labelledby={`${uid}-ai-title`}
        className="mt-4 rounded-md border border-slate-300 bg-white p-4"
      >
        <h3 id={`${uid}-ai-title`} className="font-semibold text-slate-900">
          Optional local AI suggestions
        </h3>
        <p className="mt-1 text-sm text-slate-700">
          Off by default and never run automatically. The app works fully without it. Nothing is
          sent unless you click the button.
        </p>
        <details className="mt-2 text-sm text-slate-700">
          <summary className="cursor-pointer font-medium">AI data minimization policy</summary>
          <ul className="mt-2 list-disc pl-5">
            <li>
              Only field names, DBF types, lengths and decimal counts are sent, to a model on{' '}
              <span className="font-mono">{OLLAMA_ENDPOINT}</span> (your own computer).
            </li>
            <li>
              Never sent: records, values, amounts, file names, file contents, row counts or the
              monetary denomination.
            </li>
            <li>
              Suggestions are validated. They cannot change the monetary denomination, minor-unit
              preservation, identifier fields or unsupported fields, and you still confirm every
              mapping.
            </li>
            <li>
              If the model is missing, slow ({AI_TIMEOUT_MS / 1000} s limit) or invalid, the
              deterministic mapping stays.
            </li>
          </ul>
        </details>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor={`${uid}-ai-model`} className="block text-sm font-medium text-slate-800">
              Local model name
            </label>
            <input
              id={`${uid}-ai-model`}
              name="ai-model"
              type="text"
              value={aiModel}
              onChange={e => setAiModel(e.currentTarget.value)}
              className="w-48 rounded border border-slate-300 px-2 py-1 font-mono text-sm"
            />
          </div>
          <button
            type="button"
            onClick={() => void requestAI()}
            disabled={aiRunning}
            aria-busy={aiRunning}
            className="rounded-md border border-blue-700 px-3 py-1 text-sm font-medium text-blue-800 hover:bg-blue-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {aiRunning ? 'Asking local model…' : 'Get AI suggestions'}
          </button>
          {table.aiApplied && (
            <button
              type="button"
              onClick={discardAI}
              className="rounded-md border border-slate-400 px-3 py-1 text-sm hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              Discard AI suggestions
            </button>
          )}
        </div>
        {aiInputError && (
          <p role="alert" className="mt-2 text-sm text-red-800">
            {aiInputError}
          </p>
        )}
        <div aria-live="polite" className="mt-3 space-y-1 text-sm text-slate-800">
          <p>AI integration: implemented (optional).</p>
          <p>{inferenceLine(aiRuns.get(file), aiRunning)}</p>
          {aiRuns.get(file) && (
            <p role="status">
              {aiRuns.get(file)!.status === 'ok'
                ? `AI-assisted suggestions applied to ${aiRuns.get(file)!.accepted.length} field(s); ${aiRuns.get(file)!.rejected.length} rejected by validation. Review and confirm as usual.`
                : aiRuns.get(file)!.message}
            </p>
          )}
          {aiRuns.get(file)?.rejected.map(r => (
            <p key={r.fieldName + r.reason} className="text-xs text-amber-900">
              Rejected {r.fieldName}: {r.reason}
            </p>
          ))}
        </div>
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
                    id={`${uid}-denom-${option}`}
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
              const key = `${uid}-${fileKey}-${legacy}`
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
                      id={`${key}-name`}
                      name={`${fileKey}.${legacy}.modernName`}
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
                      id={`${key}-type`}
                      name={`${fileKey}.${legacy}.targetType`}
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
                      id={`${key}-nullable`}
                      name={`${fileKey}.${legacy}.nullable`}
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
                      id={`${key}-note`}
                      name={`${fileKey}.${legacy}.transformationNote`}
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
                    {mapping.provenance === 'ai-assisted' && (
                      <p className="mt-1 text-xs text-slate-600">
                        model {mapping.aiModel}, confidence {mapping.aiConfidence}
                      </p>
                    )}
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
