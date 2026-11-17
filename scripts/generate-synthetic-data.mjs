// Regenerates public/synthetic-data/*.dbf and docs/synthetic-data-schema.md.
// Local only: no network access. Run with `npm run generate:synthetic` (Node >= 22.6).
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { generateSyntheticDBFFiles } from '../src/services/syntheticData/generator.ts'
import { renderSchemaReference } from '../src/services/syntheticData/schemaReference.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'public', 'synthetic-data')
mkdirSync(outDir, { recursive: true })
for (const { fileName, bytes } of generateSyntheticDBFFiles()) {
  writeFileSync(join(outDir, fileName), bytes)
}
writeFileSync(join(root, 'docs', 'synthetic-data-schema.md'), renderSchemaReference() + '\n')
