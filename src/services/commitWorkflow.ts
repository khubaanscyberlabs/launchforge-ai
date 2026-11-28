/**
 * Commit authorization and result presentation for the approved migration (06B-03).
 *
 * Commit is a separate, deliberate user action after explicit approval. Eligibility is always
 * recomputed from current application state; nothing here trusts a caller-supplied flag.
 */

import type {
  MigrationCommitResult,
  ReconciliationRun,
  RecordedApproval,
  SourceFileBytes
} from '@/types/approval'
import type { ReconTable } from '@/types/reconciliation'
import type { ParsedFile } from '@/types/schema'
import { evaluateApprovalEligibility, isApprovalCurrent } from './approvalGate'
import type { ApprovalContext, CommitState } from './approvalGate'
import { RECON_TABLES } from './reconciliation'
import { DEMO_STORE_NAME } from './storage/demoStoreSchema'

export const DEMO_STORE_DESTINATION = `Browser-local IndexedDB database "${DEMO_STORE_NAME}" in this browser profile only. No customer or production database is involved.`

/** Original bytes for exactly the ParsedFile objects the run was approved with. */
export function sourcesForRun(
  run: ReconciliationRun | null,
  sourceBytes: Map<ParsedFile, Uint8Array>
): { sources: Partial<Record<ReconTable, SourceFileBytes>>; missing: ReconTable[] } {
  const sources: Partial<Record<ReconTable, SourceFileBytes>> = {}
  const missing: ReconTable[] = []
  for (const table of RECON_TABLES) {
    const file = run?.snapshot[table]?.file
    // Looked up by object identity: a same-name replacement never inherits these bytes.
    const bytes = file ? sourceBytes.get(file) : undefined
    if (file && bytes && bytes.byteLength > 0) sources[table] = { fileName: file.fileName, bytes }
    else missing.push(table)
  }
  return { sources, missing }
}

export interface CommitEligibilityContext extends ApprovalContext {
  approval: RecordedApproval | null
  sourceBytes: Map<ParsedFile, Uint8Array>
  commit: CommitState
}

export interface CommitEligibility {
  canCommit: boolean
  reasons: string[]
  bindingKey: string | null
}

export function evaluateCommitEligibility(ctx: CommitEligibilityContext): CommitEligibility {
  const eligibility = evaluateApprovalEligibility(ctx)
  const reasons = [...eligibility.reasons]
  if (eligibility.eligible) {
    if (!ctx.approval) reasons.push('Record explicit approval first by typing APPROVE MIGRATION.')
    else if (!isApprovalCurrent(ctx.approval, eligibility)) {
      reasons.push(
        'The recorded approval does not match the current reconciliation. Approve again.'
      )
    }
  }
  const { missing } = sourcesForRun(ctx.run, ctx.sourceBytes)
  if (ctx.run && missing.length > 0) {
    reasons.push(
      `Original source bytes are not available for ${missing.map(t => `${t}.dbf`).join(', ')}. Load the files again.`
    )
  }
  if (ctx.commit.status === 'in-progress')
    reasons.push('A migration commit is already in progress.')
  const completed =
    ctx.commit.status === 'finished' &&
    ctx.commit.result?.ok === true &&
    ctx.commit.bindingKey !== null &&
    ctx.commit.bindingKey === eligibility.bindingKey
  if (completed) reasons.push('This approved snapshot has already been committed.')
  return { canCommit: reasons.length === 0, reasons, bindingKey: eligibility.bindingKey }
}

export type CommitResultKind =
  | 'committed'
  | 'duplicate'
  | 'failed-before-commit'
  | 'failed-during-transaction'
  | 'verification-failed-after-commit'
  | 'duplicate-verification-failed'
  | 'outcome-unknown'

export interface CommitResultView {
  kind: CommitResultKind
  title: string
  /** What happened to stored data, stated plainly. */
  dataStatement: string
  detail: string
  isError: boolean
}

