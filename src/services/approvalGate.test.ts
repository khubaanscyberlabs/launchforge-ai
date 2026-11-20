import { beforeAll, describe, expect, it } from 'vitest'
import {
  APPROVAL_PHRASE,
  COMMIT_UNAVAILABLE_REASON,
  approvalBindingKey,
  buildCommitRequest,
  buildMigrationSummary,
  evaluateApprovalEligibility,
  initialWorkflowState,
  isApprovalCurrent,
  isRunCurrent,
  validateConfirmationPhrase,
  workflowReducer
} from './approvalGate'
import type { WorkflowState } from './approvalGate'
import { RECON_TABLES, reconcile } from './reconciliation'
import type { ReconciliationInput } from './reconciliation'
import { parseSampleFiles } from '@/test/fixtures/parsedSample'
import { confirmFile } from '@/test/fixtures/previewFixtures'
import type { ReconciliationRun } from '@/types/approval'
import type { ConfirmedMapping } from '@/types/mapping'
import type { ParsedFile } from '@/types/schema'

let sample: ParsedFile[]
beforeAll(async () => {
  sample = await parseSampleFiles()
})

interface Ctx {
  files: ParsedFile[]
  confirmations: Map<ParsedFile, ConfirmedMapping>
}
const setup = (): Ctx => {
  const files = RECON_TABLES.map(t => ({
    ...(sample.find(f => f.fileName === `${t}.dbf`) as ParsedFile),
    origin: 'bundled-synthetic' as const
  }))
  return { files, confirmations: new Map(files.map(f => [f, confirmFile(f)])) }
}
const snapshotOf = (ctx: Ctx): ReconciliationRun['snapshot'] => {
  const snap: ReconciliationRun['snapshot'] = {}
  for (const t of RECON_TABLES) {
    const f = ctx.files.find(x => x.fileName === `${t}.dbf`) as ParsedFile
    const c = ctx.confirmations.get(f) as ConfirmedMapping
    snap[t] = { file: f, signature: c.signature, mapping: c }
  }
  return snap
}
const inputOf = (ctx: Ctx): ReconciliationInput =>
  Object.fromEntries(
    RECON_TABLES.map(t => [
      t,
      ctx.confirmations.get(ctx.files.find(f => f.fileName === `${t}.dbf`) as ParsedFile)
    ])
  )

const ranState = (ctx: Ctx, reviewed = false): WorkflowState => {
  let s = workflowReducer(initialWorkflowState, {
    type: 'run-completed',
    at: 'T1',
    result: reconcile(inputOf(ctx)),
    snapshot: snapshotOf(ctx)
  })
  if (reviewed) s = workflowReducer(s, { type: 'review-set', at: 'T2', reviewed: true })
  return s
}
const eligibilityOf = (ctx: Ctx, s: WorkflowState) =>
  evaluateApprovalEligibility({ ...ctx, run: s.run })
/** What the UI submits: the phrase, the reviewed run id and key, and raw context. */
const submission = (ctx: Ctx, s: WorkflowState, phrase = APPROVAL_PHRASE, at = 'T3') => ({
  type: 'approval-submitted' as const,
  at,
  phrase,
  submittedRunId: s.run?.id ?? null,
  submittedBindingKey: eligibilityOf(ctx, s).bindingKey,
  context: { files: ctx.files, confirmations: ctx.confirmations }
})
const approve = (ctx: Ctx, s: WorkflowState, phrase = APPROVAL_PHRASE) =>
  workflowReducer(s, submission(ctx, s, phrase))

describe('confirmation phrase', () => {
  it('accepts only the exact case-sensitive phrase', () => {
    expect(validateConfirmationPhrase('APPROVE MIGRATION')).toBe(true)
    for (const bad of [
      '',
      'approve migration',
      'Approve Migration',
      'APPROVE migration',
      'APPROVE MIGRATION ',
      ' APPROVE MIGRATION',
      'APPROVE  MIGRATION',
      'APPROVE\tMIGRATION',
      'APPROVE MIGRATION\n',
      'APPROVE MIGRATIO',
      'APPROVE',
      'APPROVEMIGRATION',
      'APPROVE MIGRATION.',
      'APPROVE\u00a0MIGRATION',
      'АPPROVE MIGRATION' // Cyrillic А
    ]) {
      expect(validateConfirmationPhrase(bad)).toBe(false)
    }
  })
})

