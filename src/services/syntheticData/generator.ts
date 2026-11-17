/**
 * Deterministic generator for the fictional LaunchForge synthetic dataset.
 *
 * All data is invented. Randomness comes from a seeded integer-only PRNG and all
 * money is integer minor units, so repeated runs yield byte-identical files.
 */

import { writeDBF } from './dbfWriter.ts'
import { SYNTHETIC_TABLE_SPECS, type SyntheticRow } from './schema.ts'

export const SYNTHETIC_SEED = 20260101

export interface SyntheticDataset {
  products: SyntheticRow[]
  suppliers: SyntheticRow[]
  purchases: SyntheticRow[]
  payments: SyntheticRow[]
  supplier_credits: SyntheticRow[]
}

export interface SyntheticDBFFile {
  fileName: string
  bytes: Uint8Array
}

const SUPPLIER_COUNT = 24
const PRODUCT_COUNT = 60
const PURCHASE_COUNT = 120
/** Supplier index that ends with a credit surplus (credits + payments exceed purchases). */
const SURPLUS_SUPPLIER_INDEX = SUPPLIER_COUNT - 1
const MIN_RECORDS = 20
const MAX_RECORDS = 500

const SUPPLIER_PREFIXES = [
  'Hollowmere',
  'Brightwater',
  'Quillfeather',
  'Ashgrove',
  'Tallowfield',
  'Marrowby'
]
const SUPPLIER_SUFFIXES = ['Trading Co', 'Wholesale Ltd', 'Supply House', 'Imports']
const CITIES = [
  'Eldermoor',
  'Pinecastle',
  'Westerhaven',
  'Corvale',
  'Lakeshire',
  'Thornbury',
  'Mistral Bay',
  'Oakridge'
]
const PRODUCT_ADJECTIVES = ['Amber', 'Cobalt', 'Velvet', 'Rustic', 'Lumen', 'Granite']
const PRODUCT_NOUNS = ['Lantern', 'Kettle', 'Notebook', 'Planter', 'Satchel', 'Compass', 'Blanket']
const PAY_METHODS = ['BANK', 'CHEQUE', 'CARD']
const RETURN_NOTES = ['Damaged goods returned', 'Wrong item returned', 'Surplus stock returned']
const ADJUST_NOTES = ['Price adjustment', 'Volume rebate', 'Invoice correction']

/** xorshift32: integer-only PRNG. */
function createRng(seed: number) {
  let state = seed >>> 0 || 1
  const nextUint = (): number => {
    state ^= state << 13
    state >>>= 0
    state ^= state >>> 17
    state ^= state << 5
    state >>>= 0
    return state
  }
  return {
    /** Integer in [min, max] inclusive. */
    between: (min: number, max: number): number => min + (nextUint() % (max - min + 1))
  }
}

const pad = (prefix: string, n: number): string => `${prefix}${String(n).padStart(5, '0')}`

