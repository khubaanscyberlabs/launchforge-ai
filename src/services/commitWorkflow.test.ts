import { IDBFactory } from 'fake-indexeddb'
import { beforeAll, describe, expect, it } from 'vitest'
import { IDLE_COMMIT, approvalBindingKey, workflowReducer } from './approvalGate'
import type { WorkflowState } from './approvalGate'
import { describeCommitResult, evaluateCommitEligibility, sourcesForRun } from './commitWorkflow'
import {
  createIndexedDbMigrationAdapter,
  verificationFailureResult
} from './storage/migrationCommit'
import { sha256Hex } from './storage/sourceIdentity'
import { generateSyntheticDataset } from './syntheticData'
import { buildApprovedWorkflow } from '@/test/fixtures/approvedMigration'
import type { ApprovedWorkflow } from '@/test/fixtures/approvedMigration'
import type { MigrationCommitResult } from '@/types/approval'
import type { ReconTable } from '@/types/reconciliation'
import type { ParsedFile } from '@/types/schema'

let w: ApprovedWorkflow
beforeAll(async () => {
  w = await buildApprovedWorkflow()
})

const bytesOf = (wf: ApprovedWorkflow) =>
  new Map(
    wf.files.map(f => [
      f,
      wf.sources[f.fileName.replace('.dbf', '') as ReconTable].bytes as Uint8Array
    ])
  )
const ctxOf = (
  wf: ApprovedWorkflow,
  over: Partial<Parameters<typeof evaluateCommitEligibility>[0]> = {}
) => ({
  files: wf.files,
  confirmations: wf.confirmations,
  run: wf.state.run,
  approval: wf.state.approval,
  sourceBytes: bytesOf(wf),
  commit: IDLE_COMMIT,
  ...over
})
const start = (s: WorkflowState, attemptId = 1) =>
  workflowReducer(s, {
    type: 'commit-started',
    at: 'T10',
    attemptId,
    runId: s.run!.id,
    bindingKey: approvalBindingKey(s.run!, w.files, w.confirmations)!
  })

describe('commit eligibility', () => {
  it('allows Commit only for an exact, current, explicit approval with all five byte snapshots', () => {
    expect(evaluateCommitEligibility(ctxOf(w))).toMatchObject({ canCommit: true, reasons: [] })
  })

  it('blocks when original bytes are missing, partial, or belong to a different object', () => {
    expect(
      evaluateCommitEligibility(ctxOf(w, { sourceBytes: new Map() })).reasons.join(' ')
    ).toMatch(
      /Original source bytes are not available for products\.dbf, suppliers\.dbf, purchases\.dbf, payments\.dbf, supplier_credits\.dbf/
    )
    const partial = bytesOf(w)
    partial.delete(w.files[3])
    expect(evaluateCommitEligibility(ctxOf(w, { sourceBytes: partial }))).toMatchObject({
      canCommit: false
    })
    // Same name, different object: a replacement never inherits bytes.
    const lookalike = new Map([...bytesOf(w)].map(([f, b]) => [{ ...f } as ParsedFile, b]))
    expect(evaluateCommitEligibility(ctxOf(w, { sourceBytes: lookalike })).canCommit).toBe(false)
    const empty = bytesOf(w)
    empty.set(w.files[0], new Uint8Array(0))
    expect(evaluateCommitEligibility(ctxOf(w, { sourceBytes: empty })).canCommit).toBe(false)
  })

  it('blocks a missing mapping, an unreviewed run and an unapproved run', async () => {
    const confirmations = new Map(w.confirmations)
    confirmations.delete(w.files[2])
    expect(evaluateCommitEligibility(ctxOf(w, { confirmations })).reasons.join(' ')).toMatch(
      /Mappings not confirmed: purchases\.dbf/
    )
    const unreviewed = await buildApprovedWorkflow({ review: false })
    expect(evaluateCommitEligibility(ctxOf(unreviewed)).reasons.join(' ')).toMatch(/Acknowledge/)
    const unapproved = await buildApprovedWorkflow({ approve: false })
    expect(evaluateCommitEligibility(ctxOf(unapproved)).reasons.join(' ')).toMatch(
      /Record explicit approval first/
    )
  })

  it('blocks a stale approval (forged binding, other run, or replaced file in the context)', () => {
    const forged = { ...w.state.approval!, bindingKey: 'x' }
    expect(evaluateCommitEligibility(ctxOf(w, { approval: forged })).reasons.join(' ')).toMatch(
      /does not match the current reconciliation/
    )
    const files = [...w.files]
    files[1] = { ...files[1] }
    expect(evaluateCommitEligibility(ctxOf(w, { files })).canCommit).toBe(false)
  })

  it('blocks while a commit is in progress and after this snapshot was committed', () => {
    const running = start(w.state)
    expect(evaluateCommitEligibility(ctxOf(w, { commit: running.commit })).reasons).toContain(
      'A migration commit is already in progress.'
    )
    const done = workflowReducer(running, {
      type: 'commit-finished',
      at: 'T11',
      attemptId: 1,
      result: {
        ok: true,
        outcome: 'committed',
        demoStoreId: 'id',
        recordCounts: {} as never,
        sourceSha256: {} as never
      }
    })
    expect(evaluateCommitEligibility(ctxOf(w, { commit: done.commit })).reasons).toContain(
      'This approved snapshot has already been committed.'
    )
    const failed = workflowReducer(running, {
      type: 'commit-finished',
      at: 'T11',
      attemptId: 1,
      result: { ok: false, code: 'aborted', phase: 'transaction', error: 'x' }
    })
    expect(evaluateCommitEligibility(ctxOf(w, { commit: failed.commit })).canCommit).toBe(true) // retry allowed
  })

  it('sourcesForRun returns the bytes of the exact approved objects', () => {
    const { sources, missing } = sourcesForRun(w.state.run, bytesOf(w))
    expect(missing).toEqual([])
    expect(Object.keys(sources).sort()).toEqual([
      'payments',
      'products',
      'purchases',
      'supplier_credits',
      'suppliers'
    ])
    expect(sources.payments!.bytes).toBe(w.sources.payments.bytes)
    expect(sourcesForRun(null, bytesOf(w)).missing).toHaveLength(5)
  })
})

