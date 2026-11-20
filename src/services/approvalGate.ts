/**
 * Human approval gate: pure eligibility, binding, summary and workflow logic.
 *
 * Nothing here persists data, performs I/O or commits a migration. Approval is recorded in
 * session memory only and is bound to one exact reconciliation snapshot; any change to the
 * loaded files, confirmed mappings, denomination provenance or reconciliation invalidates it.
 */

import type {
  ApprovalEligibility,
  AuditEvent,
  MigrationCommitResult,
  MigrationCommitRequest,
  MigrationSummary,
  MigrationSummaryTable,
  ProvenanceGroup,
  ReconciliationRun,
  RecordedApproval,
  RunTableSnapshot
} from '@/types/approval'
import type { ConfirmedMapping } from '@/types/mapping'
import type { ReconTable, ReconciliationResult } from '@/types/reconciliation'
import type { ParsedFile } from '@/types/schema'
import { RECON_TABLES, generateReconciliationReport } from './reconciliation'

export const APPROVAL_PHRASE = 'APPROVE MIGRATION'

/** Exact, case-sensitive match. No trimming, no normalisation. */
export function validateConfirmationPhrase(input: string): boolean {
  return input === APPROVAL_PHRASE
}

export const COMMIT_UNAVAILABLE_REASON =
  'Commit stays disabled until the current reconciliation is reviewed and explicitly approved, all five original source files are available, and no commit is running. Nothing is written until you click Commit.'

export const DEMO_STORE_DESCRIPTION =
  'Isolated browser-local IndexedDB demo store in this browser profile only. No customer or production database is involved.'

// ---------------------------------------------------------------------------------------------
// Identity and currency
// ---------------------------------------------------------------------------------------------

const identities = new WeakMap<object, number>()
let nextIdentity = 1

/** Stable per-object token for this session. Different objects always get different tokens. */
export function identityToken(value: object): number {
  let token = identities.get(value)
  if (token === undefined) {
    token = nextIdentity++
    identities.set(value, token)
  }
  return token
}

export function loadedFileFor(table: ReconTable, files: ParsedFile[]): ParsedFile | undefined {
  return files.find(f => f.fileName.toLowerCase() === `${table}.dbf`)
}

/**
 * True only if every table still has the exact loaded file object and the exact confirmed
 * mapping object (same signature) that the run used.
 */
export function isRunCurrent(
  run: ReconciliationRun,
  files: ParsedFile[],
  confirmations: Map<ParsedFile, ConfirmedMapping>
): boolean {
  return RECON_TABLES.every(table => {
    const used = run.snapshot[table]
    const loaded = loadedFileFor(table, files)
    const confirmed = loaded ? confirmations.get(loaded) : undefined
    return (
      !!used &&
      !!loaded &&
      !!confirmed &&
      used.file === loaded &&
      used.mapping === confirmed &&
      used.signature === confirmed.signature
    )
  })
}

/** Binding of an approval to the exact run, file identities, signatures and provenance. */
export function approvalBindingKey(
  run: ReconciliationRun,
  files: ParsedFile[],
  confirmations: Map<ParsedFile, ConfirmedMapping>
): string | null {
  if (!isRunCurrent(run, files, confirmations)) return null
  const parts = RECON_TABLES.map(table => {
    const s = run.snapshot[table] as RunTableSnapshot
    const claim = s.mapping.table.confirmation
    return [
      table,
      identityToken(s.file),
      identityToken(s.mapping),
      s.signature,
      s.file.origin ?? 'unknown',
      claim?.denomination ?? 'none',
      claim?.denominationSource ?? 'none',
      claim?.confirmedAt ?? 'automatic'
    ]
  })
  return JSON.stringify([run.id, identityToken(run.result), run.result.status, parts])
}

// ---------------------------------------------------------------------------------------------
// Eligibility
// ---------------------------------------------------------------------------------------------

/** Raw loaded-file and confirmed-mapping state. Contains no decisions. */
export interface ApprovalSourceContext {
  files: ParsedFile[]
  confirmations: Map<ParsedFile, ConfirmedMapping>
}

export interface ApprovalContext extends ApprovalSourceContext {
  run: ReconciliationRun | null
}

