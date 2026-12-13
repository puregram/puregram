/* eslint-disable @typescript-eslint/require-await -- KVStorage contract is async */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { enhanceStorage } from '../src/enhance'
import type { KVStorage } from '../src/kv-storage'

class JsonBase implements KVStorage<unknown> {
  readonly data = new Map<string, string>()
  beforeGet?: (key: string) => Promise<void>
  afterGet?: (key: string) => Promise<void>

  async get (key: string) {
    await this.beforeGet?.(key)

    const raw = this.data.get(key)
    const value = raw === undefined ? undefined : JSON.parse(raw) as unknown

    await this.afterGet?.(key)

    return value
  }

  async * keys () {
    for (const key of [...this.data.keys()]) {
      yield key
    }
  }

  async set (key: string, value: unknown) {
    this.data.set(key, JSON.stringify(value))
  }

  async delete (key: string) {
    this.data.delete(key)
  }

  async has (key: string) {
    return this.data.has(key)
  }

  json (key: string) {
    const raw = this.data.get(key)

    return raw === undefined ? undefined : JSON.parse(raw) as unknown
  }
}

const tick = async (times: number) => {
  for (let i = 0; i < times; i++) {
    await Promise.resolve()
  }
}

describe('enhanceStorage() overlapping operations on one key', () => {
  it('concurrent reads of legacy data run the migration once', async () => {
    const base = new JsonBase()
    const migrate = vi.fn((data: unknown) => ({ ...(data as object), migrated: true }))

    await base.set('k', { a: 1 })

    const s = enhanceStorage(base, { migrations: { 1: migrate } })
    const results = await Promise.all([s.get('k'), s.get('k'), s.get('k'), s.has('k')])

    expect(migrate).toHaveBeenCalledTimes(1)
    expect(results).toEqual([{ a: 1, migrated: true }, { a: 1, migrated: true }, { a: 1, migrated: true }, true])
    expect(base.json('k')).toEqual({ __v: 1, data: { a: 1, migrated: true } })
  })

  it('a set issued during a slow migration lands after it', async () => {
    const base = new JsonBase()
    const gate = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()

    await base.set('k', { a: 1 })

    const s = enhanceStorage<object>(base, {
      migrations: {
        1: async (data) => {
          entered.resolve()
          await gate.promise

          return { ...(data as object), migrated: true }
        }
      }
    })

    const read = s.get('k')

    await entered.promise

    const write = s.set('k', { fresh: true })

    gate.resolve()

    expect(await read).toEqual({ a: 1, migrated: true })
    await write
    expect(base.json('k')).toEqual({ __v: 1, data: { fresh: true } })
  })

  it('a delete issued during a slow migration lands after it', async () => {
    const base = new JsonBase()
    const gate = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()

    await base.set('k', { a: 1 })

    const s = enhanceStorage<object>(base, {
      migrations: {
        1: async (data) => {
          entered.resolve()
          await gate.promise

          return data
        }
      }
    })

    const read = s.get('k')

    await entered.promise

    const removal = s.delete('k')

    gate.resolve()
    await Promise.all([read, removal])

    expect(base.data.has('k')).toBe(false)
    expect(await s.get('k')).toBeUndefined()
  })

  it('a throwing migration rejects the read, keeps the stored data, and does not poison the key', async () => {
    const base = new JsonBase()
    let attempts = 0

    await base.set('k', { a: 1 })

    const s = enhanceStorage<object>(base, {
      migrations: {
        1: (data) => {
          if (++attempts === 1) {
            throw new Error('bad migration')
          }

          return data
        }
      }
    })

    await expect(s.get('k')).rejects.toThrow('bad migration')
    expect(base.json('k')).toEqual({ a: 1 })
    expect(await s.get('k')).toEqual({ a: 1 })
    await s.set('k', { b: 2 })
    expect(await s.get('k')).toEqual({ b: 2 })
  })

  it('a failing base write rejects that operation only', async () => {
    const base = new JsonBase()
    const s = enhanceStorage<number>(base)
    const realSet = base.set.bind(base)
    let failures = 1

    base.set = async (key, value) => {
      if (failures-- > 0) {
        throw new Error('write failed')
      }

      await realSet(key, value)
    }

    const first = s.set('k', 1)
    const second = s.set('k', 2)

    await expect(first).rejects.toThrow('write failed')
    await second
    expect(await s.get('k')).toBe(2)
  })

  it('operations on different keys do not wait for each other', async () => {
    const base = new JsonBase()
    const gate = Promise.withResolvers<void>()
    const s = enhanceStorage<number>(base)

    base.beforeGet = async (key) => {
      if (key === 'slow') {
        await gate.promise
      }
    }

    const slow = s.get('slow')

    await s.set('fast', 1)
    expect(await s.get('fast')).toBe(1)

    gate.resolve()
    await slow
  })
})

