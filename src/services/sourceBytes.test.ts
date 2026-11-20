import { describe, expect, it } from 'vitest'
import { DBFParser } from './dbfParser'
import { parseSourceSnapshot, readSourceSnapshot } from './sourceBytes'
import { generateSyntheticDBFFiles } from './syntheticData'

const files = generateSyntheticDBFFiles()

describe('original byte snapshots', () => {
  it('reads exactly the original bytes into a private buffer', async () => {
    for (const { fileName, bytes } of files) {
      const file = new File([bytes as BlobPart], fileName)
      const snapshot = await readSourceSnapshot(file)
      expect(snapshot).toEqual(bytes)
      expect(snapshot.buffer).not.toBe(bytes.buffer)
      snapshot[0] ^= 0xff // the snapshot is private: changing it never reaches the source
      expect(await readSourceSnapshot(file)).toEqual(bytes)
    }
  })

  it('falls back to FileReader when Blob.arrayBuffer is unavailable', async () => {
    const blob = new Blob([files[0].bytes as BlobPart])
    Object.defineProperty(blob, 'arrayBuffer', { value: undefined })
    expect(await readSourceSnapshot(blob)).toEqual(files[0].bytes)
  })

  it('parses the snapshot to exactly what parseFile produces, without modifying it', async () => {
    for (const { fileName, bytes } of files) {
      const snapshot = await readSourceSnapshot(new File([bytes as BlobPart], fileName))
      const before = snapshot.slice()
      const fromSnapshot = parseSourceSnapshot(snapshot)
      const fromFile = await new DBFParser().parseFile(new File([bytes as BlobPart], fileName))
      expect(fromSnapshot.success).toBe(true)
      expect(fromSnapshot).toEqual(fromFile)
      expect(snapshot).toEqual(before)
    }
  })

  it('parses a view with an offset by its own bytes only', () => {
    const { bytes } = files[1]
    const padded = new Uint8Array(bytes.length + 8)
    padded.set(bytes, 4)
    const view = padded.subarray(4, 4 + bytes.length)
    expect(parseSourceSnapshot(view)).toEqual(parseSourceSnapshot(bytes.slice()))
  })

  it('keeps parseFile and parseBuffer results identical for invalid input', async () => {
    const cases = [
      new Uint8Array(0),
      new Uint8Array([0x03]),
      new Uint8Array([0x99, ...files[0].bytes.slice(1)])
    ]
    for (const bytes of cases) {
      const viaFile = await new DBFParser().parseFile(new File([bytes as BlobPart], 'x.dbf'))
      const viaBuffer = new DBFParser().parseBuffer(bytes.slice().buffer)
      expect(viaBuffer).toEqual(viaFile)
      expect(viaBuffer.success).toBe(false)
    }
    const tiny = new DBFParser({ maxFileSize: 10 })
    expect(tiny.parseBuffer(files[0].bytes.slice().buffer).error).toBe(
      'File size exceeds maximum limit of 10 bytes'
    )
  })
})
