/**
 * DBF Parser Service for LaunchForge AI — Legacy Revival Studio
 *
 * Parses dBase III (0x03) and dBase IV (0x04) DBF files
 * Supports field types: Character (C), Numeric (N), Date (D), Logical (L), Memo stub (M)
 *
 * Security: All processing occurs in-browser, no data transmission
 * Financial integrity: Numeric values preserved as strings to avoid floating-point rounding
 */

import {
  DBFHeader,
  FieldDescriptor,
  DBFRecord,
  ValidationFinding,
  ValidationReport,
  ParseResult,
  DBFParserOptions,
  DBFVersion
} from '@/types/dbf'

export class DBFParser {
  private options: Required<DBFParserOptions>
  private validationFindings: ValidationFinding[] = []

  constructor(options: DBFParserOptions = {}) {
    this.options = {
      maxFileSize: 50 * 1024 * 1024, // 50MB
      strictValidation: true,
      ...options
    }
  }

  /**
   * Parse a DBF file from ArrayBuffer
   */
  async parseFile(file: File): Promise<ParseResult> {
    this.validationFindings = []

    try {
      // 1. Validate file size
      this.validateFileSize(file)

      // 2. Read file content
      const data = await this.readFileAsArrayBuffer(file)

      // 3-8. Parse the bytes that were read
      return this.parseData(data)
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Unknown parsing error'
      )
    }
  }

  /**
   * Parse a DBF file that is already in memory. Applies the same size limits and the same
   * validation as parseFile. The buffer is only read, never modified, so callers can retain the
   * exact bytes that produced the result.
   */
  parseBuffer(data: ArrayBuffer): ParseResult {
    this.validationFindings = []

    try {
      if (data.byteLength <= 0) {
        throw new Error('File is empty')
      }
      if (data.byteLength > this.options.maxFileSize) {
        throw new Error(`File size exceeds maximum limit of ${this.options.maxFileSize} bytes`)
      }
      return this.parseData(data)
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Unknown parsing error'
      )
    }
  }

  /** Steps 3-8 shared by parseFile and parseBuffer. Throws on unexpected errors. */
  private parseData(data: ArrayBuffer): ParseResult {
    // 3. Parse header
    const header = this.extractHeader(data)
    if (!this.validateVersion(header.version)) {
      return this.createErrorResult('Unsupported DBF version')
    }

    // 4. Validate file structure
    if (!this.validateFileStructure(header, data.byteLength)) {
      return this.createErrorResult('Invalid file structure')
    }

    // 5. Extract field descriptors
    const descriptors = this.extractFieldDescriptors(data, header)
    if (!this.validateFieldLayout(data, header, descriptors)) {
      return this.createErrorResult('Invalid DBF field layout')
    }

    // 6. Validate field types
    this.validateFieldTypes(descriptors)

    // 7. Extract records
    const records = this.extractRecords(data, header, descriptors)

    // 8. Generate validation report
    const validationReport = this.generateValidationReport()

    return {
      success: true,
      header,
      descriptors,
      records,
      validationReport,
      error: undefined
    }
  }

  /**
   * Extract DBF header from ArrayBuffer
   */
  extractHeader(data: ArrayBuffer): DBFHeader {
    const view = new DataView(data)

    // Version byte (offset 0)
    const version = view.getUint8(0) as DBFVersion

    // Last update date (offset 1-3: YY+1900, MM, DD)
    const year = view.getUint8(1) + 1900
    const month = view.getUint8(2) - 1 // JS months are 0-indexed
    const day = view.getUint8(3)
    const lastUpdate = new Date(year, month, day)

    // Record count (offset 4-7, little-endian)
    const recordCount = view.getUint32(4, true)

    // Header size (offset 8-9, little-endian)
    const headerSize = view.getUint16(8, true)

    // Record size (offset 10-11, little-endian)
    const recordSize = view.getUint16(10, true)

    return {
      version,
      lastUpdate,
      recordCount,
      headerSize,
      recordSize
    }
  }

  /**
   * Extract field descriptors from ArrayBuffer
   */
  extractFieldDescriptors(data: ArrayBuffer, header: DBFHeader): FieldDescriptor[] {
    const descriptors: FieldDescriptor[] = []
    const view = new DataView(data)

    // Field descriptors start at byte 32
    let offset = 32

    while (true) {
      // Check for field descriptor terminator (0x0D)
      if (view.getUint8(offset) === 0x0d) {
        break
      }

      // Check if we've exceeded header bounds
      if (offset + 32 > header.headerSize) {
        this.addValidationFinding('ERROR', 'Field descriptor exceeds header bounds', offset)
        break
      }

      // Field name (0-10 bytes, null-terminated ASCII)
      const nameBytes = new Uint8Array(data, offset, 11)
      const name = this.decodeFieldName(nameBytes)

      // Field type (byte 11)
      const typeByte = String.fromCharCode(view.getUint8(offset + 11))
      const type = typeByte

      // Field length (byte 16)
      const length = view.getUint8(offset + 16)

      // Decimal count (byte 17)
      const decimalCount = view.getUint8(offset + 17)

      descriptors.push({
        name,
        type,
        length,
        decimalCount,
        byteOffset: offset
      })

      offset += 32
    }

    return descriptors
  }

  /**
   * Extract records from ArrayBuffer
   */
  extractRecords(
    data: ArrayBuffer,
    header: DBFHeader,
    descriptors: FieldDescriptor[]
  ): DBFRecord[] {
    const records: DBFRecord[] = []
    const view = new DataView(data)

    // Records start after header
    let recordOffset = header.headerSize

    for (let i = 0; i < header.recordCount; i++) {
      // Check for end of file
      if (recordOffset + header.recordSize > data.byteLength) {
        this.addValidationFinding('ERROR', 'Record exceeds file bounds', recordOffset)
        break
      }

      // Check for deleted record (first byte: 0x2A = '*', 0x20 = ' ')
      const deletionFlag = view.getUint8(recordOffset)
      const isDeleted = deletionFlag === 0x2a

      // Skip deletion flag byte
      let fieldOffset = recordOffset + 1
      const values: Record<string, string | boolean | Date | null> = {}
      const rawValues: Record<string, string> = {}
      const unsupportedFieldBytes: Record<string, Uint8Array> = {}

      for (const descriptor of descriptors) {
        // Extract raw field bytes
        const fieldBytes = new Uint8Array(data, fieldOffset, descriptor.length)
        if (!['C', 'N', 'D', 'L', 'M'].includes(descriptor.type)) {
          unsupportedFieldBytes[descriptor.name] = fieldBytes.slice()
          fieldOffset += descriptor.length
          continue
        }
        const rawValue = this.decodeFieldBytes(fieldBytes, descriptor.type)

        // Parse value based on field type
        let parsedValue: string | boolean | Date | null
        switch (descriptor.type) {
          case 'C':
            parsedValue = this.parseCharacterField(rawValue)
            break
          case 'N':
            parsedValue = this.parseNumericField(rawValue, descriptor.decimalCount)
            break
          case 'D':
            parsedValue = this.parseDateField(rawValue)
            break
          case 'L':
            parsedValue = this.parseLogicalField(rawValue)
            break
          case 'M':
            parsedValue = null // Memo stubs are not supported
            break
          default:
            parsedValue = rawValue
        }

        values[descriptor.name] = parsedValue
        rawValues[descriptor.name] = rawValue

        fieldOffset += descriptor.length
      }

      records.push({
        index: i,
        isDeleted,
        values,
        rawValues,
        unsupportedFieldBytes
      })

      recordOffset += header.recordSize
    }

    return records
  }

  /**
   * Validate file size
   */
  private validateFileSize(file: File): void {
    if (file.size <= 0) {
      throw new Error('File is empty')
    }

    if (file.size > this.options.maxFileSize) {
      throw new Error(`File size exceeds maximum limit of ${this.options.maxFileSize} bytes`)
    }
  }

  /**
   * Validate DBF version (only 0x03 and 0x04 supported)
   */
  validateVersion(versionByte: number): boolean {
    const isValid = versionByte === 0x03 || versionByte === 0x04

    if (!isValid) {
      this.addValidationFinding(
        'ERROR',
        `Unsupported DBF version: 0x${versionByte.toString(16).padStart(2, '0')}. Only dBase III (0x03) and dBase IV (0x04) are supported.`,
        0
      )
    }

    return isValid
  }

  /**
   * Validate field types (only C, N, D, L, M supported)
   */
  validateFieldType(fieldType: string): boolean {
    const supportedTypes = ['C', 'N', 'D', 'L', 'M']
    const isValid = supportedTypes.includes(fieldType)

    if (!isValid) {
      this.addValidationFinding(
        'WARNING',
        `Unsupported field type: '${fieldType}'. Field will be skipped during data extraction.`,
        undefined,
        undefined,
        'Unknown'
      )
    }

    return isValid
  }

  /**
   * Validate file structure
   */
  validateFileStructure(header: DBFHeader, fileSize: number): boolean {
    // Check minimum header size
    if (header.headerSize < 32) {
      this.addValidationFinding('ERROR', 'Header size too small', 8)
      return false
    }

    // Check if file is large enough for header
    if (fileSize < header.headerSize) {
      this.addValidationFinding('ERROR', 'File truncated before end of header', header.headerSize)
      return false
    }

    // Check if file is large enough for all records
    const expectedSize = header.headerSize + header.recordCount * header.recordSize
    if (fileSize < expectedSize) {
      this.addValidationFinding('ERROR', 'File truncated before end of records', expectedSize)
      return false
    }

    // Check record size consistency
    if (header.recordSize <= 0) {
      this.addValidationFinding('ERROR', 'Invalid record size', 10)
      return false
    }

    return true
  }

  /**
   * Validate all field types in descriptors
   */
  /**
   * Validate the field-descriptor layout before reading records.
   * Applies to the 32-byte descriptor format used by this parser.
   */
  private validateFieldLayout(
    data: ArrayBuffer,
    header: DBFHeader,
    descriptors: FieldDescriptor[]
  ): boolean {
    const descriptorBytes = header.headerSize - 33

    if (header.headerSize > data.byteLength || descriptorBytes < 0 || descriptorBytes % 32 !== 0) {
      this.addValidationFinding('ERROR', 'Invalid DBF header geometry', 8)
      return false
    }

    const expectedCount = descriptorBytes / 32

    if (expectedCount < 1 || expectedCount > 128 || descriptors.length !== expectedCount) {
      this.addValidationFinding('ERROR', 'Field descriptor count does not match header length', 8)
      return false
    }

    const view = new DataView(data)

    if (view.getUint8(header.headerSize - 1) !== 0x0d) {
      this.addValidationFinding(
        'ERROR',
        'Missing DBF field descriptor terminator',
        header.headerSize - 1
      )
      return false
    }

    let calculatedRecordSize = 1

    for (let i = 0; i < descriptors.length; i++) {
      const field = descriptors[i]

      if (field.byteOffset !== 32 + i * 32 || field.length < 1) {
        this.addValidationFinding(
          'ERROR',
          'Invalid field descriptor offset or width',
          field.byteOffset
        )
        return false
      }

      calculatedRecordSize += field.length
    }

    if (calculatedRecordSize !== header.recordSize) {
      this.addValidationFinding(
        'ERROR',
        'DBF record length does not match declared field widths',
        10
      )
      return false
    }

    return true
  }

  private validateFieldTypes(descriptors: FieldDescriptor[]): void {
    for (const descriptor of descriptors) {
      this.validateFieldType(descriptor.type)
    }
  }

  /**
   * Generate validation report
   */
  generateValidationReport(): ValidationReport {
    const hasErrors = this.validationFindings.some(f => f.severity === 'ERROR')
    const hasWarnings = this.validationFindings.some(f => f.severity === 'WARNING')

    return {
      findings: [...this.validationFindings],
      status: hasErrors ? 'FAIL' : 'PASS',
      hasErrors,
      hasWarnings
    }
  }

  /**
   * Helper methods for field parsing
   */
  private decodeFieldName(bytes: Uint8Array): string {
    // Find null terminator
    let length = 0
    while (length < bytes.length && bytes[length] !== 0x00) {
      length++
    }

    // Decode ASCII
    return new TextDecoder('ascii').decode(bytes.slice(0, length))
  }

  private decodeFieldBytes(bytes: Uint8Array, fieldType: string): string {
    // For numeric fields, preserve all bytes including spaces
    if (fieldType === 'N') {
      return new TextDecoder('ascii').decode(bytes)
    }

    // For other fields, trim trailing spaces and nulls
    let length = bytes.length
    while (length > 0 && (bytes[length - 1] === 0x20 || bytes[length - 1] === 0x00)) {
      length--
    }

    if (length === 0) {
      return ''
    }

    return new TextDecoder('ascii').decode(bytes.slice(0, length))
  }

  private parseCharacterField(rawValue: string): string {
    return rawValue.trim()
  }

  private parseNumericField(rawValue: string, _decimalCount: number): string {
    // Remove leading/trailing spaces
    const trimmed = rawValue.trim()

    // If empty, return empty string
    if (trimmed === '') {
      return ''
    }

    // Preserve as string to avoid floating-point issues
    // This is critical for financial calculations
    return trimmed
  }

  private parseDateField(rawValue: string): Date | null {
    // Date format: YYYYMMDD (8 chars)
    if (rawValue.length !== 8 || !/^\d{8}$/.test(rawValue)) {
      return null
    }

    const year = parseInt(rawValue.substring(0, 4), 10)
    const month = parseInt(rawValue.substring(4, 6), 10) - 1 // JS months are 0-indexed
    const day = parseInt(rawValue.substring(6, 8), 10)

    // Validate date
    const date = new Date(year, month, day)
    if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) {
      return null
    }

    return date
  }

  private parseLogicalField(rawValue: string): boolean | null {
    const upper = rawValue.toUpperCase()

    if (upper === 'T' || upper === 'Y' || upper === '1') {
      return true
    }

    if (upper === 'F' || upper === 'N' || upper === '0') {
      return false
    }

    return null // Unknown/blank
  }

  /**
   * Utility methods
   */
  private async readFileAsArrayBuffer(file: File): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.onerror = () => reject(new Error('Failed to read file'))
      reader.readAsArrayBuffer(file)
    })
  }

  private addValidationFinding(
    severity: ValidationFinding['severity'],
    message: string,
    byteOffset?: number,
    fieldIndex?: number,
    fieldName?: string
  ): void {
    this.validationFindings.push({
      severity,
      message,
      byteOffset,
      fieldIndex,
      fieldName
    })
  }

  private createErrorResult(errorMessage: string): ParseResult {
    this.addValidationFinding('ERROR', errorMessage)

    return {
      success: false,
      validationReport: this.generateValidationReport(),
      error: errorMessage
    }
  }
}