describe('enhanceStorage() over a backend shared with another writer', () => {
  it('a migration write-back does not overwrite a value another wrapper wrote meanwhile', async () => {
    const base = new JsonBase()
    const gate = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()

    await base.set('k', { a: 1 })

    const slow = enhanceStorage<object>(base, {
      migrations: {
        1: async (data) => {
          entered.resolve()
          await gate.promise

          return { ...(data as object), migrated: true }
        }
      }
    })
    const other = enhanceStorage<object>(base, { migrations: { 1: data => data } })

    const read = slow.get('k')

    await entered.promise
    await other.set('k', { fresh: true })
    gate.resolve()
    await read

    expect(base.json('k')).toEqual({ __v: 1, data: { fresh: true } })
  })

  it('eviction of an expired entry does not delete a fresh value another wrapper wrote meanwhile', async () => {
    const base = new JsonBase()
    const reading = Promise.withResolvers<void>()
    const proceed = Promise.withResolvers<void>()
    let reads = 0

    await base.set('k', { __v: 0, __exp: Date.now() - 1000, data: 'old' })

    const s = enhanceStorage<string>(base)
    const other = enhanceStorage<string>(base)

    base.afterGet = async () => {
      if (++reads === 1) {
        reading.resolve()
        await proceed.promise
      }
    }

    const read = s.get('k')

    await reading.promise
    await other.set('k', 'fresh')
    proceed.resolve()

    expect(await read).toBeUndefined()
    expect(await other.get('k')).toBe('fresh')
  })
})

describe('enhanceStorage() expiry envelope with a controlled clock', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('an entry is readable at its exact deadline and gone one millisecond later', async () => {
    const base = new JsonBase()
    const s = enhanceStorage<string>(base)

    await base.set('k', { __v: 0, __exp: 2_000, data: 'v' })

    vi.setSystemTime(2_000)
    expect(await s.get('k')).toBe('v')
    expect(await s.has('k')).toBe(true)

    vi.setSystemTime(2_001)
    expect(await s.has('k')).toBe(false)
    expect(base.data.has('k')).toBe(false)
  })

  it('a rewrite keeps a future deadline with millisecondPrecision and drops an elapsed one', async () => {
    const base = new JsonBase()
    const s = enhanceStorage<string>(base, { millisecondPrecision: true })

    await base.set('live', { __v: 0, __exp: 5_000, data: 'a' })
    await base.set('dead', { __v: 0, __exp: 500, data: 'a' })

    await s.set('live', 'b')
    await s.set('dead', 'b')

    expect(base.json('live')).toEqual({ __v: 0, __exp: 5_000, data: 'b' })
    expect(base.json('dead')).toEqual({ __v: 0, data: 'b' })
  })

  it('a migration keeps the deadline of the entry it upgrades', async () => {
    const base = new JsonBase()
    const s = enhanceStorage<number>(base, { migrations: { 1: data => (data as number) + 1 } })

    await base.set('k', { __v: 0, __exp: 5_000, data: 1 })

    expect(await s.get('k')).toBe(2)
    expect(base.json('k')).toEqual({ __v: 1, __exp: 5_000, data: 2 })

    vi.setSystemTime(5_001)
    expect(await s.get('k')).toBeUndefined()
  })

  it('keys() omits entries that expired after the listing started', async () => {
    const base = new JsonBase()
    const s = enhanceStorage<string>(base)
    const keys = s.keys!()

    base.data.set('a', JSON.stringify({ __v: 0, __exp: 1_500, data: 1 }))
    base.data.set('b', JSON.stringify({ __v: 0, data: 2 }))

    const iterator = keys[Symbol.asyncIterator]()

    vi.setSystemTime(1_501)

    const seen: string[] = []

    for (let step = await iterator.next(); step.done !== true; step = await iterator.next()) {
      seen.push(step.value)
    }

    expect(seen).toEqual(['b'])
  })
})

const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6D2B79F5) | 0

  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)

  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t

  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

describe('enhanceStorage() seeded concurrent operations', () => {
  const seeds = Array.from({ length: 40 }, (_, i) => i + 1)

  it.each(seeds)('seed %i behaves like the operations applied one by one in submission order', async (seed) => {
    const rand = mulberry32(seed)
    const base = new JsonBase()
    const keys = ['k0', 'k1', 'k2']

    for (const key of keys) {
      if (rand() < 0.5) {
        await base.set(key, { n: 0 })
      }
    }

    base.beforeGet = () => tick(Math.floor(rand() * 6))

    const s = enhanceStorage<{ n: number }>(base, {
      migrations: {
        1: async (data) => {
          await tick(Math.floor(rand() * 6))

          return { n: (data as { n: number }).n + 100 }
        }
      }
    })

    const model = new Map<string, number>()

    for (const key of keys) {
      const legacy = base.json(key) as { n: number } | undefined

      if (legacy !== undefined) {
        model.set(key, legacy.n + 100)
      }
    }

    const expected: unknown[] = []
    const pending: Promise<unknown>[] = []

    for (let i = 0; i < 30; i++) {
      const key = keys[Math.floor(rand() * keys.length)]!
      const roll = rand()

      if (roll < 0.35) {
        expected.push(model.get(key) === undefined ? undefined : { n: model.get(key) })
        pending.push(s.get(key))
      } else if (roll < 0.65) {
        const n = Math.floor(rand() * 1000)

        model.set(key, n)
        expected.push(undefined)
        pending.push(s.set(key, { n }).then(() => undefined))
      } else if (roll < 0.8) {
        model.delete(key)
        expected.push(undefined)
        pending.push(s.delete(key).then(() => undefined))
      } else {
        expected.push(model.has(key))
        pending.push(s.has(key))
      }
    }

    expect(await Promise.all(pending), `replay with seed ${seed}`).toEqual(expected)

    for (const key of keys) {
      expect(await s.get(key)).toEqual(model.get(key) === undefined ? undefined : { n: model.get(key) })
    }
  })
})