export function evaluateApprovalEligibility(ctx: ApprovalContext): ApprovalEligibility {
  const reasons: string[] = []
  const missing = RECON_TABLES.filter(t => {
    const f = loadedFileFor(t, ctx.files)
    return !f || !ctx.confirmations.has(f)
  })
  if (missing.length > 0) {
    reasons.push(`Mappings not confirmed: ${missing.map(t => `${t}.dbf`).join(', ')}.`)
  }
  const run = ctx.run
  if (!run) {
    reasons.push('No current reconciliation result. Run reconciliation first.')
    return { eligible: false, reasons, bindingKey: null }
  }
  const bindingKey = approvalBindingKey(run, ctx.files, ctx.confirmations)
  if (bindingKey === null) {
    reasons.push('The reconciliation result is out of date. Run reconciliation again.')
  }
  const r = run.result
  if (r.status !== 'passed' && r.status !== 'passed-with-warnings') {
    reasons.push(`Reconciliation status is ${r.status}. Only passed results can be approved.`)
  }
  if (r.blockers.length > 0) reasons.push('Reconciliation has blockers.')
  const errorCount = r.exceptions.filter(e => e.severity === 'error').length
  if (errorCount > 0) reasons.push(`Reconciliation has ${errorCount} error-level exception(s).`)
  if (r.invariantHolds !== true) reasons.push('Financial invariant check did not pass.')
  if (!r.aggregate || !r.aggregate.complete) reasons.push('Financial totals are incomplete.')
  if (!run.reviewed) {
    reasons.push('Acknowledge "I have reviewed the reconciliation" first. This is not approval.')
  }
  return { eligible: reasons.length === 0, reasons, bindingKey }
}

export function isApprovalCurrent(
  approval: RecordedApproval | null,
  eligibility: ApprovalEligibility
): boolean {
  return (
    approval !== null &&
    eligibility.eligible &&
    eligibility.bindingKey !== null &&
    approval.bindingKey === eligibility.bindingKey
  )
}

// ---------------------------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------------------------

const PRIMARY_KEY: Record<ReconTable, string> = {
  suppliers: 'SUPP_ID',
  products: 'PROD_ID',
  purchases: 'PURCH_ID',
  payments: 'PAY_ID',
  supplier_credits: 'CREDIT_ID'
}

function provenanceGroups(mapping: ConfirmedMapping): ProvenanceGroup[] {
  const groups: ProvenanceGroup[] = []
  for (const group of ['identifier', 'monetary', 'general'] as const) {
    const fields = mapping.table.fields.filter(f => f.mapping.role === group)
    if (fields.length === 0) continue
    const ai = fields.filter(f => f.mapping.provenance === 'ai-assisted').length
    const det = fields.length - ai
    groups.push({
      group,
      fields: fields.map(f => f.mapping.legacyField.name),
      deterministic: det,
      aiAssisted: ai,
      label:
        ai === 0
          ? 'Deterministic'
          : det === 0
            ? 'AI-assisted'
            : 'Mixed (AI-assisted and Deterministic)'
    })
  }
  return groups
}

/** Rejected = distinct active records with an error-level exception, from the actual result. */
function rejectedRows(result: ReconciliationResult, table: ReconTable): number {
  const keys = new Set<string>()
  for (const e of result.exceptions) {
    if (e.severity !== 'error' || e.table !== table) continue
    if (e.row !== undefined) keys.add(`row:${e.row}`)
    else if (e.recordId !== undefined && e.field === PRIMARY_KEY[table])
      keys.add(`id:${e.recordId}`)
  }
  return keys.size
}

