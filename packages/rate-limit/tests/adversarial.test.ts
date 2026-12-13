import { MemoryStorage } from '@puregram/storage'
import type { KVStorage } from '@puregram/storage'
import { Telegram } from 'puregram'
import { describe, expect, it } from 'vitest'

import { hit } from '../src/core'
import { rateLimitFilter } from '../src/filter'
import { rateLimitMiddleware } from '../src/middleware'
import { rateLimit } from '../src/plugin'
import type { AnyUpdate, RateLimitEntry } from '../src/types'

const STUB_BOT = { id: 1, is_bot: true as const, first_name: 'bot', username: 'testbot' }

const makeTg = (storage = new MemoryStorage<RateLimitEntry>()) =>
  new Telegram({ token: 'TEST', bot: STUB_BOT }).extend(rateLimit({ storage }))

const asUpdate = (value: unknown) => value as AnyUpdate

const sharedBackend = () => {
  const backend = new Map<string, RateLimitEntry>()
  const gates: (() => void)[] = []
  const view = (): KVStorage<RateLimitEntry> => ({
    get: async (key) => {
      const value = backend.get(key)

      await new Promise<void>(resolve => gates.push(resolve))

      return value
    },
    set: (key, value) => {
      backend.set(key, value)

      return Promise.resolve()
    },
    delete: (key) => {
      backend.delete(key)

      return Promise.resolve()
    },
    has: key => Promise.resolve(backend.has(key))
  })

  return { backend, gates, view }
}

describe('counters under concurrency', () => {
  it('50 concurrent hits on one key admit exactly the limit', async () => {
    const t = makeTg()

    await t.start()

    const results = await Promise.all(Array.from({ length: 50 }, () => t.rateLimit.hit('k', 7, 60)))

    expect(results.filter(r => r === null)).toHaveLength(7)
    expect((await t.rateLimit.storage.get('k'))?.hits).toBe(7)
  })

  it('concurrent hits on different keys do not serialize behind each other', async () => {
    const storage = new MemoryStorage<RateLimitEntry>()
    const release: (() => void)[] = []
    const slow: KVStorage<RateLimitEntry> = {
      get: async (key) => {
        if (key === 'slow') {
          await new Promise<void>(resolve => release.push(resolve))
        }

        return storage.get(key)
      },
      set: (key, value) => storage.set(key, value),
      delete: key => storage.delete(key),
      has: key => storage.has(key)
    }

    const slowHit = hit(slow, 'slow', 1, 60, 1_000)
    const fastHit = await hit(slow, 'fast', 1, 60, 1_000)

    expect(fastHit).toEqual({ allowed: true })
    expect(release).toHaveLength(1)

    release[0]?.()

    expect(await slowHit).toEqual({ allowed: true })
  })

  it('two storage objects over one backend each admit the limit: serialization is per object', async () => {
    const shared = sharedBackend()
    const a = shared.view()
    const b = shared.view()

    const first = hit(a, 'k', 1, 60, 1_000)
    const second = hit(b, 'k', 1, 60, 1_000)

    await Promise.resolve()
    await Promise.resolve()

    while (shared.gates.length > 0) {
      shared.gates.shift()?.()
      await Promise.resolve()
    }

    const outcomes = await Promise.all([first, second])

    expect(outcomes.filter(o => o.allowed)).toHaveLength(2)
  })

  it('one storage object shared by two plugin instances keeps the limit', async () => {
    const storage = new MemoryStorage<RateLimitEntry>()
    const one = makeTg(storage)
    const two = makeTg(storage)

    await Promise.all([one.start(), two.start()])

    const results = await Promise.all([
      ...Array.from({ length: 5 }, () => one.rateLimit.hit('k', 4, 60)),
      ...Array.from({ length: 5 }, () => two.rateLimit.hit('k', 4, 60))
    ])

    expect(results.filter(r => r === null)).toHaveLength(4)
  })
})