describe('result classification', () => {
  const ev = { demoStoreId: 'lf-import-v1:abc', sourceSha256: {} as Record<ReconTable, string> }
  it.each<[string, MigrationCommitResult | null, string, RegExp, boolean]>([
    [
      'committed',
      {
        ok: true,
        outcome: 'committed',
        demoStoreId: 'i',
        recordCounts: {} as never,
        sourceSha256: {} as never
      },
      'committed',
      /committed and read-back verification succeeded/,
      false
    ],
    [
      'duplicate',
      {
        ok: true,
        outcome: 'duplicate',
        demoStoreId: 'i',
        recordCounts: {} as never,
        sourceSha256: {} as never
      },
      'duplicate',
      /No new records were written/,
      false
    ],
    [
      'before',
      {
        ok: false,
        code: 'not-approved',
        phase: 'before-transaction',
        error: 'Nothing was written.'
      },
      'failed-before-commit',
      /did not reach the storage transaction\. Nothing was written/,
      true
    ],
    [
      'transaction',
      { ok: false, code: 'quota-exceeded', phase: 'transaction', error: 'q' },
      'failed-during-transaction',
      /aborted and rolled back\. Nothing was written/,
      true
    ],
    [
      'after-commit',
      verificationFailureResult('committed', ['x'], ev),
      'verification-failed-after-commit',
      /committed and its records may remain stored.*Nothing was rolled back/,
      true
    ],
    [
      'after-duplicate',
      verificationFailureResult('duplicate', ['x'], ev),
      'duplicate-verification-failed',
      /Nothing new was written/,
      true
    ],
    [
      'unknown',
      null,
      'outcome-unknown',
      /not known whether the transaction committed\. Do not assume success/,
      true
    ]
  ])('%s', (_l, result, kind, statement, isError) => {
    const view = describeCommitResult(result)
    expect(view.kind).toBe(kind)
    expect(view.dataStatement).toMatch(statement)
    expect(view.isError).toBe(isError)
  })

  it('never says rolled back for data that committed', () => {
    const view = describeCommitResult(verificationFailureResult('committed', ['x'], ev))
    expect(view.dataStatement).not.toMatch(/(?<!Nothing )was rolled back|Nothing was written/)
    expect(view.dataStatement).toMatch(/Nothing was rolled back/)
  })
})