describe('eligibility', () => {
  it('requires a run, all five mappings, a current snapshot and review acknowledgment', () => {
    const ctx = setup()
    expect(evaluateApprovalEligibility({ ...ctx, run: null }).reasons.join(' ')).toMatch(
      /Run reconciliation first/
    )
    const notReviewed = eligibilityOf(ctx, ranState(ctx))
    expect(notReviewed.eligible).toBe(false)
    expect(notReviewed.reasons).toEqual([
      'Acknowledge "I have reviewed the reconciliation" first. This is not approval.'
    ])
    const ok = eligibilityOf(ctx, ranState(ctx, true))
    expect(ok).toMatchObject({ eligible: true, reasons: [] })
    expect(ok.bindingKey).toBeTruthy()
  })

  it('refuses when a mapping is missing', () => {
    const ctx = setup()
    const s = ranState(ctx, true)
    ctx.confirmations.delete(ctx.files[2])
    const e = eligibilityOf(ctx, s)
    expect(e.eligible).toBe(false)
    expect(e.reasons.join(' ')).toMatch(/Mappings not confirmed: purchases\.dbf/)
    expect(e.reasons.join(' ')).toMatch(/out of date/)
    expect(e.bindingKey).toBeNull()
  })

  it('refuses failed and blocked results and any errors, blockers or broken invariants', () => {
    const ctx = setup()
    const base = ranState(ctx, true).run as ReconciliationRun
    const variants: [string, Partial<ReconciliationRun['result']>, RegExp][] = [
      ['failed', { status: 'failed' }, /status is failed/],
      ['blocked', { status: 'blocked', blockers: ['x'] }, /status is blocked/],
      [
        'error exception',
        { exceptions: [{ code: 'X', severity: 'error', message: 'm' }] },
        /error-level/
      ],
      ['invariant', { invariantHolds: false }, /invariant/],
      ['invariant unknown', { invariantHolds: null }, /invariant/],
      ['incomplete', { aggregate: { ...base.result.aggregate!, complete: false } }, /incomplete/]
    ]
    for (const [, patch, reason] of variants) {
      const run = { ...base, result: { ...base.result, ...patch } }
      const e = evaluateApprovalEligibility({ ...ctx, run })
      expect(e.eligible).toBe(false)
      expect(e.reasons.join(' ')).toMatch(reason)
    }
  })

  it('treats passed-with-warnings as eligible once reviewed (warnings are not blocking)', () => {
    const ctx = setup()
    const s = ranState(ctx, true)
    expect(s.run!.result.status).toBe('passed-with-warnings')
    expect(eligibilityOf(ctx, s).eligible).toBe(true)
  })
})

describe('binding to the exact snapshot', () => {
  it('is current only for the same file objects, mapping objects and signatures', () => {
    const ctx = setup()
    const run = ranState(ctx).run as ReconciliationRun
    expect(isRunCurrent(run, ctx.files, ctx.confirmations)).toBe(true)
    const replaced = [...ctx.files]
    replaced[0] = { ...replaced[0] }
    expect(isRunCurrent(run, replaced, ctx.confirmations)).toBe(false)
    const reconfirmed = new Map(ctx.confirmations)
    reconfirmed.set(ctx.files[1], { ...(ctx.confirmations.get(ctx.files[1]) as ConfirmedMapping) })
    expect(isRunCurrent(run, ctx.files, reconfirmed)).toBe(false) // equal content, different object
    const resigned = new Map(ctx.confirmations)
    resigned.set(ctx.files[1], {
      ...(ctx.confirmations.get(ctx.files[1]) as ConfirmedMapping),
      signature: 'other'
    })
    expect(isRunCurrent(run, ctx.files, resigned)).toBe(false)
  })

  it('gives every run its own key, so a new reconciliation never inherits an approval', () => {
    const ctx = setup()
    const a = ranState(ctx).run as ReconciliationRun
    const b = workflowReducer(ranState(ctx), {
      type: 'run-completed',
      at: 'T9',
      result: reconcile(inputOf(ctx)),
      snapshot: snapshotOf(ctx)
    }).run as ReconciliationRun
    expect(b.id).toBe(a.id + 1)
    expect(approvalBindingKey(a, ctx.files, ctx.confirmations)).not.toBe(
      approvalBindingKey(b, ctx.files, ctx.confirmations)
    )
  })
})

