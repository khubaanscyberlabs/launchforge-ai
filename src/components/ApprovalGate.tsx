import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, Ref } from 'react'
import {
  APPROVAL_PHRASE,
  COMMIT_UNAVAILABLE_REASON,
  buildMigrationSummary,
  evaluateApprovalEligibility,
  isApprovalCurrent,
  validateConfirmationPhrase
} from '@/services/approvalGate'
import {
  formatMinorUnits,
  DEFAULT_CURRENCY,
  SYMBOL_FREE_CURRENCY
} from '@/services/previewTransform'
import type { CommitState } from '@/services/approvalGate'
import { resolveCurrencyIdentity } from '@/services/reconciliation'
import { DEMO_STORE_DESTINATION } from '@/services/commitWorkflow'
import { WORKFLOW_STAGE_TEXT, deriveWorkflowStage } from '@/services/commitWorkflow'
import type { CommitEligibility, CommitResultView } from '@/services/commitWorkflow'
import type { ReconciliationRun, RecordedApproval } from '@/types/approval'
import type { ReconTable } from '@/types/reconciliation'
import type { ConfirmedMapping } from '@/types/mapping'
import type { ParsedFile } from '@/types/schema'

interface ApprovalGateProps {
  /** Current commit attempt (owned by the application reducer). */
  commit?: CommitState
  /** Recomputed by the application from current state on every render. */
  commitEligibility?: CommitEligibility
  commitResult?: CommitResultView | null
  /** Deliberate user action. The application re-validates before writing. */
  onCommit?: () => void
  files: ParsedFile[]
  confirmations: Map<ParsedFile, ConfirmedMapping>
  run: ReconciliationRun | null
  approval: RecordedApproval | null
  onOpened: () => void
  onCancelled: () => void
  /**
   * Receives the typed phrase plus the run id and binding key the user reviewed. These are claims
   * only: the application reducer recomputes every prerequisite before recording approval.
   */
  onSubmit: (phrase: string, runId: number | null, bindingKey: string | null) => void
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const STATUS_LABEL: Record<string, string> = {
  passed: 'Passed',
  'passed-with-warnings': 'Passed with Warnings',
  failed: 'Failed',
  blocked: 'Blocked'
}

const money = (v: number | null, verifiedCurrency: boolean) =>
  v === null
    ? 'Not computed'
    : `${v} minor units (${formatMinorUnits(v, verifiedCurrency ? DEFAULT_CURRENCY : SYMBOL_FREE_CURRENCY)})`

const COUNT_TABLES: ReconTable[] = [
  'products',
  'suppliers',
  'purchases',
  'payments',
  'supplier_credits'
]
const IDLE: CommitState = {
  status: 'idle',
  attemptId: null,
  runId: null,
  bindingKey: null,
  startedAt: null,
  finishedAt: null,
  result: null
}

/** Accessible, plain statement of a finished commit. Shows identifiers and counts, never record values. */
function CommitResultPanel({
  view,
  commit,
  headingRef,
  idPrefix
}: {
  view: CommitResultView
  commit: CommitState
  headingRef?: Ref<HTMLHeadingElement>
  idPrefix: string
}) {
  const result = commit.result
  const identity = result?.demoStoreId
  const counts = result && result.ok ? result.recordCounts : null
  return (
    <div
      role={view.isError ? 'alert' : 'status'}
      aria-labelledby={`${idPrefix}-result-title`}
      data-commit-result={view.kind}
      className={
        'mt-4 rounded-md border p-3 text-sm ' +
        (view.isError
          ? 'border-red-700 bg-red-50 text-red-950'
          : 'border-emerald-700 bg-emerald-50 text-emerald-950')
      }
    >
      <h3
        id={`${idPrefix}-result-title`}
        ref={headingRef}
        tabIndex={-1}
        className="font-semibold focus:outline-none"
      >
        {view.isError ? '✖ ' : '✔ '}
        {view.title}
      </h3>
      <p className="mt-1">{view.dataStatement}</p>
      <dl className="mt-2 grid grid-cols-1 gap-1">
        <div>
          <dt className="inline font-medium">Outcome: </dt>
          <dd className="inline font-mono">{view.kind}</dd>
        </div>
        {identity && (
          <div>
            <dt className="inline font-medium">Import identity: </dt>
            <dd className="inline break-all font-mono">{identity}</dd>
          </div>
        )}
        <div>
          <dt className="inline font-medium">Storage destination: </dt>
          <dd className="inline">{DEMO_STORE_DESTINATION}</dd>
        </div>
        {commit.finishedAt && (
          <div>
            <dt className="inline font-medium">Finished: </dt>
            <dd className="inline font-mono">{commit.finishedAt}</dd>
          </div>
        )}
      </dl>
      {counts && (
        <table className="mt-2 border-collapse text-left">
          <caption className="text-left font-medium">Records per source table</caption>
          <tbody>
            {COUNT_TABLES.map(t => (
              <tr key={t}>
                <th scope="row" className="pr-4 font-mono font-normal">{`${t}.dbf`}</th>
                <td>{counts[t]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {view.detail && <p className="mt-2 break-words text-xs">Details: {view.detail}</p>}
    </div>
  )
}

export default function ApprovalGate({
  files,
  confirmations,
  run,
  approval,
  onOpened,
  onCancelled,
  onSubmit,
  commit = IDLE,
  commitEligibility,
  commitResult = null,
  onCommit
}: ApprovalGateProps) {
  const committing = commit.status === 'in-progress'
  const canCommit = !!commitEligibility?.canCommit && !committing && !!onCommit
  const uid = useId()
  const [open, setOpen] = useState(false)
  const [phrase, setPhrase] = useState('')
  // What the user is reviewing: captured when the dialog opens, so a later change cannot be
  // approved under the summary that was shown.
  const [reviewed, setReviewed] = useState<{ runId: number; bindingKey: string } | null>(null)
  const openerRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const phraseRef = useRef<HTMLInputElement>(null)
  const restoreFocus = useRef(false)
  const closeRef = useRef<HTMLButtonElement>(null)
  const progressRef = useRef<HTMLParagraphElement>(null)
  const resultRef = useRef<HTMLHeadingElement>(null)

  // Keep keyboard focus inside the dialog when Commit disables itself, and announce the outcome.
  useEffect(() => {
    if (!open) return
    if (commit.status === 'in-progress') progressRef.current?.focus()
    else if (commit.status === 'finished') resultRef.current?.focus()
  }, [open, commit.status, commit.attemptId])

  // After the dialog closes, return focus to the control that opened it.
  useEffect(() => {
    if (open || !restoreFocus.current) return
    restoreFocus.current = false
    openerRef.current?.focus()
  }, [open])

  const eligibility = evaluateApprovalEligibility({ files, confirmations, run })
  const approved = isApprovalCurrent(approval, eligibility)
  const staleApproval = approval !== null && !approved
  const commitForCurrent =
    commit.status !== 'idle' &&
    commit.bindingKey !== null &&
    commit.bindingKey === eligibility.bindingKey
  const phraseMatches = validateConfirmationPhrase(phrase)
  const stage = deriveWorkflowStage({
    reviewed: run?.reviewed ?? false,
    approved,
    commit,
    commitForCurrent
  })
  const stageText = WORKFLOW_STAGE_TEXT[stage]

  // Recording approval removes the phrase input; keep keyboard focus inside the dialog.
  useEffect(() => {
    if (
      open &&
      approved &&
      dialogRef.current &&
      !dialogRef.current.contains(document.activeElement)
    ) {
      closeRef.current?.focus()
    }
  }, [open, approved])

  function close() {
    setOpen(false)
    setPhrase('')
    setReviewed(null)
    restoreFocus.current = true
  }

  function cancel() {
    onCancelled()
    close()
  }

  function openDialog() {
    if (!eligibility.eligible || !run || eligibility.bindingKey === null) return
    setPhrase('')
    setReviewed({ runId: run.id, bindingKey: eligibility.bindingKey })
    setOpen(true)
    onOpened()
  }

  // Focus the phrase input on open and keep focus inside the dialog while it is open.
  useEffect(() => {
    if (!open) return
    if (phraseRef.current) phraseRef.current.focus()
    else dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
    const keepInside = (event: FocusEvent) => {
      const dialog = dialogRef.current
      if (dialog && event.target instanceof Node && !dialog.contains(event.target)) {
        const first = dialog.querySelector<HTMLElement>(FOCUSABLE)
        first?.focus()
      }
    }
    document.addEventListener('focusin', keepInside)
    return () => document.removeEventListener('focusin', keepInside)
  }, [open])

  function onDialogKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      if (committing) return // the dialog stays open until the commit outcome is known
      // After approval is recorded, closing is not a cancellation; do not log one.
      if (approved) close()
      else cancel()
      return
    }
    if (event.key !== 'Tab') return
    const items = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
    if (items.length === 0) return
    const first = items[0]
    const last = items[items.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  // The dialog only offers approval while the live state still matches what was opened.
  const stillReviewed =
    reviewed !== null &&
    reviewed.bindingKey === eligibility.bindingKey &&
    reviewed.runId === run?.id
  const summary = run && eligibility.bindingKey && stillReviewed ? buildMigrationSummary(run) : null
  const verifiedCurrency = run ? resolveCurrencyIdentity(run.result.tableAudits).verified : false

  return (
    <section
      aria-labelledby={`${uid}-title`}
      className="mb-10 rounded-xl border border-slate-200 bg-slate-50 p-5 md:p-7"
    >
      <h2 id={`${uid}-title`} className="text-2xl font-semibold text-slate-900">
        Migration Approval
      </h2>
      <p className="mt-1 text-sm text-slate-700">
        Three separate steps: reviewing the reconciliation, explicitly approving the migration, and
        committing it. Nothing is written until you click Commit in the approval dialog after
        approving. The commit writes only to {DEMO_STORE_DESTINATION}
      </p>

      <p
        role="status"
        data-approval-state={
          approved
            ? stage === 'approval-recorded'
              ? 'approved-not-committed'
              : `approved-${stage}`
            : eligibility.eligible
              ? 'eligible'
              : 'not-eligible'
        }
        data-commit-state={commit.status}
        className="mt-3 text-sm font-medium text-slate-900"
      >
        {approved
          ? `Approval: recorded in session memory for the current reconciliation. Not persisted. ${stageText.commitLine}`
          : eligibility.eligible
            ? 'Approval: not yet given. You can open the approval summary.'
            : 'Approval: not available.'}
      </p>
      {committing && (
        <p className="mt-1 text-sm font-medium text-blue-950">
          A migration commit is in progress. Source and mapping changes are locked.
        </p>
      )}
      {!open && commitResult && commit.status === 'finished' && (
        <CommitResultPanel view={commitResult} commit={commit} idPrefix={`${uid}-section`} />
      )}
      {staleApproval && (
        <p className="mt-1 text-sm text-amber-950">
          A previous approval no longer matches the current data and is not valid.
        </p>
      )}

      {!eligibility.eligible && (
        <ul
          id={`${uid}-reasons`}
          aria-label="Approval requirements not met"
          className="mt-2 list-disc pl-5 text-sm text-slate-800"
        >
          {eligibility.reasons.map(r => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}

      <button
        ref={openerRef}
        type="button"
        onClick={openDialog}
        disabled={!eligibility.eligible}
        aria-describedby={eligibility.eligible ? undefined : `${uid}-reasons`}
        className="mt-3 rounded-md bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-500"
      >
        Review migration approval
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/60 p-4">
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={`${uid}-dialog-title`}
            aria-describedby={`${uid}-dialog-desc`}
            onKeyDown={onDialogKeyDown}
            className="my-8 w-full max-w-4xl rounded-xl bg-white p-6 text-slate-900 shadow-xl"
          >
            <h2 id={`${uid}-dialog-title`} className="text-xl font-semibold">
              Approve migration
            </h2>
            <p id={`${uid}-dialog-desc`} className="mt-1 text-sm text-slate-700">
              Check this summary, then type {APPROVAL_PHRASE} to record your approval. Approval is
              kept in this session only and does not commit or write any data.
            </p>

            {!eligibility.eligible || !summary || !stillReviewed ? (
              <p
                role="alert"
                className="mt-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-950"
              >
                The data changed while this dialog was open, so approval is no longer available.{' '}
                {eligibility.reasons.join(' ')}
              </p>
            ) : (
              <>
                <dl
                  aria-label="Approval summary"
                  className="mt-4 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2"
                >
                  <div>
                    <dt className="text-slate-600">Reconciliation status</dt>
                    <dd className="font-semibold">{STATUS_LABEL[summary.status]}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-600">Reconciliation run</dt>
                    <dd>
                      Run {summary.runId}, completed {summary.reconciliationCompletedAt}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-600">Currency</dt>
                    <dd>
                      {verifiedCurrency
                        ? 'Fictional USD demo ledger (bundled synthetic dataset)'
                        : 'Unverified: no trusted currency metadata, no symbol shown'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-600">Total purchases</dt>
                    <dd>{money(summary.totals.totalPurchases, verifiedCurrency)}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-600">Total payments</dt>
                    <dd>{money(summary.totals.totalPayments, verifiedCurrency)}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-600">Total supplier credits</dt>
                    <dd>{money(summary.totals.totalCredits, verifiedCurrency)}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-600">Outstanding balance</dt>
                    <dd>{money(summary.totals.outstandingBalance, verifiedCurrency)}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-600">Supplier accounts</dt>
                    <dd>{summary.supplierCount}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-600">Target</dt>
                    <dd>
                      {summary.target.description} Written only by the Commit action, after approval
                      is recorded.
                    </dd>
                  </div>
                </dl>

                <div className="mt-4 overflow-x-auto">
                  <table className="w-full min-w-[48rem] border-collapse text-left text-sm">
                    <caption className="text-left font-semibold">
                      Source files and record counts
                    </caption>
                    <thead>
                      <tr className="border-b border-slate-300">
                        {[
                          'Source file',
                          'Origin',
                          'Denomination',
                          'Denomination source',
                          'Accepted',
                          'Excluded (deleted)',
                          'Rejected',
                          'Mapping provenance'
                        ].map(h => (
                          <th key={h} scope="col" className="p-2">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {summary.tables.map(t => (
                        <tr key={t.table} className="border-b border-slate-200 align-top">
                          <th scope="row" className="p-2 font-mono font-medium">
                            {t.fileName}
                          </th>
                          <td className="p-2">{t.fileOrigin}</td>
                          <td className="p-2">{t.denomination}</td>
                          <td className="p-2">
                            {t.denominationSource}
                            {t.confirmedAt && (
                              <span className="block text-xs">confirmed {t.confirmedAt}</span>
                            )}
                          </td>
                          <td className="p-2">{t.acceptedRecords}</td>
                          <td className="p-2">{t.excludedRecords}</td>
                          <td className="p-2">{t.rejectedRecords}</td>
                          <td className="p-2">
                            <ul>
                              {t.provenance.map(g => (
                                <li key={g.group}>
                                  {g.group} ({g.fields.length}): {g.label}
                                </li>
                              ))}
                            </ul>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="mt-4 text-sm">
                  <h3 className="font-semibold">
                    Warnings and exceptions ({summary.warnings.length + summary.errors.length})
                  </h3>
                  {summary.warnings.length + summary.errors.length === 0 ? (
                    <p>None.</p>
                  ) : (
                    <ul aria-label="Approval warnings" className="list-disc pl-5">
                      {[...summary.errors, ...summary.warnings].map(w => (
                        <li key={w}>⚠ Warning: {w}</li>
                      ))}
                    </ul>
                  )}
                </div>

                {approved ? (
                  <p
                    role="status"
                    className="mt-4 rounded-md border border-emerald-700 bg-emerald-50 p-3 text-sm font-medium text-emerald-950"
                  >
                    {stageText.dialogApprovalNote(summary.runId)}
                  </p>
                ) : (
                  <div className="mt-4">
                    <label htmlFor={`${uid}-phrase`} className="block text-sm font-medium">
                      Type {APPROVAL_PHRASE} to approve (exact, case-sensitive)
                    </label>
                    <input
                      ref={phraseRef}
                      id={`${uid}-phrase`}
                      name="approval-phrase"
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      value={phrase}
                      onChange={e => setPhrase(e.currentTarget.value)}
                      aria-describedby={`${uid}-phrase-help`}
                      className="mt-1 w-full max-w-sm rounded border border-slate-400 px-2 py-1 font-mono"
                    />
                    <p id={`${uid}-phrase-help`} className="mt-1 text-xs text-slate-700">
                      {phrase === ''
                        ? 'Not entered.'
                        : phraseMatches
                          ? 'Phrase matches.'
                          : 'Phrase does not match exactly.'}
                    </p>
                  </div>
                )}
              </>
            )}

            <div className="mt-6 flex flex-wrap items-center gap-3">
              {!approved && (
                <button
                  type="button"
                  onClick={() =>
                    onSubmit(phrase, reviewed?.runId ?? null, reviewed?.bindingKey ?? null)
                  }
                  disabled={!phraseMatches || !eligibility.eligible || !stillReviewed}
                  className="rounded-md bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-500"
                >
                  Record approval
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (canCommit) onCommit?.()
                }}
                disabled={!canCommit}
                aria-busy={committing}
                aria-describedby={`${uid}-commit-why`}
                className="rounded-md bg-emerald-800 px-4 py-2 font-medium text-white hover:bg-emerald-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-500"
              >
                {committing ? 'Committing…' : 'Commit'}
              </button>
              <button
                ref={closeRef}
                type="button"
                disabled={committing}
                onClick={approved ? close : cancel}
                className="rounded-md border border-slate-500 px-4 py-2 font-medium hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                {approved ? 'Close' : 'Cancel'}
              </button>
            </div>
            <div id={`${uid}-commit-why`} className="mt-2 text-xs text-slate-700">
              {committing ? (
                <p>A migration commit is in progress.</p>
              ) : canCommit ? (
                <p>
                  Commit writes the approved migration to {DEMO_STORE_DESTINATION} in one atomic
                  transaction. It runs only when you click it.
                </p>
              ) : (
                <>
                  <p>{COMMIT_UNAVAILABLE_REASON}</p>
                  {commitEligibility && commitEligibility.reasons.length > 0 && (
                    <ul aria-label="Commit requirements not met" className="list-disc pl-5">
                      {commitEligibility.reasons.map(r => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
            {committing && (
              <p
                ref={progressRef}
                tabIndex={-1}
                role="status"
                className="mt-3 rounded-md border border-blue-700 bg-blue-50 p-3 text-sm font-medium text-blue-950 focus:outline-none"
              >
                Migration commit in progress. Source and mapping changes are locked until it
                finishes. Do not close this tab.
              </p>
            )}
            {commitResult && commit.status === 'finished' && (
              <CommitResultPanel
                view={commitResult}
                commit={commit}
                headingRef={resultRef}
                idPrefix={`${uid}-dialog`}
              />
            )}
          </div>
        </div>
      )}
    </section>
  )
}
