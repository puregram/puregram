import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SqliteLikeDatabase, SqliteLikeStatement } from '../src/storage'
import { SqliteStorage } from '../src/storage'

type DatabaseSyncCtor = new (path: string) => SqliteLikeDatabase & { close: () => void }

const loadDatabaseSync = () => {
  try {
    return (createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: DatabaseSyncCtor }).DatabaseSync
  } catch {
    return undefined
  }
}

const DatabaseSync = loadDatabaseSync()

const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6D2B79F5) | 0

  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)

  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t

  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

describe.skipIf(DatabaseSync === undefined)('SqliteStorage against real sqlite', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(10_000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('evicting an expired row does not delete a fresh value a second connection wrote meanwhile', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'puregram-sqlite-'))

    try {
      const file = join(dir, 'kv.db')
      const writer = new DatabaseSync!(file)
      const reader = new DatabaseSync!(file)
      const fresh = new SqliteStorage<string>({ db: writer, ttlMs: 60_000 })
      const old = new SqliteStorage<string>({ db: writer, ttlMs: 100 })

      await old.set('k', 'old')
      vi.setSystemTime(10_500)

      const racing: SqliteLikeDatabase = {
        exec: sql => reader.exec(sql),
        prepare: (sql): SqliteLikeStatement => {
          const statement = reader.prepare(sql)

          if (!sql.startsWith('SELECT value')) {
            return statement
          }

          return {
            run: (...params) => statement.run(...params),
            all: (...params) => statement.all(...params),
            get: (...params) => {
              const row = statement.get(...params)

              fresh.set('k', 'fresh').catch(() => undefined)

              return row
            }
          }
        }
      }

      const subject = new SqliteStorage<string>({ db: racing })

      expect(await subject.get('k')).toBeUndefined()
      expect(await fresh.get('k')).toBe('fresh')

      writer.close()
      reader.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  const seeds = Array.from({ length: 40 }, (_, i) => i + 1)

  it.each(seeds)('seed %i matches a map model with sliding ttl', async (seed) => {
    const rand = mulberry32(seed)
    const db = new DatabaseSync!(':memory:')
    const storage = new SqliteStorage<number>({ db, ttlMs: 100 })
    const model = new Map<string, number>()
    const expiry = new Map<string, number>()
    const keys = ['a', 'b', 'c', 'd']

    const alive = (key: string) => model.has(key) && Date.now() <= expiry.get(key)!
    const drop = (key: string) => {
      model.delete(key)
      expiry.delete(key)
    }

    for (let step = 0; step < 120; step++) {
      const key = keys[Math.floor(rand() * keys.length)]!
      const roll = rand()
      const where = `seed ${seed} step ${step}`

      if (roll < 0.25) {
        const value = Math.floor(rand() * 1000)

        await storage.set(key, value)
        model.set(key, value)
        expiry.set(key, Date.now() + 100)
      } else if (roll < 0.45) {
        if (model.has(key) && !alive(key)) {
          drop(key)
        }

        expect(await storage.get(key), where).toBe(model.get(key))
      } else if (roll < 0.55) {
        await storage.delete(key)
        drop(key)
      } else if (roll < 0.7) {
        expect(await storage.has(key), where).toBe(alive(key))
      } else if (roll < 0.8) {
        await storage.touch(key)

        if (alive(key)) {
          expiry.set(key, Date.now() + 100)
        }
      } else if (roll < 0.85) {
        storage.sweep()

        for (const candidate of keys) {
          if (model.has(candidate) && !alive(candidate)) {
            drop(candidate)
          }
        }
      } else if (roll < 0.92) {
        const listed: string[] = []

        for await (const listedKey of storage.keys()) {
          listed.push(listedKey)
        }

        expect(listed.sort(), where).toEqual(keys.filter(alive).sort())
      } else {
        vi.setSystemTime(Date.now() + Math.floor(rand() * 80))
      }
    }

    db.close()
  })
})