/** Classifies an adapter result. `null` means the adapter threw: the outcome is unknown. */
export function describeCommitResult(result: MigrationCommitResult | null): CommitResultView {
  if (result === null) {
    return {
      kind: 'outcome-unknown',
      title: 'Commit outcome unknown',
      dataStatement:
        'The storage operation ended unexpectedly. It is not known whether the transaction committed. Do not assume success.',
      detail: '',
      isError: true
    }
  }
  if (result.ok && result.outcome === 'committed') {
    return {
      kind: 'committed',
      title: 'Migration committed',
      dataStatement:
        'The complete migration transaction committed and read-back verification succeeded.',
      detail: '',
      isError: false
    }
  }
  if (result.ok) {
    return {
      kind: 'duplicate',
      title: 'Duplicate import: no new records written',
      dataStatement:
        'An identical import already exists in the demo store. No new records were written.',
      detail: '',
      isError: false
    }
  }
  if (result.phase === 'after-commit') {
    const committed = result.transactionOutcome === 'committed'
    return {
      kind: committed ? 'verification-failed-after-commit' : 'duplicate-verification-failed',
      title: committed
        ? 'Committed, but read-back verification failed'
        : 'Existing import failed verification',
      dataStatement: committed
        ? 'The transaction committed and its records may remain stored, but read-back integrity verification failed. Nothing was rolled back.'
        : 'An identical import already existed. Nothing new was written, but the stored import failed read-back integrity verification.',
      detail: result.error,
      isError: true
    }
  }
  if (result.phase === 'transaction') {
    return {
      kind: 'failed-during-transaction',
      title: 'Commit failed during the transaction',
      dataStatement: 'The storage transaction was aborted and rolled back. Nothing was written.',
      detail: result.error,
      isError: true
    }
  }
  return {
    kind: 'failed-before-commit',
    title: 'Commit failed before any write',
    dataStatement: 'The commit did not reach the storage transaction. Nothing was written.',
    detail: result.error,
    isError: true
  }
}

// ---------------------------------------------------------------------------------------------
// State-aware workflow wording (06B-07-40)
// ---------------------------------------------------------------------------------------------

/**
 * Where the current reconciliation sits in review, approval and commit. Derived only from live
 * state; it never reads or rewrites audit events, which stay as historical records.
 */
export type WorkflowStage =
  | 'review-pending'
  | 'review-acknowledged'
  | 'approval-recorded'
  | 'commit-running'
  | 'commit-successful'
  | 'duplicate-import'
  | 'commit-failed'
  | 'commit-verification-failed'
  | 'commit-outcome-unknown'

export interface WorkflowStageInput {
  reviewed: boolean
  /** True only when the recorded approval matches the current data (isApprovalCurrent). */
  approved: boolean
  commit: CommitState
  /** True when the commit attempt was made for the binding key that is current now. */
  commitForCurrent: boolean
}

const RESULT_STAGE: Record<CommitResultKind, WorkflowStage> = {
  committed: 'commit-successful',
  duplicate: 'duplicate-import',
  'failed-before-commit': 'commit-failed',
  'failed-during-transaction': 'commit-failed',
  'verification-failed-after-commit': 'commit-verification-failed',
  'duplicate-verification-failed': 'commit-verification-failed',
  'outcome-unknown': 'commit-outcome-unknown'
}

export function deriveWorkflowStage(input: WorkflowStageInput): WorkflowStage {
  if (input.approved && input.commitForCurrent) {
    if (input.commit.status === 'in-progress') return 'commit-running'
    if (input.commit.status === 'finished') {
      return RESULT_STAGE[describeCommitResult(input.commit.result).kind]
    }
  }
  if (input.approved) return 'approval-recorded'
  return input.reviewed ? 'review-acknowledged' : 'review-pending'
}

export interface WorkflowStageText {
  /** Commit clause of the Migration Approval status line. */
  commitLine: string
  /** Scope statement under the reconciliation result. Describes the result, not the approval. */
  reconciliationBanner: string
  /** Shown after the review checkbox is ticked. */
  reviewNote: string
  /** Confirmation inside the approval dialog once approval is recorded. */
  dialogApprovalNote: (runId: number) => string
}

const NOT_APPROVAL =
  'This reconciliation result is a report only; reviewing it is not migration approval.'

