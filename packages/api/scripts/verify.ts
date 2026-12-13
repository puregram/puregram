import { readFile, readdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { generatedFiles } from './lib/emitter/generated-files'
import { loadLatestSchema } from './lib/emitter/load-schema'
import { applyMethodReturnOverrides } from './lib/emitter/method-overrides'
import { applySoftEnums } from './lib/emitter/soft-enums'

async function main () {
  const schema = await loadLatestSchema()

  applySoftEnums(schema)
  applyMethodReturnOverrides(schema)

  const expected = generatedFiles.map(([name, emit]) => [name, emit(schema)] as const)

  const here = dirname(fileURLToPath(import.meta.url))
  const generatedDir = resolve(here, '..', 'src', 'generated')

  let drifted = 0
  let stale = 0

  for (const [name, content] of expected) {
    const path = resolve(generatedDir, name)
    let onDisk: string

    try {
      onDisk = await readFile(path, 'utf8')
    } catch {
      console.error(`[verify] missing: ${name}`)
      drifted++
      continue
    }

    if (onDisk !== content) {
      console.error(`[verify] drift detected: ${name}`)
      drifted++
    }
  }

  const known = new Set(generatedFiles.map(([name]) => name))

  for (const name of await readdir(generatedDir)) {
    if (name.endsWith('.ts') && !known.has(name)) {
      console.error(`[verify] stale file not in manifest: ${name} (yarn emit never deletes files, remove it by hand)`)
      stale++
    }
  }

  if (drifted > 0) {
    console.error(`[verify] ${drifted} file(s) drifted. run "yarn emit" to regenerate, then commit.`)
  }

  if (drifted > 0 || stale > 0) {
    process.exit(1)
  }

  console.log('[verify] ok — generated/ matches schema')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
