/**
 * Original DBF byte snapshots, kept in browser memory only.
 *
 * Each file is read exactly once into a private buffer. That same buffer is parsed and retained,
 * so the parsed records and the bytes later hashed for the import identity cannot diverge.
 * Snapshots are never written to localStorage, sessionStorage, IndexedDB, a server or a log.
 */

import type { ParseResult } from '@/types/dbf'
import { DBFParser } from './dbfParser'

function readWithFileReader(file: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(new Error('Failed to read file'))
    reader.readAsArrayBuffer(file)
  })
}

/** Reads the file once into a new buffer owned only by the returned snapshot. */
export async function readSourceSnapshot(file: Blob): Promise<Uint8Array> {
  const buffer =
    typeof file.arrayBuffer === 'function'
      ? await file.arrayBuffer()
      : await readWithFileReader(file)
  return new Uint8Array(buffer)
}

/** Parses exactly the snapshot's bytes. The snapshot is only read, never modified. */
export function parseSourceSnapshot(snapshot: Uint8Array): ParseResult {
  const whole = snapshot.byteOffset === 0 && snapshot.byteLength === snapshot.buffer.byteLength
  const buffer = whole ? (snapshot.buffer as ArrayBuffer) : snapshot.slice().buffer
  return new DBFParser().parseBuffer(buffer)
}
