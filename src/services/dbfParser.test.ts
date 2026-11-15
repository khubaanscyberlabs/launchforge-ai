/**
 * DBF Parser Unit Tests for LaunchForge AI — Legacy Revival Studio
 *
 * Tests the core DBF parser functionality with binary test fixtures
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { DBFParser } from './dbfParser'
import { DBFTestHelper } from '@/test/fixtures/dbfTestHelpers'

function requireParsedDBFDate(value: unknown): Date {
  if (!(value instanceof Date)) {
    throw new Error('Expected a valid parsed DBF Date')
  }

  return value
}

describe('DBFParser', () => {
  let parser: DBFParser

  beforeEach(() => {
    parser = new DBFParser()
  })

  describe('Header Parsing', () => {
    it('should parse valid DBF III header', async () => {
      const buffer = DBFTestHelper.createSimpleDBF()
      const file = DBFTestHelper.bufferToFile(buffer)

      const result = await parser.parseFile(file)

      expect(result.success).toBe(true)
      expect(result.header).toBeDefined()
      expect(result.header!.version).toBe(0x03)
      expect(result.header!.recordCount).toBe(2)
      expect(result.header!.headerSize).toBe(193)
      expect(result.header!.recordSize).toBe(50)
      expect(result.header!.lastUpdate).toBeInstanceOf(Date)
    })

    it('should reject unsupported DBF version', async () => {
      const buffer = DBFTestHelper.createUnsupportedVersionDBF()
      const file = DBFTestHelper.bufferToFile(buffer)

      const result = await parser.parseFile(file)

      expect(result.success).toBe(false)
      expect(result.error).toContain('Unsupported DBF version')
      expect(result.validationReport.hasErrors).toBe(true)
      expect(result.validationReport.findings).toContainEqual(
        expect.objectContaining({
          severity: 'ERROR',
          message: expect.stringContaining('Unsupported DBF version')
        })
      )
    })

    it('should detect truncated header', async () => {
      const buffer = DBFTestHelper.createTruncatedDBF()
      const file = DBFTestHelper.bufferToFile(buffer)

      const result = await parser.parseFile(file)

      expect(result.success).toBe(false)
      expect(result.validationReport.hasErrors).toBe(true)
      expect(result.validationReport.findings).toContainEqual(
        expect.objectContaining({
          severity: 'ERROR',
          message: expect.stringContaining('truncated')
        })
      )
    })
  })

  describe('Field Descriptor Parsing', () => {
    it('should parse field descriptors correctly', async () => {
      const buffer = DBFTestHelper.createSimpleDBF()
      const file = DBFTestHelper.bufferToFile(buffer)

      const result = await parser.parseFile(file)

      expect(result.success).toBe(true)
      expect(result.descriptors).toHaveLength(5)

      // Check first field
      expect(result.descriptors![0]).toEqual({
        name: 'ID',
        type: 'C',
        length: 10,
        decimalCount: 0,
        byteOffset: expect.any(Number)
      })

      // Check numeric field with decimals
      expect(result.descriptors![2]).toEqual({
        name: 'AMOUNT',
        type: 'N',
        length: 10,
        decimalCount: 2,
        byteOffset: expect.any(Number)
      })

      // Check date field
      expect(result.descriptors![3]).toEqual({
        name: 'DATE',
        type: 'D',
        length: 8,
        decimalCount: 0,
        byteOffset: expect.any(Number)
      })

      // Check logical field
      expect(result.descriptors![4]).toEqual({
        name: 'ACTIVE',
        type: 'L',
        length: 1,
        decimalCount: 0,
        byteOffset: expect.any(Number)
      })
    })

    it('should warn about unsupported field types', async () => {
      const buffer = DBFTestHelper.createInvalidFieldTypeDBF()
      const file = DBFTestHelper.bufferToFile(buffer)

      const result = await parser.parseFile(file)

      expect(result.success).toBe(true) // Parser continues with warnings
      expect(result.validationReport.hasWarnings).toBe(true)
      expect(result.descriptors![2].type).toBe('F')
      expect(result.records![0].values).not.toHaveProperty('AMOUNT')
      expect(result.records![0].rawValues).not.toHaveProperty('AMOUNT')
      const amountOffset = result.header!.headerSize + 1 + 10 + 20
      expect(result.records![0].unsupportedFieldBytes['AMOUNT']).toEqual(
        new Uint8Array(buffer.slice(amountOffset, amountOffset + 10))
      )
      expect(result.validationReport.findings).toContainEqual(
        expect.objectContaining({
          severity: 'WARNING',
          message: expect.stringContaining('Unsupported field type')
        })
      )
    })
  })

  describe('Record Parsing', () => {
    it('should parse records correctly', async () => {
      const buffer = DBFTestHelper.createSimpleDBF()
      const file = DBFTestHelper.bufferToFile(buffer)

      const result = await parser.parseFile(file)

      expect(result.success).toBe(true)
      expect(result.records).toHaveLength(2)

      // Check first record
      const record1 = result.records![0]
      expect(record1.index).toBe(0)
      expect(record1.isDeleted).toBe(false)

      // Character field
      expect(record1.values.ID).toBe('0001')
      expect(record1.rawValues.ID).toBe('0001')

      // Numeric field (preserved as string)
      expect(record1.values.AMOUNT).toBe('1250.00')
      expect(record1.rawValues.AMOUNT).toBe('   1250.00')

      // Date field
      expect(record1.values.DATE).toBeInstanceOf(Date)
      expect(requireParsedDBFDate(record1.values.DATE!).getFullYear()).toBe(2024)
      expect(requireParsedDBFDate(record1.values.DATE!).getMonth()).toBe(0) // January
      expect(requireParsedDBFDate(record1.values.DATE!).getDate()).toBe(15)

      // Logical field
      expect(record1.values.ACTIVE).toBe(true)
      expect(record1.rawValues.ACTIVE).toBe('T')
    })

    it('should handle deleted records', async () => {
      const buffer = DBFTestHelper.createDBFWithDeletedRecords()
      const file = DBFTestHelper.bufferToFile(buffer)

      const result = await parser.parseFile(file)

      expect(result.success).toBe(true)
      expect(result.records).toHaveLength(2)

      // First record not deleted
      expect(result.records![0].isDeleted).toBe(false)

      // Second record deleted
      expect(result.records![1].isDeleted).toBe(true)
    })

    it('should handle empty tables', async () => {
      const buffer = DBFTestHelper.createEmptyDBF()
      const file = DBFTestHelper.bufferToFile(buffer)

      const result = await parser.parseFile(file)

      expect(result.success).toBe(true)
      expect(result.records).toHaveLength(0)
      expect(result.header!.recordCount).toBe(0)
    })

    it('should parse numeric fields without floating-point conversion', async () => {
      const buffer = DBFTestHelper.createSimpleDBF()
      const file = DBFTestHelper.bufferToFile(buffer)

      const result = await parser.parseFile(file)

      expect(result.success).toBe(true)

      // Numeric values should be preserved as strings
      const amount1 = result.records![0].values.AMOUNT
      const amount2 = result.records![1].values.AMOUNT

      expect(typeof amount1).toBe('string')
      expect(typeof amount2).toBe('string')

      // Verify exact string values (no floating-point rounding)
      expect(amount1).toBe('1250.00')
      expect(amount2).toBe('750.50')
    })

    it('should handle various logical field values', async () => {
      // Create a custom test for logical fields
      const buffer = DBFTestHelper.createSimpleDBF()
      const view = new DataView(buffer)

      // Modify logical field values
      const headerSize = view.getUint16(8, true)

      // Record 1: 'T' (true)
      let offset = headerSize + 49 - 1 // Last byte of first record (record size is 49)
      view.setUint8(offset, 'T'.charCodeAt(0))

      // Record 2: 'F' (false)
      offset = headerSize + 49 + 49 - 1 // Last byte of second record
      view.setUint8(offset, 'F'.charCodeAt(0))

      const file = DBFTestHelper.bufferToFile(buffer)
      const result = await parser.parseFile(file)

      expect(result.success).toBe(true)
      expect(result.records![0].values.ACTIVE).toBe(true)
      expect(result.records![1].values.ACTIVE).toBe(false)
    })
  })

  describe('Field Value Parsing', () => {
    it('should parse character fields with trimming', async () => {
      const buffer = DBFTestHelper.createSimpleDBF()
      const file = DBFTestHelper.bufferToFile(buffer)

      const result = await parser.parseFile(file)

      expect(result.success).toBe(true)
      expect(result.records![0].values.NAME).toBe('Product A')
      expect(result.records![1].values.NAME).toBe('Product B')
    })

    it('should parse date fields with validation', async () => {
      const buffer = DBFTestHelper.createSimpleDBF()
      const view = new DataView(buffer)

      // Modify date to invalid value
      const headerSize = view.getUint16(8, true)
      const dateOffset = headerSize + 1 + 10 + 20 + 10 // Skip: del flag + ID + NAME + AMOUNT

      // Set invalid date: "20241301" (month 13)
      const invalidDate = '20241301'
      for (let i = 0; i < 8; i++) {
        view.setUint8(dateOffset + i, invalidDate.charCodeAt(i))
      }

      const file = DBFTestHelper.bufferToFile(buffer)
      const result = await parser.parseFile(file)

      expect(result.success).toBe(true)
      // Invalid dates should return null
      expect(result.records![0].values.DATE).toBeNull()
    })

    it('should parse logical fields with null for unknown values', async () => {
      const buffer = DBFTestHelper.createSimpleDBF()
      const view = new DataView(buffer)

      // Modify logical field to unknown value
      const headerSize = view.getUint16(8, true)
      const recordSize = view.getUint16(10, true)
      const logicalOffset = headerSize + recordSize - 1

      // Set to space (unknown)
      view.setUint8(logicalOffset, 0x20)

      const file = DBFTestHelper.bufferToFile(buffer)
      const result = await parser.parseFile(file)

      expect(result.success).toBe(true)
      expect(result.records![0].values.ACTIVE).toBeNull()
    })
  })

  describe('Validation Reporting', () => {
    it('should generate validation report with findings', async () => {
      const buffer = DBFTestHelper.createSimpleDBF()
      const file = DBFTestHelper.bufferToFile(buffer)

      const result = await parser.parseFile(file)

      expect(result.success).toBe(true)
      expect(result.validationReport).toBeDefined()
      expect(result.validationReport.status).toBe('PASS')
      expect(result.validationReport.hasErrors).toBe(false)
      expect(result.validationReport.hasWarnings).toBe(false)
      expect(result.validationReport.findings).toBeInstanceOf(Array)
    })

    it('should report errors for invalid files', async () => {
      const buffer = DBFTestHelper.createUnsupportedVersionDBF()
      const file = DBFTestHelper.bufferToFile(buffer)

      const result = await parser.parseFile(file)

      expect(result.success).toBe(false)
      expect(result.validationReport.status).toBe('FAIL')
      expect(result.validationReport.hasErrors).toBe(true)
      expect(result.validationReport.findings.length).toBeGreaterThan(0)
    })
  })

  describe('Security and Boundaries', () => {
    it('should reject empty files', async () => {
      const emptyBuffer = new ArrayBuffer(0)
      const file = new File([emptyBuffer], 'empty.dbf')

      const result = await parser.parseFile(file)

      expect(result.success).toBe(false)
      expect(result.error).toContain('File is empty')
    })

    it('should reject files exceeding size limit', async () => {
      const largeParser = new DBFParser({ maxFileSize: 100 }) // 100 bytes limit

      // Create a file larger than limit
      const largeBuffer = new ArrayBuffer(200)
      const file = new File([largeBuffer], 'large.dbf')

      const result = await largeParser.parseFile(file)

      expect(result.success).toBe(false)
      expect(result.error).toContain('exceeds maximum limit')
    })
  })

  describe('Method-level Tests', () => {
    it('should validate supported versions', () => {
      expect(parser.validateVersion(0x03)).toBe(true)
      expect(parser.validateVersion(0x04)).toBe(true)
      expect(parser.validateVersion(0x02)).toBe(false)
      expect(parser.validateVersion(0x05)).toBe(false)
    })

    it('should validate supported field types', () => {
      expect(parser.validateFieldType('C')).toBe(true)
      expect(parser.validateFieldType('N')).toBe(true)
      expect(parser.validateFieldType('D')).toBe(true)
      expect(parser.validateFieldType('L')).toBe(true)
      expect(parser.validateFieldType('M')).toBe(true)
      expect(parser.validateFieldType('F')).toBe(false)
      expect(parser.validateFieldType('X')).toBe(false)
    })
  })
})
