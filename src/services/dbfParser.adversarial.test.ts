import { describe, expect, it } from 'vitest'
import { DBFParser } from './dbfParser'
import { DBFTestHelper } from '@/test/fixtures/dbfTestHelpers'

describe('DBF parser adversarial integrity', () => {
  it('rejects record length smaller than field layout', async () => {
    const buffer = DBFTestHelper.createSimpleDBF()
    const view = new DataView(buffer)

    // A 5-field fixture needs 50 bytes per record.
    // Malicious header declares only 2 bytes.
    view.setUint16(10, 2, true)

    const result = await new DBFParser().parseFile(DBFTestHelper.bufferToFile(buffer))

    expect(result.success).toBe(false)
    expect(result.validationReport.hasErrors).toBe(true)
  })

  it('rejects missing field-descriptor terminator', async () => {
    const buffer = DBFTestHelper.createSimpleDBF()
    const view = new DataView(buffer)

    // Terminator at offset 192 is mandatory for
    // this 193-byte dBase III header.
    view.setUint8(192, 0x00)

    const result = await new DBFParser().parseFile(DBFTestHelper.bufferToFile(buffer))

    expect(result.success).toBe(false)
    expect(result.validationReport.hasErrors).toBe(true)
  })

  it('accepts valid dBase IV version 0x04', async () => {
    const buffer = DBFTestHelper.createSimpleDBF()
    new DataView(buffer).setUint8(0, 0x04)

    const result = await new DBFParser().parseFile(DBFTestHelper.bufferToFile(buffer))

    expect(result.success).toBe(true)
    expect(result.header?.version).toBe(0x04)
    expect(result.records).toHaveLength(2)
  })
})