describe('commit reducer and audit events', () => {
  it('records start and success with the storage engine SHA-256 digests and no record values', async () => {
    const factory = new IDBFactory()
    const result = await createIndexedDbMigrationAdapter({ factory }).commit(w.request)
    const s1 = start(w.state)
    expect(s1.commit).toMatchObject({ status: 'in-progress', attemptId: 1, runId: w.state.run!.id })
    expect(s1.audit.at(-1)).toMatchObject({ type: 'commit-started', outcome: 'started' })
    const s2 = workflowReducer(s1, { type: 'commit-finished', at: 'T12', attemptId: 1, result })
    const event = s2.audit.at(-1)!
    expect(event).toMatchObject({ type: 'commit-succeeded', outcome: 'committed' })
    expect(event.detail).toMatch(
      /products 60, suppliers 24, purchases 120, payments 120, supplier_credits 23/
    )
    expect(event.importIdentity).toMatch(/^lf-import-v1:[0-9a-f]{64}$/)
    for (const t of [
      'products',
      'suppliers',
      'purchases',
      'payments',
      'supplier_credits'
    ] as const) {
      expect(event.sourceSha256![t]).toBe(await sha256Hex(w.sources[t].bytes))
    }
    const text = JSON.stringify(s2.audit)
    for (const s of generateSyntheticDataset().suppliers)
      expect(text).not.toContain(String(s.SUPP_NAME))
    expect(s2.commit.status).toBe('finished')
  })

  it('records duplicate, failure phases, verification failure and unknown outcomes accurately', () => {
    const ev = {
      demoStoreId: 'lf-import-v1:abc',
      sourceSha256: { products: 'a'.repeat(64) } as Record<ReconTable, string>
    }
    const cases: [MigrationCommitResult | null, string, string][] = [
      [
        {
          ok: true,
          outcome: 'duplicate',
          demoStoreId: 'i',
          recordCounts: {
            products: 1,
            suppliers: 1,
            purchases: 1,
            payments: 1,
            supplier_credits: 1
          },
          sourceSha256: {} as never
        },
        'commit-duplicate',
        'duplicate-no-op'
      ],
      [
        { ok: false, code: 'source-mismatch', phase: 'before-transaction', error: 'e' },
        'commit-failed',
        'failed-before-commit'
      ],
      [
        { ok: false, code: 'aborted', phase: 'transaction', error: 'e', ...ev },
        'commit-failed',
        'rolled-back'
      ],
      [
        verificationFailureResult('committed', ['m'], ev),
        'commit-verification-failed',
        'committed-verification-failed'
      ],
      [
        verificationFailureResult('duplicate', ['m'], ev),
        'commit-verification-failed',
        'existing-import-verification-failed'
      ],
      [null, 'commit-failed', 'outcome-unknown']
    ]
    for (const [result, type, outcome] of cases) {
      const s = workflowReducer(start(w.state), {
        type: 'commit-finished',
        at: 'T',
        attemptId: 1,
        result
      })
      expect(s.audit.at(-1)).toMatchObject({ type, outcome })
      if (outcome === 'committed-verification-failed')
        expect(s.audit.at(-1)!.detail).toMatch(/not rolled back/)
      if (outcome === 'rolled-back') expect(s.audit.at(-1)!.sourceSha256).toEqual(ev.sourceSha256)
    }
  })

  it('blocks every snapshot-changing action while a commit is in progress', () => {
    const s = start(w.state)
    const actions = [
      { type: 'invalidate' as const, at: 'T', reason: 'x', fileNames: ['payments.dbf'] },
      { type: 'review-set' as const, at: 'T', reviewed: false },
      {
        type: 'run-completed' as const,
        at: 'T',
        result: w.state.run!.result,
        snapshot: w.state.run!.snapshot
      },
      { type: 'approval-cancelled' as const, at: 'T' }
    ]
    for (const action of actions) {
      const out = workflowReducer(s, action)
      expect(out.run).toBe(s.run)
      expect(out.approval).toBe(s.approval)
      expect(out.commit).toBe(s.commit)
      expect(out.audit.at(-1)).toMatchObject({ type: 'change-blocked', outcome: 'blocked' })
    }
    const twice = workflowReducer(workflowReducer(s, actions[0]), actions[0])
    expect(twice.audit.filter(e => e.type === 'change-blocked')).toHaveLength(1) // de-duplicated
  })

  it('ignores a second start, refuses a start without a current approval, and records untracked results', async () => {
    const s = start(w.state)
    expect(start(s, 2)).toBe(s)
    const unapproved = await buildApprovedWorkflow({ approve: false })
    const refused = workflowReducer(unapproved.state, {
      type: 'commit-started',
      at: 'T',
      attemptId: 1,
      runId: unapproved.state.run!.id,
      bindingKey: 'k'
    })
    expect(refused.commit.status).toBe('idle')
    expect(refused.audit.at(-1)).toMatchObject({
      type: 'commit-failed',
      outcome: 'failed-before-commit'
    })
    const foreign = workflowReducer(s, {
      type: 'commit-finished',
      at: 'T',
      attemptId: 99,
      result: null
    })
    expect(foreign.commit).toBe(s.commit)
    expect(foreign.audit.at(-1)!.detail).toMatch(/Untracked attempt 99/)
  })

  it('is pure under StrictMode replay', () => {
    const action = {
      type: 'commit-started' as const,
      at: 'T',
      attemptId: 1,
      runId: w.state.run!.id,
      bindingKey: approvalBindingKey(w.state.run!, w.files, w.confirmations)!
    }
    expect(workflowReducer(w.state, action)).toEqual(workflowReducer(w.state, action))
  })
})
