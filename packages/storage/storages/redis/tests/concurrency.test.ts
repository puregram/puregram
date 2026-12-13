/* eslint-disable @typescript-eslint/require-await -- client methods are async by contract */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { RedisLikeClient } from '../src/storage'
import { RedisStorage } from '../src/storage'

const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6D2B79F5) | 0

  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)

  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t

  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const makeClient = () => {
  const store = new Map<string, { value: string, expiresAt?: number }>()

  const live = (key: string) => {
    const entry = store.get(key)

    if (entry?.expiresAt !== undefined && Date.now() >= entry.expiresAt) {
      store.delete(key)

      return undefined
    }

    return entry
  }

  const client: RedisLikeClient = {
    get: async key => live(key)?.value ?? null,
    set: (async (key: string, value: string, mode?: 'PX', ms?: number) => {
      store.set(key, mode === 'PX' ? { value, expiresAt: Date.now() + ms! } : { value })

      return 'OK'
    }) as RedisLikeClient['set'],
    del: async key => store.delete(key) ? 1 : 0,
    exists: async key => live(key) === undefined ? 0 : 1,
    expire: async () => 0,
    pexpire: async (key, ms) => {
      const entry = live(key)

      if (entry === undefined) {
        return 0
      }

      entry.expiresAt = Date.now() + ms

      return 1
    },
    keys: async () => [...store.keys()].filter(key => live(key) !== undefined)
  }

  return { client, store }
}

describe('RedisStorage', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(10_000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keys() terminates when the scan wrapper reports the end cursor as a number', async () => {
    const pages = [['p:a'], ['p:b']]
    let call = 0
    const { client } = makeClient()

    client.scan = async () => {
      const page = pages[call++]

      if (call > 5) {
        throw new Error('scan never terminated')
      }

      return [(call < pages.length ? call : 0) as unknown as string, page ?? []]
    }

    const listed: string[] = []

    for await (const key of new RedisStorage({ client, prefix: 'p:' }).keys()) {
      listed.push(key)
    }

    expect(listed).toEqual(['a', 'b'])
  })

  const seeds = Array.from({ length: 40 }, (_, i) => i + 1)

  it.each(seeds)('seed %i matches a map model with sliding ttl', async (seed) => {
    const rand = mulberry32(seed)
    const { client } = makeClient()
    const storage = new RedisStorage<number>({ client, ttlMs: 100 })
    const model = new Map<string, number>()
    const expiry = new Map<string, number>()
    const keys = ['a', 'b', 'c', 'd']

    const alive = (key: string) => model.has(key) && Date.now() < expiry.get(key)!
    const drop = (key: string) => {
      model.delete(key)
      expiry.delete(key)
    }

    for (let step = 0; step < 120; step++) {
      const key = keys[Math.floor(rand() * keys.length)]!
      const roll = rand()
      const where = `seed ${seed} step ${step}`

      if (roll < 0.3) {
        const value = Math.floor(rand() * 1000)

        await storage.set(key, value)
        model.set(key, value)
        expiry.set(key, Date.now() + 100)
      } else if (roll < 0.5) {
        if (model.has(key) && !alive(key)) {
          drop(key)
        }

        expect(await storage.get(key), where).toBe(model.get(key))
      } else if (roll < 0.6) {
        await storage.delete(key)
        drop(key)
      } else if (roll < 0.75) {
        expect(await storage.has(key), where).toBe(alive(key))
      } else if (roll < 0.85) {
        await storage.touch(key)

        if (alive(key)) {
          expiry.set(key, Date.now() + 100)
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
  })
})