function formatDate(dayOffset: number): string {
  const d = new Date(Date.UTC(2025, 0, 1 + dayOffset))
  const y = String(d.getUTCFullYear())
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}${m}${day}`
}

/** Integer percentage of an integer amount, rounded down. */
const percentOf = (amount: number, percent: number): number => Math.floor((amount * percent) / 100)

type Scenario = 'full' | 'partial' | 'unpaid' | 'return' | 'instalment'
const SCENARIOS: Scenario[] = [
  'full',
  'full',
  'full',
  'full',
  'full',
  'partial',
  'partial',
  'unpaid',
  'return',
  'instalment'
]

export function generateSyntheticDataset(seed: number = SYNTHETIC_SEED): SyntheticDataset {
  const rng = createRng(seed)

  const suppliers: SyntheticRow[] = []
  for (let s = 0; s < SUPPLIER_COUNT; s++) {
    suppliers.push({
      SUPP_ID: pad('SUP', s + 1),
      SUPP_NAME: `${SUPPLIER_PREFIXES[s % SUPPLIER_PREFIXES.length]} ${
        SUPPLIER_SUFFIXES[Math.floor(s / SUPPLIER_PREFIXES.length) % SUPPLIER_SUFFIXES.length]
      }`,
      CITY: CITIES[rng.between(0, CITIES.length - 1)],
      TERMS_DAYS: [15, 30, 45, 60][rng.between(0, 3)],
      CRED_LIMIT: rng.between(5, 50) * 100000,
      ACTIVE: true,
      CREATED: formatDate(-rng.between(30, 700))
    })
  }

  const products: SyntheticRow[] = []
  for (let p = 0; p < PRODUCT_COUNT; p++) {
    const unitCost = rng.between(5, 500) * 100 + rng.between(0, 99)
    products.push({
      PROD_ID: pad('PRD', p + 1),
      PROD_NAME: `${PRODUCT_ADJECTIVES[p % PRODUCT_ADJECTIVES.length]} ${
        PRODUCT_NOUNS[p % PRODUCT_NOUNS.length]
      } ${String(p + 1).padStart(2, '0')}`,
      SUPP_ID: pad('SUP', (p % SUPPLIER_COUNT) + 1),
      UNIT_COST: unitCost,
      UNIT_PRICE: unitCost + percentOf(unitCost, rng.between(25, 80)),
      QTY_ONHAND: rng.between(0, 400),
      ACTIVE: p % 15 !== 14
    })
  }

  const purchases: SyntheticRow[] = []
  const payments: SyntheticRow[] = []
  const credits: SyntheticRow[] = []
  let surplusGiven = false

  const addPayment = (suppId: string, purchId: string, day: number, amount: number): void => {
    if (amount <= 0) return
    payments.push({
      PAY_ID: pad('PAY', payments.length + 1),
      SUPP_ID: suppId,
      PURCH_ID: purchId,
      PAY_DATE: formatDate(day),
      PAY_AMT: amount,
      METHOD: PAY_METHODS[rng.between(0, PAY_METHODS.length - 1)]
    })
  }
  const addCredit = (
    suppId: string,
    purchId: string,
    day: number,
    type: 'RETURN' | 'ADJUST',
    amount: number,
    note: string
  ): void => {
    credits.push({
      CREDIT_ID: pad('CRD', credits.length + 1),
      SUPP_ID: suppId,
      PURCH_ID: purchId,
      CRED_DATE: formatDate(day),
      CRED_TYPE: type,
      CRED_AMT: amount,
      NOTE: note
    })
  }

  for (let i = 0; i < PURCHASE_COUNT; i++) {
    const suppIndex = (i * 7 + 3) % SUPPLIER_COUNT // 7 is coprime with 24
    const suppId = pad('SUP', suppIndex + 1)
    const candidates = products.filter((_, p) => p % SUPPLIER_COUNT === suppIndex)
    const product = candidates[rng.between(0, candidates.length - 1)]
    const qty = rng.between(1, 200)
    const unitCost = product.UNIT_COST as number
    const total = qty * unitCost
    const purchId = pad('PUR', i + 1)
    const day = i * 2

    purchases.push({
      PURCH_ID: purchId,
      SUPP_ID: suppId,
      PROD_ID: product.PROD_ID,
      PURCH_DATE: formatDate(day),
      QTY: qty,
      UNIT_COST: unitCost,
      TOTAL_AMT: total
    })

    let scenario = SCENARIOS[i % SCENARIOS.length]
    // The surplus supplier is always settled so its balance can only be a surplus.
    if (suppIndex === SURPLUS_SUPPLIER_INDEX && (scenario === 'partial' || scenario === 'unpaid')) {
      scenario = 'full'
    }

    let creditTotal = 0
    if (scenario === 'return') {
      const amount = percentOf(total, rng.between(10, 40))
      creditTotal += amount
      addCredit(suppId, purchId, day + rng.between(3, 15), 'RETURN', amount, RETURN_NOTES[i % 3])
    }
    if (i % 12 === 5) {
      const amount = percentOf(total, rng.between(2, 8))
      creditTotal += amount
      addCredit(suppId, purchId, day + rng.between(3, 15), 'ADJUST', amount, ADJUST_NOTES[i % 3])
    }
    const surplusCredit =
      suppIndex === SURPLUS_SUPPLIER_INDEX && !surplusGiven ? percentOf(total, 20) : 0
    if (surplusCredit > 0) {
      surplusGiven = true
      addCredit(suppId, purchId, day + 20, 'ADJUST', surplusCredit, 'Overcharge refund credit')
    }

    const due = total - creditTotal
    const payDay = day + rng.between(5, 45)
    switch (scenario) {
      case 'full':
      case 'return':
        addPayment(suppId, purchId, payDay, due)
        break
      case 'partial':
        addPayment(suppId, purchId, payDay, percentOf(due, rng.between(30, 70)))
        break
      case 'instalment': {
        const first = percentOf(due, 60)
        addPayment(suppId, purchId, payDay, first)
        addPayment(suppId, purchId, payDay + 20, due - first)
        break
      }
      case 'unpaid':
        break
    }
  }

  const dataset: SyntheticDataset = {
    products,
    suppliers,
    purchases,
    payments,
    supplier_credits: credits
  }
  for (const [name, rows] of Object.entries(dataset)) {
    if (rows.length < MIN_RECORDS || rows.length > MAX_RECORDS) {
      throw new Error(`Synthetic table ${name} has ${rows.length} records; expected 20-500`)
    }
  }
  return dataset
}

export function generateSyntheticDBFFiles(seed: number = SYNTHETIC_SEED): SyntheticDBFFile[] {
  const dataset = generateSyntheticDataset(seed)
  return SYNTHETIC_TABLE_SPECS.map(spec => ({
    fileName: spec.fileName,
    bytes: writeDBF(spec, dataset[spec.tableName as keyof SyntheticDataset])
  }))
}

/**
 * Bundle loader: returns File objects equivalent to a user selecting the five
 * synthetic files, so they can be fed through the normal upload/parse pipeline.
 */
export function createSyntheticBundleFiles(seed: number = SYNTHETIC_SEED): File[] {
  return generateSyntheticDBFFiles(seed).map(
    ({ fileName, bytes }) =>
      new File([bytes as BlobPart], fileName, { type: 'application/octet-stream' })
  )
}

export interface SupplierBalance {
  suppId: string
  purchased: number
  paid: number
  credited: number
  /** purchased - paid - credited. Positive = owed to supplier, negative = surplus. */
  balance: number
}

export function computeSupplierBalances(dataset: SyntheticDataset): SupplierBalance[] {
  return dataset.suppliers.map(supplier => {
    const suppId = supplier.SUPP_ID as string
    const sum = (rows: SyntheticRow[], field: string): number =>
      rows.filter(r => r.SUPP_ID === suppId).reduce((acc, r) => acc + (r[field] as number), 0)
    const purchased = sum(dataset.purchases, 'TOTAL_AMT')
    const paid = sum(dataset.payments, 'PAY_AMT')
    const credited = sum(dataset.supplier_credits, 'CRED_AMT')
    return { suppId, purchased, paid, credited, balance: purchased - paid - credited }
  })
}
