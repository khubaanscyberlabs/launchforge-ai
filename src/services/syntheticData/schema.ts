/**
 * Schemas for the five fictional LaunchForge synthetic DBF tables.
 *
 * Monetary fields are numeric (N) with zero decimals and hold integer minor
 * currency units (1/100 of the base unit, e.g. 1250 = 12.50).
 */

export type SyntheticFieldType = 'C' | 'N' | 'D' | 'L'

export type SyntheticValue = string | number | boolean

export type SyntheticRow = Record<string, SyntheticValue>

export interface SyntheticFieldSpec {
  name: string
  type: SyntheticFieldType
  length: number
  decimalCount: 0
  /** True when the value is an integer count of minor currency units. */
  monetary?: boolean
  description: string
}

export interface SyntheticTableSpec {
  fileName: string
  tableName: string
  purpose: string
  fields: SyntheticFieldSpec[]
  /** Foreign-key relationships: field -> referenced table.field */
  references: { field: string; table: string; targetField: string }[]
}

export const SYNTHETIC_CURRENCY = {
  code: 'USD',
  note: 'Fictional demo ledger. Minor unit = 1/100 of the base unit, so 1250 means 12.50.',
  minorUnitsPerUnit: 100
} as const

export const SYNTHETIC_LAST_UPDATE = { year: 2026, month: 1, day: 1 } as const

const f = (
  name: string,
  type: SyntheticFieldType,
  length: number,
  description: string,
  monetary = false
): SyntheticFieldSpec => ({
  name,
  type,
  length,
  decimalCount: 0,
  description,
  ...(monetary ? { monetary: true } : {})
})

export const SUPPLIERS_SPEC: SyntheticTableSpec = {
  fileName: 'suppliers.dbf',
  tableName: 'suppliers',
  purpose: 'Fictional supplier master list. Primary key: SUPP_ID.',
  fields: [
    f('SUPP_ID', 'C', 8, 'Supplier identifier, e.g. SUP00001 (primary key)'),
    f('SUPP_NAME', 'C', 32, 'Fictional supplier name'),
    f('CITY', 'C', 20, 'Fictional city'),
    f('TERMS_DAYS', 'N', 3, 'Payment terms in days'),
    f('CRED_LIMIT', 'N', 12, 'Credit limit in minor currency units', true),
    f('ACTIVE', 'L', 1, 'T when the supplier is active'),
    f('CREATED', 'D', 8, 'Record creation date (YYYYMMDD)')
  ],
  references: []
}

export const PRODUCTS_SPEC: SyntheticTableSpec = {
  fileName: 'products.dbf',
  tableName: 'products',
  purpose: 'Fictional product catalogue. Primary key: PROD_ID.',
  fields: [
    f('PROD_ID', 'C', 8, 'Product identifier, e.g. PRD00001 (primary key)'),
    f('PROD_NAME', 'C', 32, 'Fictional product name'),
    f('SUPP_ID', 'C', 8, 'Preferred supplier (references suppliers.SUPP_ID)'),
    f('UNIT_COST', 'N', 10, 'Cost per unit in minor currency units', true),
    f('UNIT_PRICE', 'N', 10, 'List price per unit in minor currency units', true),
    f('QTY_ONHAND', 'N', 6, 'Quantity on hand'),
    f('ACTIVE', 'L', 1, 'T when the product is sold')
  ],
  references: [{ field: 'SUPP_ID', table: 'suppliers', targetField: 'SUPP_ID' }]
}

export const PURCHASES_SPEC: SyntheticTableSpec = {
  fileName: 'purchases.dbf',
  tableName: 'purchases',
  purpose: 'Purchase orders placed with suppliers. Primary key: PURCH_ID.',
  fields: [
    f('PURCH_ID', 'C', 8, 'Purchase identifier, e.g. PUR00001 (primary key)'),
    f('SUPP_ID', 'C', 8, 'Supplier (references suppliers.SUPP_ID)'),
    f('PROD_ID', 'C', 8, 'Product (references products.PROD_ID)'),
    f('PURCH_DATE', 'D', 8, 'Purchase date (YYYYMMDD)'),
    f('QTY', 'N', 6, 'Quantity ordered'),
    f('UNIT_COST', 'N', 10, 'Cost per unit in minor currency units', true),
    f('TOTAL_AMT', 'N', 12, 'QTY x UNIT_COST in minor currency units', true)
  ],
  references: [
    { field: 'SUPP_ID', table: 'suppliers', targetField: 'SUPP_ID' },
    { field: 'PROD_ID', table: 'products', targetField: 'PROD_ID' }
  ]
}

export const PAYMENTS_SPEC: SyntheticTableSpec = {
  fileName: 'payments.dbf',
  tableName: 'payments',
  purpose: 'Payments made against purchases (full, partial or instalments). Primary key: PAY_ID.',
  fields: [
    f('PAY_ID', 'C', 8, 'Payment identifier, e.g. PAY00001 (primary key)'),
    f('SUPP_ID', 'C', 8, 'Supplier paid (references suppliers.SUPP_ID)'),
    f('PURCH_ID', 'C', 8, 'Purchase paid (references purchases.PURCH_ID)'),
    f('PAY_DATE', 'D', 8, 'Payment date (YYYYMMDD)'),
    f('PAY_AMT', 'N', 12, 'Amount paid in minor currency units', true),
    f('METHOD', 'C', 6, 'BANK, CHEQUE or CARD')
  ],
  references: [
    { field: 'SUPP_ID', table: 'suppliers', targetField: 'SUPP_ID' },
    { field: 'PURCH_ID', table: 'purchases', targetField: 'PURCH_ID' }
  ]
}

export const SUPPLIER_CREDITS_SPEC: SyntheticTableSpec = {
  fileName: 'supplier_credits.dbf',
  tableName: 'supplier_credits',
  purpose:
    'Credits issued by suppliers: returns and adjustments, each reducing the amount owed. Primary key: CREDIT_ID.',
  fields: [
    f('CREDIT_ID', 'C', 8, 'Credit identifier, e.g. CRD00001 (primary key)'),
    f('SUPP_ID', 'C', 8, 'Supplier issuing the credit (references suppliers.SUPP_ID)'),
    f('PURCH_ID', 'C', 8, 'Purchase credited (references purchases.PURCH_ID)'),
    f('CRED_DATE', 'D', 8, 'Credit date (YYYYMMDD)'),
    f('CRED_TYPE', 'C', 6, 'RETURN (goods returned) or ADJUST (price adjustment)'),
    f('CRED_AMT', 'N', 12, 'Credit amount in minor currency units', true),
    f('NOTE', 'C', 30, 'Fictional reason text')
  ],
  references: [
    { field: 'SUPP_ID', table: 'suppliers', targetField: 'SUPP_ID' },
    { field: 'PURCH_ID', table: 'purchases', targetField: 'PURCH_ID' }
  ]
}

export const SYNTHETIC_TABLE_SPECS: readonly SyntheticTableSpec[] = [
  PRODUCTS_SPEC,
  SUPPLIERS_SPEC,
  PURCHASES_SPEC,
  PAYMENTS_SPEC,
  SUPPLIER_CREDITS_SPEC
]
