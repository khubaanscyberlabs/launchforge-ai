/**
 * DBF Test Helper for creating test fixtures
 *
 * Creates minimal, valid DBF files for testing parser functionality
 */

export class DBFTestHelper {
  /**
   * Create a simple DBF III file with test data
   */
  static createSimpleDBF(): ArrayBuffer {
    // DBF III header
    const header = new ArrayBuffer(32 + 5 * 32 + 1) // Header + 5 fields + terminator

    const view = new DataView(header)

    // Version (dBase III)
    view.setUint8(0, 0x03)

    // Last update date: 2024-01-15
    view.setUint8(1, 124) // 2024 - 1900 = 124
    view.setUint8(2, 1) // January (1-based)
    view.setUint8(3, 15) // Day 15

    // Record count: 2
    view.setUint32(4, 2, true)

    // Header size: 32 + (5 * 32) + 1 = 193 bytes
    view.setUint16(8, 193, true)

    // Record size: ID(10) + NAME(20) + AMOUNT(10) + DATE(8) + ACTIVE(1) + deletion flag(1) = 50 bytes
    view.setUint16(10, 50, true)

    // Field 1: ID (Character, 10 chars)
    this.writeFieldDescriptor(view, 32, 'ID', 'C', 10, 0)

    // Field 2: NAME (Character, 20 chars)
    this.writeFieldDescriptor(view, 64, 'NAME', 'C', 20, 0)

    // Field 3: AMOUNT (Numeric, 10 chars, 2 decimals)
    this.writeFieldDescriptor(view, 96, 'AMOUNT', 'N', 10, 2)

    // Field 4: DATE (Date, 8 chars)
    this.writeFieldDescriptor(view, 128, 'DATE', 'D', 8, 0)

    // Field 5: ACTIVE (Logical, 1 char)
    this.writeFieldDescriptor(view, 160, 'ACTIVE', 'L', 1, 0)

    // Field descriptor terminator (0x0D)
    view.setUint8(192, 0x0d)

    // Records
    const recordsSize = 2 * 50 // 2 records * 50 bytes each
    const totalSize = header.byteLength + recordsSize
    const buffer = new ArrayBuffer(totalSize)

    // Copy header to buffer
    const headerBytes = new Uint8Array(header)
    const bufferBytes = new Uint8Array(buffer)
    bufferBytes.set(headerBytes, 0)

    const bufferView = new DataView(buffer)

    // Record 1 (not deleted)
    let offset = header.byteLength
    bufferView.setUint8(offset, 0x20) // Space = not deleted
    offset++

    // ID: "0001" + spaces
    this.writeField(bufferView, offset, '0001', 10, 'C')
    offset += 10

    // NAME: "Product A" + spaces
    this.writeField(bufferView, offset, 'Product A', 20, 'C')
    offset += 20

    // AMOUNT: "   1250.00" (right-aligned)
    this.writeField(bufferView, offset, '   1250.00', 10, 'N')
    offset += 10

    // DATE: "20240115"
    this.writeField(bufferView, offset, '20240115', 8, 'D')
    offset += 8

    // ACTIVE: "T"
    this.writeField(bufferView, offset, 'T', 1, 'L')
    offset += 1

    // Record 2 (not deleted)
    bufferView.setUint8(offset, 0x20) // Space = not deleted
    offset++

    // ID: "0002" + spaces
    this.writeField(bufferView, offset, '0002', 10, 'C')
    offset += 10

    // NAME: "Product B" + spaces
    this.writeField(bufferView, offset, 'Product B', 20, 'C')
    offset += 20

    // AMOUNT: "    750.50" (right-aligned)
    this.writeField(bufferView, offset, '    750.50', 10, 'N')
    offset += 10

    // DATE: "20231201"
    this.writeField(bufferView, offset, '20231201', 8, 'D')
    offset += 8

    // ACTIVE: "F"
    this.writeField(bufferView, offset, 'F', 1, 'L')

    return buffer
  }