export const WORKFLOW_STAGE_TEXT: Record<WorkflowStage, WorkflowStageText> = {
  'review-pending': {
    commitLine: 'Migration commit: not performed.',
    reconciliationBanner:
      'Migration approval: not performed. This result is not an approved migration.',
    reviewNote: '',
    dialogApprovalNote: id => `Approval recorded in session memory for reconciliation run ${id}.`
  },
  'review-acknowledged': {
    commitLine: 'Migration commit: not performed.',
    reconciliationBanner:
      'Migration approval: not performed. This result is not an approved migration.',
    reviewNote: 'Review acknowledged in memory. No migration has been approved or performed.',
    dialogApprovalNote: id => `Approval recorded in session memory for reconciliation run ${id}.`
  },
  'approval-recorded': {
    commitLine: 'Migration commit: not performed.',
    reconciliationBanner: `Migration approval: recorded in session memory for this reconciliation. Commit pending. ${NOT_APPROVAL}`,
    reviewNote:
      'Review acknowledged in memory. Approval has been recorded in this session. The migration commit is pending.',
    dialogApprovalNote: id =>
      `Approval recorded in session memory for reconciliation run ${id}. It is not persisted, and no migration has been committed. Commit pending.`
  },
  'commit-running': {
    commitLine: 'Migration commit: in progress.',
    reconciliationBanner: `Migration approval: recorded. Commit running. ${NOT_APPROVAL}`,
    reviewNote:
      'Review acknowledged in memory. Approval has been recorded and the migration commit is running.',
    dialogApprovalNote: id =>
      `Approval recorded in session memory for reconciliation run ${id}. The migration commit is running.`
  },
  'commit-successful': {
    commitLine: 'Migration commit: succeeded and read-back verified.',
    reconciliationBanner: `Migration approval: recorded. Commit successful. ${NOT_APPROVAL}`,
    reviewNote:
      'Review acknowledged in memory. Approval was recorded and the migration commit succeeded for this reconciliation.',
    dialogApprovalNote: id =>
      `Approval recorded in session memory for reconciliation run ${id}. The migration commit succeeded; see the result below.`
  },
  'duplicate-import': {
    commitLine: 'Migration commit: duplicate import, no new records written.',
    reconciliationBanner: `Migration approval: recorded. Duplicate import: an identical import already exists and no new records were written. ${NOT_APPROVAL}`,
    reviewNote:
      'Review acknowledged in memory. Approval was recorded. The import was a duplicate and no new records were written.',
    dialogApprovalNote: id =>
      `Approval recorded in session memory for reconciliation run ${id}. The commit found an identical existing import and wrote no new records.`
  },
  'commit-failed': {
    commitLine: 'Migration commit: failed. Nothing was written.',
    reconciliationBanner: `Migration approval: recorded. Commit failed and nothing was written. ${NOT_APPROVAL}`,
    reviewNote:
      'Review acknowledged in memory. Approval was recorded, but the migration commit failed and nothing was written.',
    dialogApprovalNote: id =>
      `Approval recorded in session memory for reconciliation run ${id}. The commit failed and nothing was written; see the result below.`
  },
  'commit-verification-failed': {
    commitLine:
      'Migration commit: read-back verification failed. See the result for what was stored.',
    reconciliationBanner: `Migration approval: recorded. Commit verification failed; see Migration Approval for what was stored. ${NOT_APPROVAL}`,
    reviewNote:
      'Review acknowledged in memory. Approval was recorded, but read-back verification of the commit failed. See Migration Approval.',
    dialogApprovalNote: id =>
      `Approval recorded in session memory for reconciliation run ${id}. Read-back verification failed; see the result below.`
  },
  'commit-outcome-unknown': {
    commitLine: 'Migration commit: outcome unknown. Do not assume success.',
    reconciliationBanner: `Migration approval: recorded. Commit outcome unknown. ${NOT_APPROVAL}`,
    reviewNote:
      'Review acknowledged in memory. Approval was recorded, but the commit outcome is unknown. Do not assume success.',
    dialogApprovalNote: id =>
      `Approval recorded in session memory for reconciliation run ${id}. The commit outcome is unknown; do not assume success.`
  }
}
