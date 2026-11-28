import { useId, useState } from 'react'
import { RECON_TABLES, generateReconciliationReport, reconcile } from '@/services/reconciliation'
import type { ReconciliationInput } from '@/services/reconciliation'
import { formatMinorUnits } from '@/services/previewTransform'
import type { CurrencyConfig } from '@/services/previewTransform'
import { resolveCurrencyIdentity } from '@/services/reconciliation'
import type { ConfirmedMapping } from '@/types/mapping'
import type { ParsedFile } from '@/types/schema'
import type { ReconStatus, ReconTable, ReconciliationResult } from '@/types/reconciliation'
import type { ReconciliationRun } from '@/types/approval'
import { isRunCurrent } from '@/services/approvalGate'
import { WORKFLOW_STAGE_TEXT } from '@/services/commitWorkflow'
import type { WorkflowStage } from '@/services/commitWorkflow'

interface ReconciliationDashboardProps {
  files: ParsedFile[]
  /** Exact confirmed mappings, already withdrawn by the app when edited or replaced. */
  confirmations: Map<ParsedFile, ConfirmedMapping>
  /**
   * Application-owned run state (recommended). When onRunCompleted is provided, the application
   * owns the run and review acknowledgment, so they survive remounts and drive the approval gate.
   * Without it the dashboard keeps local state (standalone use).
   */
  run?: ReconciliationRun | null
  withdrawn?: boolean
  onRunCompleted?: (result: ReconciliationResult, snapshot: ReconciliationRun['snapshot']) => void
  onReviewChange?: (reviewed: boolean) => void
  /**
   * Later workflow stage (approval, commit) computed by the application. Only changes wording;
   * it never enables or disables review. Without it the wording covers review stages only.
   */
  stage?: WorkflowStage
}

const STATUS_TEXT: Record<ReconStatus, { label: string; explanation: string; classes: string }> = {
  passed: {
    label: 'Passed',
    explanation: 'All checks passed with no exceptions.',
    classes: 'border-emerald-700 bg-emerald-50 text-emerald-950'
  },
  'passed-with-warnings': {
    label: 'Passed with warnings',
    explanation: 'No errors were found, but warnings need your review.',
    classes: 'border-amber-700 bg-amber-50 text-amber-950'
  },
  failed: {
    label: 'Failed',
    explanation: 'Errors were found. Figures marked "Not computed" were not estimated.',
    classes: 'border-red-700 bg-red-50 text-red-950'
  },
  blocked: {
    label: 'Blocked',
    explanation:
      'Reconciliation could not run because required information is missing or unverified.',
    classes: 'border-slate-700 bg-slate-100 text-slate-950'
  }
}

const EXCEPTION_HELP: Record<string, string> = {
  NEGATIVE_BALANCE:
    'A negative balance is a credit surplus: payments and credits together exceed purchases for this supplier. Confirm the refund or overpayment is genuine.',
  PURCHASE_OVER_SETTLED:
    'Payments plus credits on this purchase exceed its total. This is the source of a supplier credit surplus.',
  DUPLICATE_ID: 'The same identifier appears more than once. All copies are excluded from totals.',
  MALFORMED_AMOUNT: 'The amount could not be read as an exact whole number. It was excluded.',
  MISSING_AMOUNT: 'A required amount is blank. It was excluded, not treated as zero.',
  NEGATIVE_AMOUNT: 'Negative amounts are not accepted. The record was excluded.',
  ORPHAN_SUPPLIER_REFERENCE: 'The supplier on this record does not exist in suppliers.dbf.',
  ORPHAN_PURCHASE_REFERENCE: 'The purchase on this record does not exist in purchases.dbf.',
  SUPPLIER_MISMATCH: 'The supplier differs from the supplier on the referenced purchase.',
  PURCHASE_AMOUNT_MISMATCH: 'Quantity multiplied by unit cost does not equal the purchase total.',
  SUM_OVERFLOW: 'A total exceeds the safe integer range and was not computed.',
  RECORD_COUNT_MISMATCH: 'The file header record count differs from the records read.',
  DELETED_RECORDS_EXCLUDED: 'Records flagged as deleted in the DBF file were left out.'
}

const SEVERITY_LABEL = { error: 'Error', warning: 'Warning', info: 'Info' } as const
const SEVERITY_MARK = { error: '✖', warning: '⚠', info: 'ℹ' } as const

const money = (value: number | null, currency: CurrencyConfig): string =>
  value === null ? 'Not computed' : `${value} minor units (${formatMinorUnits(value, currency)})`