  /**
   * Create a DBF file with deleted records
   */
  static createDBFWithDeletedRecords(): ArrayBuffer {
    const simpleDBF = this.createSimpleDBF()
    const view = new DataView(simpleDBF)

    // Mark second record as deleted (offset = header size + first record)
    const headerSize = view.getUint16(8, true)
    const recordSize = view.getUint16(10, true)
    const secondRecordOffset = headerSize + recordSize

    view.setUint8(secondRecordOffset, 0x2a) // '*' = deleted

    return simpleDBF
  }

  /**
   * Create a DBF file with unsupported version
   */
  static createUnsupportedVersionDBF(): ArrayBuffer {
    const simpleDBF = this.createSimpleDBF()
    const view = new DataView(simpleDBF)

    // Change version to unsupported value (dBase II)
    view.setUint8(0, 0x02)

    return simpleDBF
  }

  /**
   * Create a truncated DBF file
   */
  static createTruncatedDBF(): ArrayBuffer {
    const simpleDBF = this.createSimpleDBF()

    // Truncate to half size
    const truncatedSize = Math.floor(simpleDBF.byteLength / 2)
    const truncated = simpleDBF.slice(0, truncatedSize)

    return truncated
  }

  /**
   * Create an empty DBF file (0 records)
   */
  static createEmptyDBF(): ArrayBuffer {
    const buffer = new ArrayBuffer(193) // Header with no records

    const view = new DataView(buffer)

    // Version (dBase III)
    view.setUint8(0, 0x03)

    // Last update date: 2024-01-01
    view.setUint8(1, 124) // 2024 - 1900 = 124
    view.setUint8(2, 1) // January
    view.setUint8(3, 1) // Day 1

    // Record count: 0
    view.setUint32(4, 0, true)

    // Header size: 193 bytes
    view.setUint16(8, 193, true)

    // Record size: 50 bytes
    view.setUint16(10, 50, true)

    // Same fields as simple DBF
    this.writeFieldDescriptor(view, 32, 'ID', 'C', 10, 0)
    this.writeFieldDescriptor(view, 64, 'NAME', 'C', 20, 0)
    this.writeFieldDescriptor(view, 96, 'AMOUNT', 'N', 10, 2)
    this.writeFieldDescriptor(view, 128, 'DATE', 'D', 8, 0)
    this.writeFieldDescriptor(view, 160, 'ACTIVE', 'L', 1, 0)

    // Field descriptor terminator
    view.setUint8(192, 0x0d)

    return buffer
  }

  /**
   * Create a DBF file with invalid field type
   */
  static createInvalidFieldTypeDBF(): ArrayBuffer {
    const simpleDBF = this.createSimpleDBF()
    const view = new DataView(simpleDBF)

    // Change AMOUNT field type to unsupported 'F' (Float)
    view.setUint8(96 + 11, 'F'.charCodeAt(0)) // Offset: field start + 11

    return simpleDBF
  }

  /**
   * Helper: Write field descriptor
   */
  private static writeFieldDescriptor(
    view: DataView,
    offset: number,
    name: string,
    type: string,
    length: number,
    decimalCount: number
  ): void {
    // Field name (ASCII, null-terminated)
    for (let i = 0; i < Math.min(name.length, 11); i++) {
      view.setUint8(offset + i, name.charCodeAt(i))
    }

    // Field type
    view.setUint8(offset + 11, type.charCodeAt(0))

    // Field length
    view.setUint8(offset + 16, length)

    // Decimal count
    view.setUint8(offset + 17, decimalCount)
  }

  /**
   * Helper: Write field value
   */
  private static writeField(
    view: DataView,
    offset: number,
    value: string,
    length: number,
    type: string
  ): void {
    // For character fields, left-justify and space-pad
    // For numeric fields, right-justify and space-pad
    const paddedValue = type === 'N' ? value.padStart(length, ' ') : value.padEnd(length, ' ')

    for (let i = 0; i < length; i++) {
      const char = i < paddedValue.length ? paddedValue.charCodeAt(i) : 0x20
      view.setUint8(offset + i, char)
    }
  }

  /**
   * Convert ArrayBuffer to File object for testing
   */
  static bufferToFile(buffer: ArrayBuffer, filename = 'test.dbf'): File {
    const blob = new Blob([buffer], { type: 'application/x-dbf' })
    return new File([blob], filename, { type: 'application/x-dbf' })
  }
}