describe('window boundaries on a controlled clock', () => {
  it('blocks through resetAt - 1 and admits a fresh window exactly at resetAt', async () => {
    const storage = new MemoryStorage<RateLimitEntry>()

    expect(await hit(storage, 'k', 1, 10, 5_000)).toEqual({ allowed: true })
    expect(await hit(storage, 'k', 1, 10, 14_999)).toEqual({ allowed: false, retryAfter: 1 })
    expect(await hit(storage, 'k', 1, 10, 15_000)).toEqual({ allowed: true })
    expect(await storage.get('k')).toEqual({ hits: 1, resetAt: 25_000 })
  })

  it('reports retryAfter rounded up to whole seconds', async () => {
    const storage = new MemoryStorage<RateLimitEntry>()

    await hit(storage, 'k', 1, 10, 0)

    expect(await hit(storage, 'k', 1, 10, 9_001)).toEqual({ allowed: false, retryAfter: 1 })
    expect(await hit(storage, 'k', 1, 10, 8_999)).toEqual({ allowed: false, retryAfter: 2 })
    expect(await hit(storage, 'k', 1, 10, 1)).toEqual({ allowed: false, retryAfter: 10 })
  })

  it('a clock that steps backwards keeps the current window', async () => {
    const storage = new MemoryStorage<RateLimitEntry>()

    await hit(storage, 'k', 1, 10, 100_000)

    expect(await hit(storage, 'k', 1, 10, 1_000)).toEqual({ allowed: false, retryAfter: 109 })
  })
})

describe('invalid budgets', () => {
  it.each([
    [Number.NaN, 60],
    [-1, 60],
    [5, 0],
    [5, -10],
    [5, Number.NaN],
    [5, Number.POSITIVE_INFINITY]
  ])('hit(limit=%s, window=%s) throws a RangeError and writes nothing', (limit, window) => {
    const storage = new MemoryStorage<RateLimitEntry>()

    expect(() => hit(storage, 'k', limit, window, 1_000)).toThrow(RangeError)
    expect(storage.size).toBe(0)
  })

  it('accepts an infinite limit and a zero limit', async () => {
    const storage = new MemoryStorage<RateLimitEntry>()

    expect(await hit(storage, 'inf', Number.POSITIVE_INFINITY, 60, 1_000)).toEqual({ allowed: true })
    expect(await hit(storage, 'zero', 0, 60, 1_000)).toEqual({ allowed: false, retryAfter: 60 })
  })

  it.each([
    [Number.NaN, 60],
    [5, 0],
    [5, Number.POSITIVE_INFINITY]
  ])('the filter and middleware factories reject limit=%s window=%s at construction', (limit, window) => {
    const t = makeTg()

    expect(() => rateLimitFilter(t, { limit, window })).toThrow(RangeError)
    expect(() => rateLimitMiddleware(t, { limit, window })).toThrow(RangeError)
  })

  it('tg.rateLimit.check surfaces the same error instead of locking the sender out', async () => {
    const t = makeTg()

    await t.start()
    await expect(t.rateLimit.check(asUpdate({ from: { id: 1 } }), { limit: 5, window: Number.NaN }))
      .rejects.toThrow(RangeError)
  })
})

describe('failing storage', () => {
  it('a rejecting write fails that hit only and later hits on the key proceed', async () => {
    const storage = new MemoryStorage<RateLimitEntry>()
    const original = storage.set.bind(storage)
    let failNext = true

    storage.set = async (key, value) => {
      if (failNext) {
        failNext = false
        throw new Error('write failed')
      }

      await original(key, value)
    }

    const first = hit(storage, 'k', 2, 60, 1_000)
    const second = hit(storage, 'k', 2, 60, 1_001)

    await expect(first).rejects.toThrow('write failed')
    expect(await second).toEqual({ allowed: true })
    expect((await storage.get('k'))?.hits).toBe(1)
  })
})