function tableConfirmation(
  table: ReconTable,
  files: ParsedFile[],
  confirmations: Map<ParsedFile, ConfirmedMapping>
): { loaded: ParsedFile | undefined; confirmed: ConfirmedMapping | undefined } {
  const loaded = files.find(f => f.fileName.toLowerCase() === `${table}.dbf`)
  return { loaded, confirmed: loaded ? confirmations.get(loaded) : undefined }
}

export default function ReconciliationDashboard({
  files,
  confirmations,
  run: controlledRun,
  withdrawn: controlledWithdrawn,
  onRunCompleted,
  onReviewChange,
  stage: appStage
}: ReconciliationDashboardProps) {
  const uid = useId()
  const controlled = onRunCompleted !== undefined
  const [localRun, setLocalRun] = useState<ReconciliationRun | null>(null)
  const [localWithdrawn, setLocalWithdrawn] = useState(false)

  const states = RECON_TABLES.map(table => ({
    table,
    ...tableConfirmation(table, files, confirmations)
  }))
  const missing = states.filter(s => !s.confirmed)
  const eligible = missing.length === 0

  // A result is only valid for the exact confirmed snapshots it used. Any change (an edit, a
  // replaced file, a new denomination confirmation) withdraws it for good, including the review.
  const storedRun = controlled ? (controlledRun ?? null) : localRun
  const current = storedRun !== null && isRunCurrent(storedRun, files, confirmations)
  if (!controlled && localRun && !current) {
    setLocalRun(null)
    setLocalWithdrawn(true)
  }
  const run = current ? storedRun : null
  const withdrawn = controlled
    ? !!controlledWithdrawn || (storedRun !== null && !current)
    : localWithdrawn

  function runReconciliation() {
    if (!eligible) return
    const input: ReconciliationInput = {}
    const snapshot: ReconciliationRun['snapshot'] = {}
    for (const s of states) {
      const confirmed = s.confirmed as ConfirmedMapping
      input[s.table] = confirmed
      snapshot[s.table] = {
        file: confirmed.file,
        signature: confirmed.signature,
        mapping: confirmed
      }
    }
    const result = reconcile(input)
    if (controlled) {
      onRunCompleted?.(result, snapshot)
      return
    }
    setLocalRun({
      id: 0,
      completedAt: new Date().toISOString(),
      result,
      snapshot,
      reviewed: false
    })
    setLocalWithdrawn(false)
  }

  function setReviewed(checked: boolean) {
    if (controlled) onReviewChange?.(checked)
    else setLocalRun(prev => (prev ? { ...prev, reviewed: checked } : prev))
  }

  function downloadReport() {
    if (!run) return
    const report = generateReconciliationReport(run.result, new Date().toISOString())
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'reconciliation-report.json'
    link.click()
    URL.revokeObjectURL(url)
  }

  const result = run?.result
  const status = result ? STATUS_TEXT[result.status] : null
  const currency = resolveCurrencyIdentity(result?.tableAudits ?? [])
  const canReview = result?.status === 'passed' || result?.status === 'passed-with-warnings'
  const stage: WorkflowStage =
    appStage ?? (run?.reviewed && canReview ? 'review-acknowledged' : 'review-pending')
  const errors = result?.exceptions.filter(e => e.severity === 'error') ?? []
  const warnings = result?.exceptions.filter(e => e.severity === 'warning') ?? []

  return (
    <section
      aria-labelledby={`${uid}-title`}
      className="mb-10 rounded-xl border border-slate-200 bg-slate-50 p-5 md:p-7"
    >
      <h2 id={`${uid}-title`} className="text-2xl font-semibold text-slate-900">
        Reconciliation Dashboard
      </h2>
      <p className="mt-1 text-sm text-slate-700">
        Reconciles the five linked tables from their confirmed mappings, in browser memory. Nothing
        is stored, sent or migrated, and this dashboard never approves a migration.
      </p>

      <h3 className="mt-4 font-semibold text-slate-900">Required confirmed mappings</h3>
      <ul
        aria-label="Required confirmed mappings"
        className="mt-2 space-y-1 text-sm text-slate-900"
      >
        {states.map(s => {
          const c = s.confirmed
          const claim = c?.table.confirmation
          return (
            <li
              key={s.table}
              data-table={s.table}
              data-state={c ? 'confirmed' : s.loaded ? 'unconfirmed' : 'missing'}
            >
              <span aria-hidden="true">{c ? '✔' : '✖'} </span>
              <span className="font-mono">{s.table}.dbf</span>:{' '}
              {c
                ? `confirmed (origin ${c.file.origin ?? 'unknown'}, denomination ${claim?.denomination ?? 'not applicable'}, source ${claim?.denominationSource ?? 'not applicable'})`
                : s.loaded
                  ? 'loaded, mapping NOT confirmed'
                  : 'NOT loaded'}
            </li>
          )
        })}
      </ul>

      {!eligible && (
        <p
          id={`${uid}-why`}
          role="status"
          className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
        >
          Reconciliation is not available yet. Missing or unconfirmed:{' '}
          {missing.map(m => `${m.table}.dbf`).join(', ')}. Load each file and confirm its mapping in
          the Mapping Editor.
        </p>
      )}

      <button
        type="button"
        onClick={runReconciliation}
        disabled={!eligible}
        aria-describedby={eligible ? undefined : `${uid}-why`}
        className="mt-3 rounded-md bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-500"
      >
        Run reconciliation
      </button>

      {withdrawn && !result && (
        <p
          role="status"
          className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
        >
          The previous reconciliation result was withdrawn because a confirmed mapping, source file
          or denomination changed. Run reconciliation again.
        </p>
      )}

      {result && status && (
        <div className="mt-6" data-testid="reconciliation-result">
          <div
            role="status"
            data-status={result.status}
            className={`rounded-md border-l-8 p-4 ${status.classes}`}
          >
            <p className="text-lg font-bold">Reconciliation status: {status.label}</p>
            <p className="text-sm">{status.explanation}</p>
            <p className="mt-1 text-sm font-medium">
              {WORKFLOW_STAGE_TEXT[stage].reconciliationBanner}
            </p>
          </div>

          {result.status === 'blocked' && (
            <div
              role="region"
              aria-label="Reconciliation blockers"
              className="mt-3 rounded-md border border-slate-400 bg-white p-3 text-sm"
            >
              <p className="font-semibold">Blocked because:</p>
              <ul className="list-disc pl-5">
                {result.blockers.map(b => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </div>
          )}

          {result.aggregate && (
            <>
              <h3 className="mt-6 font-semibold text-slate-900">Totals</h3>
              <p data-currency-verified={currency.verified} className="mt-1 text-sm text-slate-800">
                {currency.verified
                  ? 'Currency: fictional USD demo ledger (bundled synthetic dataset).'
                  : 'Currency unverified: this data carries no trusted currency metadata, so no currency symbol is shown. Amounts are integer minor units.'}
              </p>
              <dl
                aria-label="Reconciliation totals"
                className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
              >
                {[
                  ['Total purchases', result.aggregate.totalPurchases],
                  ['Total payments', result.aggregate.totalPayments],
                  ['Total supplier credits', result.aggregate.totalCredits],
                  ['Outstanding balance', result.aggregate.outstandingBalance]
                ].map(([label, value]) => (
                  <div key={label as string} className="rounded-md bg-white p-3">
                    <dt className="text-xs text-slate-700">{label as string}</dt>
                    <dd className="font-semibold text-slate-900">
                      {money(value as number | null, currency.display)}
                    </dd>
                  </div>
                ))}
                <div className="rounded-md bg-white p-3">
                  <dt className="text-xs text-slate-700">Supplier accounts</dt>
                  <dd className="font-semibold text-slate-900">{result.suppliers.length}</dd>
                </div>
                <div className="rounded-md bg-white p-3">
                  <dt className="text-xs text-slate-700">Unattributed net amount</dt>
                  <dd className="font-semibold text-slate-900">
                    {money(result.aggregate.unattributedNet, currency.display)}
                  </dd>
                </div>
                <div className="rounded-md bg-white p-3">
                  <dt className="text-xs text-slate-700">Balance cross-check</dt>
                  <dd className="font-semibold text-slate-900">
                    {result.invariantHolds === null
                      ? 'Not checkable'
                      : result.invariantHolds
                        ? 'Supplier balances add up to the total'
                        : 'MISMATCH'}
                  </dd>
                </div>
                <div className="rounded-md bg-white p-3">
                  <dt className="text-xs text-slate-700">Figures complete</dt>
                  <dd className="font-semibold text-slate-900">
                    {result.aggregate.complete ? 'Yes' : 'No, some records were excluded'}
                  </dd>
                </div>
              </dl>
            </>
          )}

          <h3 className="mt-6 font-semibold text-slate-900">Record counts</h3>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[32rem] border-collapse text-left text-sm">
              <caption className="sr-only">Record counts per file</caption>
              <thead>
                <tr className="border-b border-slate-300">
                  {[
                    'File',
                    'Active records',
                    'Parsed',
                    'Declared in header',
                    'Deleted (excluded)'
                  ].map(h => (
                    <th key={h} scope="col" className="p-2">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.fileSummaries.map(f => (
                  <tr key={f.table} className="border-b border-slate-200">
                    <th scope="row" className="p-2 font-mono font-medium">
                      {f.fileName}
                    </th>
                    <td className="p-2">{f.activeRecords}</td>
                    <td className="p-2">{f.parsedRecords}</td>
                    <td className="p-2">{f.declaredRecords}</td>
                    <td className="p-2">{f.deletedExcluded}</td>
                  </tr>
                ))}
              </tbody>
              {result.fileSummaries.length > 0 && (
                <tfoot>
                  <tr>
                    <th scope="row" className="p-2">
                      Total active records
                    </th>
                    <td className="p-2 font-semibold">
                      {result.fileSummaries.reduce((n, f) => n + f.activeRecords, 0)}
                    </td>
                    <td colSpan={3} />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>

          {result.inventory && (
            <dl
              aria-label="Inventory totals"
              className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-2"
            >
              <div className="rounded-md bg-white p-3">
                <dt className="text-xs text-slate-700">Products</dt>
                <dd className="font-semibold">{result.inventory.productCount}</dd>
              </div>
              <div className="rounded-md bg-white p-3">
                <dt className="text-xs text-slate-700">Total quantity on hand</dt>
                <dd className="font-semibold">
                  {result.inventory.totalQuantityOnHand === null
                    ? 'Not computed'
                    : result.inventory.totalQuantityOnHand}
                </dd>
              </div>
            </dl>
          )}

          {result.settlement && (
            <dl
              aria-label="Settlement classifications"
              className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4"
            >
              {[
                ['Fully settled purchases', result.settlement.fullySettled],
                ['Partially settled purchases', result.settlement.partiallySettled],
                ['Unpaid purchases', result.settlement.unpaid],
                ['Over-settled purchases', result.settlement.overSettled]
              ].map(([label, value]) => (
                <div key={label as string} className="rounded-md bg-white p-3">
                  <dt className="text-xs text-slate-700">{label as string}</dt>
                  <dd className="font-semibold">{value as number}</dd>
                </div>
              ))}
            </dl>
          )}

          {result.suppliers.length > 0 && (
            <>
              <h3 className="mt-6 font-semibold text-slate-900">
                Supplier accounts ({result.suppliers.length})
              </h3>
              <div
                role="region"
                aria-label="Supplier balances (scrollable)"
                tabIndex={0}
                className="mt-2 max-h-[32rem] overflow-auto rounded-md border border-slate-300 bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                <table className="w-full min-w-[56rem] border-collapse text-left text-sm">
                  <caption className="sr-only">
                    Outstanding balance per supplier: purchases minus payments minus credits
                  </caption>
                  <thead className="sticky top-0 bg-slate-100">
                    <tr>
                      {[
                        'Supplier',
                        'Name',
                        'Purchases',
                        'Payments',
                        'Credits',
                        'Outstanding balance',
                        'Status'
                      ].map(h => (
                        <th key={h} scope="col" className="p-2">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.suppliers.map(s => (
                      <tr
                        key={s.supplierId}
                        data-supplier={s.supplierId}
                        data-negative={s.isNegative ? 'true' : undefined}
                        className={
                          'border-b border-slate-200 align-top ' +
                          (s.isNegative
                            ? 'border-l-4 border-l-red-700 bg-amber-100 text-slate-900'
                            : s.status === 'indeterminate'
                              ? 'bg-slate-100'
                              : '')
                        }
                      >
                        <th scope="row" className="p-2 font-mono font-medium">
                          {s.supplierId}
                        </th>
                        <td className="p-2">{s.supplierName}</td>
                        <td className="p-2">{s.totalPurchases ?? 'Not computed'}</td>
                        <td className="p-2">{s.totalPayments ?? 'Not computed'}</td>
                        <td className="p-2">{s.totalCredits ?? 'Not computed'}</td>
                        <td className="p-2 font-mono">
                          {s.outstandingBalance === null
                            ? 'Not computed'
                            : `${s.outstandingBalance} (${formatMinorUnits(s.outstandingBalance, currency.display)})`}
                        </td>
                        <td className="p-2">
                          {s.status === 'credit-surplus' && (
                            <>
                              <span className="font-semibold text-red-900">
                                ⚠ Credit surplus (negative balance)
                              </span>
                              <span className="block text-xs">{s.warning}</span>
                            </>
                          )}
                          {s.status === 'outstanding' && 'Outstanding'}
                          {s.status === 'balanced' && 'Balanced'}
                          {s.status === 'indeterminate' && (
                            <>
                              <span className="font-semibold">Not computed</span>
                              <span className="block text-xs">{s.explanation}</span>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <h3 className="mt-6 font-semibold text-slate-900">
            Exceptions ({errors.length} errors, {warnings.length} warnings,{' '}
            {result.exceptions.length - errors.length - warnings.length} info)
          </h3>
          {result.exceptions.length === 0 ? (
            <p className="mt-2 text-sm text-slate-800">No exceptions.</p>
          ) : (
            <ul aria-label="Reconciliation exceptions" className="mt-2 space-y-2">
              {result.exceptions.map((e, i) => (
                <li
                  key={`${e.code}-${e.table}-${e.recordId}-${i}`}
                  data-code={e.code}
                  data-severity={e.severity}
                  className={
                    'rounded-md border-l-4 bg-white p-3 text-sm ' +
                    (e.severity === 'error'
                      ? 'border-l-red-700'
                      : e.severity === 'warning'
                        ? 'border-l-amber-700'
                        : 'border-l-slate-500')
                  }
                >
                  <p className="font-semibold text-slate-900">
                    <span aria-hidden="true">{SEVERITY_MARK[e.severity]} </span>
                    {SEVERITY_LABEL[e.severity]}: <span className="font-mono">{e.code}</span>
                    {e.recordId && (
                      <>
                        {' '}
                        for <span className="font-mono">{e.recordId}</span>
                      </>
                    )}
                    {e.table && <> in {e.table}</>}
                  </p>
                  <p>{e.message}</p>
                  {EXCEPTION_HELP[e.code] && (
                    <p className="mt-1 text-slate-700">What this means: {EXCEPTION_HELP[e.code]}</p>
                  )}
                </li>
              ))}
            </ul>
          )}

          <h3 className="mt-6 font-semibold text-slate-900">Audit metadata</h3>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[48rem] border-collapse text-left text-sm">
              <caption className="sr-only">Confirmed mapping audit metadata per table</caption>
              <thead>
                <tr className="border-b border-slate-300">
                  {[
                    'Table',
                    'Origin',
                    'Denomination',
                    'Denomination source',
                    'Confirmed at',
                    'Field provenance'
                  ].map(h => (
                    <th key={h} scope="col" className="p-2">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.tableAudits.map(a => (
                  <tr key={a.table} className="border-b border-slate-200">
                    <th scope="row" className="p-2 font-mono font-medium">
                      {a.fileName}
                    </th>
                    <td className="p-2">{a.fileOrigin}</td>
                    <td className="p-2">{a.denomination}</td>
                    <td className="p-2">{a.denominationSource}</td>
                    <td className="p-2">{a.confirmedAt ?? 'automatic (trusted bundle)'}</td>
                    <td className="p-2">
                      {a.fieldProvenance.deterministic} deterministic,{' '}
                      {a.fieldProvenance.aiAssisted} AI-assisted
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-6 space-y-3">
            <label className="flex items-start gap-2 text-sm text-slate-900">
              <input
                id={`${uid}-reviewed`}
                name="reconciliation-reviewed"
                type="checkbox"
                checked={run?.reviewed ?? false}
                disabled={!canReview}
                aria-describedby={`${uid}-review-help`}
                onChange={e => setReviewed(e.currentTarget.checked)}
                className="mt-1"
              />
              <span>I have reviewed the reconciliation</span>
            </label>
            <p id={`${uid}-review-help`} className="text-xs text-slate-700">
              {canReview
                ? 'This only records that you reviewed the results, including any warnings. It is not migration approval, and nothing is stored.'
                : 'Review cannot be acknowledged while the result is failed or blocked. Fix the problems and run again.'}
            </p>
            {run?.reviewed && canReview && (
              <p role="status" className="text-sm font-medium text-emerald-900">
                {WORKFLOW_STAGE_TEXT[stage].reviewNote}
              </p>
            )}
            <button
              type="button"
              onClick={downloadReport}
              className="rounded-md border border-blue-700 px-3 py-1 text-sm font-medium text-blue-900 hover:bg-blue-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              Download reconciliation report (JSON)
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
