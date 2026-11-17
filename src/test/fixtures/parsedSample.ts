import { DBFParser } from '@/services/dbfParser'
import { createSyntheticBundleFiles } from '@/services/syntheticData'
import type { ParsedFile } from '@/types/schema'

/** Parses the bundled synthetic files through DBFParser into ParsedFile objects. */
export async function parseSampleFiles(): Promise<ParsedFile[]> {
  const out: ParsedFile[] = []
  for (const file of createSyntheticBundleFiles()) {
    const r = await new DBFParser().parseFile(file)
    out.push({
      fileName: file.name,
      header: r.header!,
      descriptors: r.descriptors!,
      records: r.records!,
      warnings: []
    })
  }
  return out
}