export function buildMigrationSummary(run: ReconciliationRun): MigrationSummary {
  const r = run.result
  const tables: MigrationSummaryTable[] = RECON_TABLES.flatMap(table => {
    const s = run.snapshot[table]
    const file = r.fileSummaries.find(f => f.table === table)
    const audit = r.tableAudits.find(a => a.table === table)
    if (!s || !file || !audit) return []
    const rejected = rejectedRows(r, table)
    return [
      {
        table,
        fileName: file.fileName,
        fileOrigin: audit.fileOrigin,
        denomination: audit.denomination,
        denominationSource: audit.denominationSource,
        confirmedAt: audit.confirmedAt,
        parsedRecords: file.parsedRecords,
        acceptedRecords: file.activeRecords - rejected,
        excludedRecords: file.deletedExcluded,
        rejectedRecords: rejected,
        provenance: provenanceGroups(s.mapping)
      }
    ]
  })
  return {
    runId: run.id,
    reconciliationCompletedAt: run.completedAt,
    status: r.status,
    tables,
    totals: {
      totalPurchases: r.aggregate?.totalPurchases ?? null,
      totalPayments: r.aggregate?.totalPayments ?? null,
      totalCredits: r.aggregate?.totalCredits ?? null,
      outstandingBalance: r.aggregate?.outstandingBalance ?? null
    },
    supplierCount: r.suppliers.length,
    warnings: r.exceptions
      .filter(e => e.severity === 'warning')
      .map(e => `${e.code}${e.recordId ? ` (${e.recordId})` : ''}: ${e.message}`),
    errors: r.exceptions
      .filter(e => e.severity === 'error')
      .map(e => `${e.code}${e.recordId ? ` (${e.recordId})` : ''}: ${e.message}`),
    target: { kind: 'browser-indexeddb', description: DEMO_STORE_DESCRIPTION, available: false }
  }
}

/**
 * Builds the request the future atomic storage adapter will receive. Throws unless the approval
 * is current for this exact state. Not called by the UI in this milestone.
 */
export function buildCommitRequest(
  approval: RecordedApproval | null,
  ctx: ApprovalContext,
  timestamp: string
): MigrationCommitRequest {
  const eligibility = evaluateApprovalEligibility(ctx)
  if (!ctx.run || !isApprovalCurrent(approval, eligibility)) {
    throw new Error('No current explicit approval for this exact reconciliation snapshot.')
  }
  const run = ctx.run
  return {
    approval: approval as RecordedApproval,
    runId: run.id,
    tables: RECON_TABLES.map(table => {
      const s = run.snapshot[table] as RunTableSnapshot
      return { table, fileName: s.file.fileName, mapping: s.mapping }
    }),
    report: generateReconciliationReport(run.result, timestamp)
  }
}

// ---------------------------------------------------------------------------------------------
// Workflow reducer (pure: timestamps arrive in actions, so StrictMode replays are harmless)
// ---------------------------------------------------------------------------------------------

/** User-initiated migration commit. Lives beside the approval it consumed. */
export interface CommitState {
  status: 'idle' | 'in-progress' | 'finished'
  attemptId: number | null
  runId: number | null
  bindingKey: string | null
  startedAt: string | null
  finishedAt: string | null
  /** null while running, or when the adapter threw (outcome unknown). */
  result: MigrationCommitResult | null
}

export const IDLE_COMMIT: CommitState = {
  status: 'idle',
  attemptId: null,
  runId: null,
  bindingKey: null,
  startedAt: null,
  finishedAt: null,
  result: null
}

export interface WorkflowState {
  commit: CommitState
  run: ReconciliationRun | null
  /** A previous run was withdrawn because its inputs changed. */
  runWithdrawn: boolean
  approval: RecordedApproval | null
  audit: AuditEvent[]
  nextRunId: number
}

export type WorkflowAction =
  | {
      type: 'run-completed'
      at: string
      result: ReconciliationResult
      snapshot: ReconciliationRun['snapshot']
    }
  | { type: 'review-set'; at: string; reviewed: boolean }
  | { type: 'invalidate'; at: string; reason: string; fileNames: string[] | 'all' }
  | {
      type: 'commit-started'
      at: string
      attemptId: number
      runId: number
      bindingKey: string
    }
  | {
      type: 'commit-finished'
      at: string
      attemptId: number
      /** null when the adapter threw: the outcome is unknown. */
      result: MigrationCommitResult | null
    }
  | { type: 'change-blocked'; at: string; what: string }
  /** The commit request could not be built or authorized; nothing was started or written. */
  | { type: 'commit-refused'; at: string; reason: string }
  | { type: 'approval-dialog-opened'; at: string }
  | { type: 'approval-cancelled'; at: string }
  | {
      type: 'approval-submitted'
      at: string
      /** Exactly what the user typed. Validated here, never trusted. */
      phrase: string
      /** Run id shown in the dialog when the user reviewed it. A claim, not a decision. */
      submittedRunId: number | null
      /** Binding key captured when the dialog opened. A claim, compared by string equality. */
      submittedBindingKey: string | null
      /**
       * TRUST BOUNDARY: raw, unevaluated application state (loaded files and confirmed mappings).
       * It carries no eligibility decision. The reducer uses it only to check that ITS OWN
       * authoritative run still matches the loaded objects. A context that does not contain the
       * run's exact file and mapping objects can only cause a refusal. Currency is primarily
       * enforced by the reducer itself: every source or mapping change dispatches 'invalidate',
       * which removes the run, so no context can revive a withdrawn run.
       */
      context: ApprovalSourceContext
    }