describe('workflow reducer', () => {
  it('records approval only for the exact phrase on an eligible, current run', () => {
    const ctx = setup()
    const s = approve(ctx, ranState(ctx, true))
    expect(s.approval).toMatchObject({
      runId: 1,
      status: 'approved-not-committed',
      recordedAt: 'T3'
    })
    expect(isApprovalCurrent(s.approval, eligibilityOf(ctx, s))).toBe(true)
    expect(s.audit.map(e => e.type)).toEqual([
      'reconciliation-run',
      'review-acknowledged',
      'approval-recorded'
    ])
    expect(s.audit[2].detail).toMatch(/Not persisted\. No migration commit was performed\./)
  })

  it.each(['approve migration', 'APPROVE MIGRATION ', ' APPROVE MIGRATION', 'APPROVE', ''])(
    'refuses approval for %j and records the refusal',
    phrase => {
      const ctx = setup()
      const s = approve(ctx, ranState(ctx, true), phrase)
      expect(s.approval).toBeNull()
      expect(s.audit.at(-1)).toMatchObject({ type: 'approval-refused', outcome: 'refused' })
    }
  )

  it('refuses approval before review, even with the correct phrase', () => {
    const ctx = setup()
    const s = approve(ctx, ranState(ctx, false))
    expect(s.approval).toBeNull()
    expect(s.audit.at(-1)?.type).toBe('approval-refused')
  })

  it('refuses a forged eligibility for a different run', () => {
    const ctx = setup()
    const s = ranState(ctx, true)
    const out = workflowReducer(s, {
      ...submission(ctx, s),
      submittedRunId: 999,
      submittedBindingKey: JSON.stringify([999])
    })
    expect(out.approval).toBeNull()
  })

  it('refuses review acknowledgment of failed or blocked runs', () => {
    const ctx = setup()
    const failed = workflowReducer(initialWorkflowState, {
      type: 'run-completed',
      at: 'T',
      result: { ...reconcile(inputOf(ctx)), status: 'failed' },
      snapshot: snapshotOf(ctx)
    })
    expect(
      workflowReducer(failed, { type: 'review-set', at: 'T', reviewed: true }).run!.reviewed
    ).toBe(false)
  })

  it('invalidates the run and approval when an involved file changes, and records why', () => {
    const ctx = setup()
    const s = approve(ctx, ranState(ctx, true))
    const out = workflowReducer(s, {
      type: 'invalidate',
      at: 'T4',
      reason: 'mapping edited.',
      fileNames: ['payments.dbf']
    })
    expect(out.run).toBeNull()
    expect(out.runWithdrawn).toBe(true)
    expect(out.approval).toBeNull()
    expect(out.audit.slice(-2).map(e => [e.type, e.outcome])).toEqual([
      ['reconciliation-withdrawn', 'withdrawn'],
      ['approval-invalidated', 'invalidated']
    ])
  })

  it('ignores changes to files that are not part of the run', () => {
    const ctx = setup()
    const s = approve(ctx, ranState(ctx, true))
    const out = workflowReducer(s, {
      type: 'invalidate',
      at: 'T4',
      reason: 'other file.',
      fileNames: ['simple.dbf']
    })
    expect(out).toBe(s)
  })

  it('withdrawing the review invalidates the approval', () => {
    const ctx = setup()
    const s = approve(ctx, ranState(ctx, true))
    const out = workflowReducer(s, { type: 'review-set', at: 'T5', reviewed: false })
    expect(out.approval).toBeNull()
    expect(out.audit.slice(-2).map(e => e.type)).toEqual([
      'review-withdrawn',
      'approval-invalidated'
    ])
  })

  it('a new reconciliation supersedes and invalidates an approval', () => {
    const ctx = setup()
    const s = approve(ctx, ranState(ctx, true))
    const out = workflowReducer(s, {
      type: 'run-completed',
      at: 'T6',
      result: reconcile(inputOf(ctx)),
      snapshot: snapshotOf(ctx)
    })
    expect(out.approval).toBeNull()
    expect(out.run!.reviewed).toBe(false)
    expect(out.audit.slice(-2).map(e => e.type)).toEqual([
      'approval-invalidated',
      'reconciliation-run'
    ])
  })

  it('records cancel and open events and never a commit event', () => {
    const ctx = setup()
    let s = ranState(ctx, true)
    s = workflowReducer(s, { type: 'approval-dialog-opened', at: 'T7' })
    s = workflowReducer(s, { type: 'approval-cancelled', at: 'T8' })
    expect(s.audit.slice(-2).map(e => e.type)).toEqual([
      'approval-dialog-opened',
      'approval-cancelled'
    ])
    expect(s.audit.at(-1)?.detail).toMatch(/Nothing was written/)
    expect(s.approval).toBeNull()
    expect(s.audit.some(e => /commit/.test(e.type) || /success/.test(e.outcome))).toBe(false)
  })

  it('is pure: replaying an action (StrictMode) yields equal state and no duplicate events', () => {
    const ctx = setup()
    const s = ranState(ctx, true)
    const action = submission(ctx, s)
    expect(workflowReducer(s, action)).toEqual(workflowReducer(s, action))
    expect(workflowReducer(s, action).audit).toHaveLength(s.audit.length + 1)
  })
})

