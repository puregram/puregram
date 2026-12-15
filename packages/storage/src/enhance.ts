/* eslint-disable @typescript-eslint/require-await -- KVStorage contract is async */
import type { KVStorage, TtlStorage } from './kv-storage'
import { isTtlStorage } from './kv-storage'

/** options accepted by {@link enhanceStorage} */
export interface EnhanceStorageOptions {
  /**
   * when set, `set` keeps a still-future `__exp` (unix ms) already on the stored envelope instead of
   * dropping it. an expired `__exp` is never carried over
   */
  millisecondPrecision?: boolean
  /**
   * versioned migrations applied lazily on read. keyed by the target version —
   * `migrations[1]` upgrades v0 (unversioned legacy data) to v1, `migrations[2]`
   * runs after to upgrade v1 to v2, and so on. the latest key wins as the
   * "current version" written by `set`
   * a migration must not call back into the same wrapper for the same key, it would wait on itself
   */
  migrations?: Record<number, (data: unknown) => unknown>
}

interface Envelope<V> {
  __v: number
  __exp?: number
  data: V
}

const ENVELOPE_SHAPE: keyof Envelope<unknown> = '__v'

// eslint-disable-next-line local-rules/no-redundant-return-type -- type predicate needed for narrowing
const isEnvelope = (value: unknown): value is Envelope<unknown> => (
  typeof value === 'object' && value !== null && ENVELOPE_SHAPE in value
)

const isExpired = (envelope: Envelope<unknown>) => envelope.__exp !== undefined && Date.now() > envelope.__exp

const latestVersion = (migrations: Record<number, unknown>) => {
  const keys = Object.keys(migrations).map(Number).filter(n => Number.isFinite(n))

  if (keys.length === 0) {
    return 0
  }

  return Math.max(...keys)
}

/**
 * wraps a base {@link KVStorage} with versioned migrations and optional
 * per-entry expiry encoded inline as `__exp`. envelope keys (`__v`, `__exp`,
 * `data`) are namespaced to minimise collision with user payloads.
 * `touch` is forwarded when the base is a {@link TtlStorage}, so sliding ttl survives the wrapper.
 * `keys` skips expired entries; it reads each entry (one `get` per key) and may be stale under concurrent writes.
 * `values` and `entries` are forwarded when the base has them: unwrapped, migrated in memory, expired entries skipped
 */
export function enhanceStorage<V> (base: TtlStorage<unknown>, opts?: EnhanceStorageOptions): TtlStorage<V>
export function enhanceStorage<V> (base: KVStorage<unknown>, opts?: EnhanceStorageOptions): KVStorage<V>
export function enhanceStorage<V> (base: KVStorage<unknown>, opts: EnhanceStorageOptions = {}) {
  const migrations = opts.migrations ?? {}
  const target = latestVersion(migrations)

  const runMigrations = async (raw: unknown, from: number) => {
    let current: unknown = raw
    let v = from

    while (v < target) {
      const next = v + 1
      const migrate = migrations[next]

      if (migrate === undefined) {
        v = next
        continue
      }

      current = await migrate(current)
      v = next
    }

    return current as V
  }

  const decode = async (raw: unknown) => {
    if (!isEnvelope(raw)) {
      return { value: await runMigrations(raw, 0) }
    }

    if (isExpired(raw)) {
      return undefined
    }

    return { value: raw.__v < target ? await runMigrations(raw.data, raw.__v) : raw.data as V }
  }

  const unchanged = async (key: string, raw: unknown) => JSON.stringify(await base.get(key)) === JSON.stringify(raw)

  const tails = new Map<string, Promise<void>>()

  const exclusive = <T>(key: string, task: () => Promise<T>) => {
    const run = (tails.get(key) ?? Promise.resolve()).then(task)
    const tail = run.then(() => {}, () => {})

    tails.set(key, tail)

    tail.then(() => {
      if (tails.get(key) === tail) {
        tails.delete(key)
      }
    }).catch(() => {})

    return run
  }

  const enhanced: KVStorage<V> = {
    get: (key: string) => exclusive(key, async () => {
      const raw = await base.get(key)

      if (raw === undefined) {
        return undefined
      }

      if (isEnvelope(raw)) {
        if (isExpired(raw)) {
          if (await unchanged(key, raw)) {
            await base.delete(key)
          }

          return undefined
        }

        if (raw.__v < target) {
          const migrated = await runMigrations(raw.data, raw.__v)
          const envelope: Envelope<V> = { __v: target, data: migrated }

          if (raw.__exp !== undefined) {
            envelope.__exp = raw.__exp
          }

          if (await unchanged(key, raw)) {
            await base.set(key, envelope)
          }

          return migrated
        }

        return raw.data as V
      }

      // legacy unversioned data — treat as v0 and migrate forward
      const migrated = await runMigrations(raw, 0)
      const envelope: Envelope<V> = { __v: target, data: migrated }

      if (await unchanged(key, raw)) {
        await base.set(key, envelope)
      }

      return migrated
    }),

    set: (key: string, value: V) => exclusive(key, async () => {
      const envelope: Envelope<V> = { __v: target, data: value }

      if (opts.millisecondPrecision === true) {
        const existing = await base.get(key)

        if (isEnvelope(existing) && existing.__exp !== undefined && existing.__exp > Date.now()) {
          envelope.__exp = existing.__exp
        }
      }

      await base.set(key, envelope)
    }),

    delete: (key: string) => exclusive(key, () => Promise.resolve(base.delete(key))),
    has: (key: string) => exclusive(key, async () => {
      const raw = await base.get(key)

      if (raw === undefined) {
        return base.has(key)
      }

      if (isEnvelope(raw) && isExpired(raw)) {
        if (await unchanged(key, raw)) {
          await base.delete(key)
        }

        return false
      }

      return true
    })
  }

  const baseKeys = base.keys

  if (baseKeys !== undefined) {
    enhanced.keys = async function * () {
      for await (const key of baseKeys.call(base)) {
        const raw = await base.get(key)

        if (!isEnvelope(raw) || !isExpired(raw)) {
          yield key
        }
      }
    }
  }

  const baseValues = base.values

  if (baseValues !== undefined) {
    enhanced.values = async function * () {
      for await (const raw of baseValues.call(base)) {
        const decoded = await decode(raw)

        if (decoded !== undefined) {
          yield decoded.value
        }
      }
    }
  }

  const baseEntries = base.entries

  if (baseEntries !== undefined) {
    enhanced.entries = async function * () {
      for await (const [key, raw] of baseEntries.call(base)) {
        const decoded = await decode(raw)

        if (decoded !== undefined) {
          yield [key, decoded.value] as const
        }
      }
    }
  }

  if (isTtlStorage(base)) {
    (enhanced as TtlStorage<V>).touch = (key: string) => exclusive(key, () => base.touch(key))
  }

  return enhanced
}