export const initialWorkflowState: WorkflowState = {
  commit: IDLE_COMMIT,
  run: null,
  runWithdrawn: false,
  approval: null,
  audit: [],
  nextRunId: 1
}

function append(state: WorkflowState, event: Omit<AuditEvent, 'id'>): AuditEvent[] {
  return [...state.audit, { ...event, id: state.audit.length + 1 }]
}

const runFileNames = (run: ReconciliationRun): string[] =>
  RECON_TABLES.flatMap(t => (run.snapshot[t] ? [run.snapshot[t]!.file.fileName] : []))

const COUNT_ORDER: ReconTable[] = [
  'products',
  'suppliers',
  'purchases',
  'payments',
  'supplier_credits'
]

function blocked(state: WorkflowState, at: string, what: string): WorkflowState {
  const detail = `Blocked while a migration commit is in progress: ${what}`
  const last = state.audit[state.audit.length - 1]
  // One entry per distinct blocked change during an attempt keeps the trail readable.
  if (last && last.type === 'change-blocked' && last.detail === detail) return state
  return {
    ...state,
    audit: append(state, {
      timestamp: at,
      type: 'change-blocked',
      outcome: 'blocked',
      detail,
      runId: state.commit.runId ?? undefined
    })
  }
}

const BLOCKED_DURING_COMMIT: Partial<Record<WorkflowAction['type'], string>> = {
  'run-completed': 'a new reconciliation run.',
  'review-set': 'a review acknowledgment change.',
  invalidate: 'a source or mapping change.',
  'approval-submitted': 'an approval submission.',
  'approval-cancelled': 'closing the approval dialog.',
  'approval-dialog-opened': 'reopening the approval dialog.'
}

function commitFinishedEvent(
  state: WorkflowState,
  at: string,
  result: MigrationCommitResult | null
): Omit<AuditEvent, 'id'> {
  const runId = state.commit.runId ?? undefined
  if (result === null) {
    return {
      timestamp: at,
      type: 'commit-failed',
      outcome: 'outcome-unknown',
      detail:
        'The storage operation ended unexpectedly; whether the transaction committed is unknown. No success is claimed.',
      runId
    }
  }
  const evidence = { importIdentity: result.demoStoreId, sourceSha256: result.sourceSha256 }
  if (result.ok) {
    const counts = COUNT_ORDER.map(t => `${t} ${result.recordCounts[t]}`).join(', ')
    return result.outcome === 'committed'
      ? {
          timestamp: at,
          type: 'commit-succeeded',
          outcome: 'committed',
          detail: `Migration committed and verified for reconciliation run ${runId}. Records: ${counts}.`,
          runId,
          ...evidence
        }
      : {
          timestamp: at,
          type: 'commit-duplicate',
          outcome: 'duplicate-no-op',
          detail: `An identical import already exists. No new records were written. Records in that import: ${counts}.`,
          runId,
          ...evidence
        }
  }
  if (result.phase === 'after-commit') {
    const committed = result.transactionOutcome === 'committed'
    return {
      timestamp: at,
      type: 'commit-verification-failed',
      outcome: committed ? 'committed-verification-failed' : 'existing-import-verification-failed',
      detail: committed
        ? `The transaction committed, but read-back verification failed (${result.code}). Stored records were not rolled back.`
        : `An identical import already existed and failed read-back verification (${result.code}). Nothing new was written.`,
      runId,
      ...evidence
    }
  }
  return {
    timestamp: at,
    type: 'commit-failed',
    outcome: result.phase === 'transaction' ? 'rolled-back' : 'failed-before-commit',
    detail:
      result.phase === 'transaction'
        ? `The storage transaction failed (${result.code}) and was rolled back. Nothing was written.`
        : `The commit failed before any write (${result.code}). Nothing was written.`,
    runId,
    ...evidence
  }
}