describe('summary and commit boundary', () => {
  it('summarises the exact files, counts, totals, provenance and target', () => {
    const ctx = setup()
    const run = ranState(ctx, true).run as ReconciliationRun
    const summary = buildMigrationSummary(run)
    expect(summary.tables.map(t => t.fileName)).toEqual([
      'products.dbf',
      'suppliers.dbf',
      'purchases.dbf',
      'payments.dbf',
      'supplier_credits.dbf'
    ])
    expect(
      summary.tables.map(t => [t.acceptedRecords, t.excludedRecords, t.rejectedRecords])
    ).toEqual([
      [60, 0, 0],
      [24, 0, 0],
      [120, 0, 0],
      [120, 0, 0],
      [23, 0, 0]
    ])
    expect(summary.totals).toEqual({
      totalPurchases: run.result.aggregate!.totalPurchases,
      totalPayments: run.result.aggregate!.totalPayments,
      totalCredits: run.result.aggregate!.totalCredits,
      outstandingBalance: run.result.aggregate!.outstandingBalance
    })
    expect(summary.supplierCount).toBe(24)
    expect(summary.warnings).toHaveLength(2)
    expect(summary.errors).toEqual([])
    for (const t of summary.tables) {
      expect(t).toMatchObject({
        fileOrigin: 'bundled-synthetic',
        denomination: 'minor-units',
        denominationSource: 'synthetic-schema-match',
        confirmedAt: null
      })
      expect(t.provenance.every(g => g.label === 'Deterministic' && g.aiAssisted === 0)).toBe(true)
    }
    const credits = summary.tables.find(t => t.table === 'supplier_credits')!
    expect(credits.provenance.find(g => g.group === 'identifier')!.fields).toContain('CREDIT_ID')
    expect(credits.provenance.find(g => g.group === 'monetary')!.fields).toEqual(['CRED_AMT'])
    expect(summary.target).toMatchObject({ kind: 'browser-indexeddb', available: false })
    expect(summary.target.description).toMatch(/No customer or production database/)
  })

  it('reports AI-assisted provenance per field group when present', () => {
    const ctx = setup()
    const run = ranState(ctx, true).run as ReconciliationRun
    const products = run.snapshot.products!
    const fields = products.mapping.table.fields.map(f =>
      f.mapping.legacyField.name === 'PROD_NAME'
        ? { ...f, mapping: { ...f.mapping, provenance: 'ai-assisted' as const } }
        : f
    )
    const mixed = {
      ...run,
      snapshot: {
        ...run.snapshot,
        products: {
          ...products,
          mapping: { ...products.mapping, table: { ...products.mapping.table, fields } }
        }
      }
    }
    const general = buildMigrationSummary(mixed).tables[0].provenance.find(
      g => g.group === 'general'
    )!
    expect(general.label).toBe('Mixed (AI-assisted and Deterministic)')
    expect(general.aiAssisted).toBe(1)
  })

  it('refuses to build a commit request without a current approval', () => {
    const ctx = setup()
    const s = ranState(ctx, true)
    expect(() => buildCommitRequest(null, { ...ctx, run: s.run }, 'T')).toThrow(
      /No current explicit approval/
    )
    const approved = approve(ctx, s)
    const req = buildCommitRequest(approved.approval, { ...ctx, run: approved.run }, 'T')
    expect(req.tables).toHaveLength(5)
    expect(req.report.status).toBe('passed-with-warnings')
    // A replaced file makes the same approval unusable.
    const files = [...ctx.files]
    files[0] = { ...files[0] }
    expect(() =>
      buildCommitRequest(
        approved.approval,
        { files, confirmations: ctx.confirmations, run: approved.run },
        'T'
      )
    ).toThrow()
  })

  // 06B-03 contract: Commit is conditionally authorized, never available by default.
  it('states the conditional commit requirements and that nothing is written without a click', () => {
    expect(COMMIT_UNAVAILABLE_REASON).toMatch(/reviewed and explicitly approved/)
    expect(COMMIT_UNAVAILABLE_REASON).toMatch(/all five original source files are available/)
    expect(COMMIT_UNAVAILABLE_REASON).toMatch(/no commit is running/)
    expect(COMMIT_UNAVAILABLE_REASON).toMatch(/Nothing is written until you click Commit\./)
  })
})