export function workflowReducer(state: WorkflowState, action: WorkflowAction): WorkflowState {
  // While a commit is in progress, nothing that could change the approved snapshot is applied.
  const blockedWhat =
    state.commit.status === 'in-progress' ? BLOCKED_DURING_COMMIT[action.type] : undefined
  if (blockedWhat) return blocked(state, action.at, blockedWhat)

  switch (action.type) {
    case 'change-blocked':
      return state.commit.status === 'in-progress' ? blocked(state, action.at, action.what) : state
    case 'commit-started': {
      if (state.commit.status === 'in-progress') return state
      const run = state.run
      const valid =
        !!run &&
        run.id === action.runId &&
        !!state.approval &&
        state.approval.runId === run.id &&
        state.approval.bindingKey === action.bindingKey
      if (!valid) {
        return {
          ...state,
          audit: append(state, {
            timestamp: action.at,
            type: 'commit-failed',
            outcome: 'failed-before-commit',
            detail:
              'Commit refused: there is no current recorded approval for this reconciliation. Nothing was written.',
            runId: run?.id
          })
        }
      }
      const next: WorkflowState = {
        ...state,
        commit: {
          status: 'in-progress',
          attemptId: action.attemptId,
          runId: action.runId,
          bindingKey: action.bindingKey,
          startedAt: action.at,
          finishedAt: null,
          result: null
        }
      }
      return {
        ...next,
        audit: append(next, {
          timestamp: action.at,
          type: 'commit-started',
          outcome: 'started',
          detail: `User initiated the migration commit for approved reconciliation run ${run!.id}. Source and mapping changes are locked until it finishes.`,
          runId: run!.id,
          fileNames: runFileNames(run!)
        })
      }
    }
    case 'commit-refused':
      return {
        ...state,
        audit: append(state, {
          timestamp: action.at,
          type: 'commit-failed',
          outcome: 'failed-before-commit',
          detail: `Commit refused before any write: ${action.reason} Nothing was written.`,
          runId: state.run?.id
        })
      }
    case 'commit-finished': {
      const matches =
        state.commit.status === 'in-progress' && state.commit.attemptId === action.attemptId
      const event = commitFinishedEvent(state, action.at, action.result)
      if (!matches) {
        // Never drop a real storage outcome: record it even if its start was not tracked.
        return {
          ...state,
          audit: append(state, {
            ...event,
            detail: `${event.detail} (Untracked attempt ${action.attemptId}.)`
          })
        }
      }
      const next: WorkflowState = {
        ...state,
        commit: {
          ...state.commit,
          status: 'finished',
          finishedAt: action.at,
          result: action.result
        }
      }
      return { ...next, audit: append(next, event) }
    }
    case 'run-completed': {
      const run: ReconciliationRun = {
        id: state.nextRunId,
        completedAt: action.at,
        result: action.result,
        snapshot: action.snapshot,
        reviewed: false
      }
      let next: WorkflowState = {
        ...state,
        run,
        runWithdrawn: false,
        nextRunId: state.nextRunId + 1
      }
      if (state.approval) {
        next = {
          ...next,
          approval: null,
          audit: append(next, {
            timestamp: action.at,
            type: 'approval-invalidated',
            outcome: 'invalidated',
            detail: 'A new reconciliation run superseded the approved snapshot.',
            runId: state.approval.runId
          })
        }
      }
      return {
        ...next,
        audit: append(next, {
          timestamp: action.at,
          type: 'reconciliation-run',
          outcome: action.result.status,
          detail: `Reconciliation run ${run.id} completed with status ${action.result.status}.`,
          runId: run.id,
          fileNames: runFileNames(run)
        })
      }
    }
    case 'review-set': {
      const run = state.run
      if (!run || run.reviewed === action.reviewed) return state
      const reviewable =
        run.result.status === 'passed' || run.result.status === 'passed-with-warnings'
      if (action.reviewed && !reviewable) return state
      let next: WorkflowState = { ...state, run: { ...run, reviewed: action.reviewed } }
      next = {
        ...next,
        audit: append(next, {
          timestamp: action.at,
          type: action.reviewed ? 'review-acknowledged' : 'review-withdrawn',
          outcome: action.reviewed ? 'acknowledged' : 'withdrawn',
          detail: action.reviewed
            ? `Reconciliation run ${run.id} reviewed. This is not migration approval.`
            : `Review of reconciliation run ${run.id} was withdrawn.`,
          runId: run.id
        })
      }
      if (!action.reviewed && state.approval) {
        next = {
          ...next,
          approval: null,
          audit: append(next, {
            timestamp: action.at,
            type: 'approval-invalidated',
            outcome: 'invalidated',
            detail: 'Approval invalidated because the reconciliation review was withdrawn.',
            runId: run.id
          })
        }
      }
      return next
    }
    case 'invalidate': {
      const run = state.run
      if (!run) return state
      const names = runFileNames(run).map(n => n.toLowerCase())
      const affected =
        action.fileNames === 'all' || action.fileNames.some(n => names.includes(n.toLowerCase()))
      if (!affected) return state
      let next: WorkflowState = { ...state, run: null, runWithdrawn: true }
      next = {
        ...next,
        audit: append(next, {
          timestamp: action.at,
          type: 'reconciliation-withdrawn',
          outcome: 'withdrawn',
          detail: `Reconciliation run ${run.id} withdrawn: ${action.reason}`,
          runId: run.id,
          fileNames: action.fileNames === 'all' ? undefined : action.fileNames
        })
      }
      if (state.approval) {
        next = {
          ...next,
          approval: null,
          audit: append(next, {
            timestamp: action.at,
            type: 'approval-invalidated',
            outcome: 'invalidated',
            detail: `Approval invalidated: ${action.reason}`,
            runId: state.approval.runId
          })
        }
      }
      return next
    }
    case 'approval-dialog-opened':
      return {
        ...state,
        audit: append(state, {
          timestamp: action.at,
          type: 'approval-dialog-opened',
          outcome: 'opened',
          detail: 'Approval summary opened.',
          runId: state.run?.id
        })
      }
    case 'approval-cancelled':
      return {
        ...state,
        audit: append(state, {
          timestamp: action.at,
          type: 'approval-cancelled',
          outcome: 'cancelled',
          detail: 'Approval dialog closed without approving. Nothing was written.',
          runId: state.run?.id
        })
      }
    case 'approval-submitted': {
      // Every prerequisite is recomputed here from the reducer's own run. Nothing the caller
      // supplies is treated as a decision. Refusals never throw and never change approval state.
      const run = state.run
      const refuse = (why: string): WorkflowState => ({
        ...state,
        audit: append(state, {
          timestamp: action.at,
          type: 'approval-refused',
          outcome: 'refused',
          detail: `Approval refused: ${why}`,
          runId: run?.id
        })
      })
      if (typeof action.phrase !== 'string' || !validateConfirmationPhrase(action.phrase)) {
        return refuse('the confirmation phrase did not exactly match.')
      }
      if (!run) {
        return refuse('there is no current reconciliation run. It may have been withdrawn.')
      }
      if (action.submittedRunId !== run.id) {
        return refuse('the submission was for a different or withdrawn reconciliation run.')
      }
      const ctx = action.context
      const contextOk = !!ctx && Array.isArray(ctx.files) && ctx.confirmations instanceof Map
      if (!contextOk) return refuse('the source and mapping context was missing or malformed.')
      const eligibility = evaluateApprovalEligibility({
        files: ctx.files,
        confirmations: ctx.confirmations,
        run
      })
      if (!eligibility.eligible || eligibility.bindingKey === null) {
        return refuse(`prerequisites are not met. ${eligibility.reasons.join(' ')}`)
      }
      if (
        typeof action.submittedBindingKey !== 'string' ||
        action.submittedBindingKey !== eligibility.bindingKey
      ) {
        return refuse('the reviewed summary does not match the current reconciliation snapshot.')
      }
      // Repeated submission of an approval that is already recorded: no second event.
      if (state.approval && state.approval.bindingKey === eligibility.bindingKey) return state
      const approval: RecordedApproval = {
        runId: run.id,
        bindingKey: eligibility.bindingKey,
        recordedAt: action.at,
        status: 'approved-not-committed'
      }
      return {
        ...state,
        approval,
        audit: append(state, {
          timestamp: action.at,
          type: 'approval-recorded',
          outcome: 'approved-not-committed',
          detail: `Explicit approval recorded in session memory for reconciliation run ${run.id}. Not persisted. No migration commit was performed.`,
          runId: run.id,
          fileNames: runFileNames(run)
        })
      }
    }
  }
}
