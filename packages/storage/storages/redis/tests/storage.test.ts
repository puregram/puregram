import { describe, expect, it, vi } from 'vitest'

import type { RedisLikeClient } from '../src/storage'
import { RedisStorage } from '../src/storage'

const globMatch = (pattern: string, text: string): boolean => {
  if (pattern === '') {
    return text === ''
  }

  const head = pattern[0]

  if (head === '*') {
    for (let i = 0; i <= text.length; i++) {
      if (globMatch(pattern.slice(1), text.slice(i))) {
        return true
      }
    }

    return false
  }

  if (text === '') {
    return false
  }

  if (head === '?') {
    return globMatch(pattern.slice(1), text.slice(1))
  }

  if (head === '\\') {
    return pattern.length > 1 && pattern[1] === text[0] && globMatch(pattern.slice(2), text.slice(1))
  }

  if (head === '[') {
    let i = 1
    const negate = pattern[i] === '^'

    if (negate) {
      i++
    }

    let hit = false

    while (i < pattern.length && pattern[i] !== ']') {
      if (pattern[i] === '\\' && i + 1 < pattern.length) {
        i++
        hit ||= pattern[i] === text[0]
      } else if (pattern[i + 1] === '-' && i + 2 < pattern.length && pattern[i + 2] !== ']') {
        const [lo, hi] = [pattern[i], pattern[i + 2]].sort()

        hit ||= text[0] >= lo && text[0] <= hi
        i += 2
      } else {
        hit ||= pattern[i] === text[0]
      }

      i++
    }

    return hit !== negate && globMatch(pattern.slice(i + 1), text.slice(1))
  }

  return head === text[0] && globMatch(pattern.slice(1), text.slice(1))
}

const makeMock = () => {
  const store = new Map<string, { v: string, exp?: number }>()

  const client: RedisLikeClient = {
    get: vi.fn((key: string) => {
      const entry = store.get(key)

      if (entry === undefined) {
        return Promise.resolve(null)
      }

      if (entry.exp !== undefined && Date.now() > entry.exp) {
        store.delete(key)

        return Promise.resolve(null)
      }

      return Promise.resolve(entry.v)
    }),
    set: vi.fn((key: string, value: string, mode?: 'PX', ms?: number) => {
      const entry: { v: string, exp?: number } = { v: value }

      if (mode === 'PX' && ms !== undefined) {
        entry.exp = Date.now() + ms
      }

      store.set(key, entry)

      return Promise.resolve('OK')
    }) as unknown as RedisLikeClient['set'],
    del: vi.fn((key: string) => {
      const had = store.delete(key)

      return Promise.resolve(had ? 1 : 0)
    }),
    exists: vi.fn((key: string) => Promise.resolve(store.has(key) ? 1 : 0)),
    expire: vi.fn((key: string, seconds: number) => {
      const entry = store.get(key)

      if (entry === undefined) {
        return Promise.resolve(0)
      }

      entry.exp = Date.now() + seconds * 1_000

      return Promise.resolve(1)
    }),
    pexpire: vi.fn((key: string, ms: number) => {
      const entry = store.get(key)

      if (entry === undefined) {
        return Promise.resolve(0)
      }

      entry.exp = Date.now() + ms

      return Promise.resolve(1)
    }),
    keys: vi.fn((pattern: string) => Promise.resolve([...store.keys()].filter(k => globMatch(pattern, k))))
  }

  return { client, store }
}

describe('RedisStorage', () => {
  it('round-trips primitive and object values through JSON', async () => {
    const { client } = makeMock()
    const s = new RedisStorage<{ counter: number }>({ client })

    await s.set('k', { counter: 1 })

    expect(await s.get('k')).toEqual({ counter: 1 })
  })

  it('namespaces keys with the configured prefix', async () => {
    const { client, store } = makeMock()
    const s = new RedisStorage({ client, prefix: 'sess:' })

    await s.set('user:1', 'hello')

    expect(store.has('sess:user:1')).toBe(true)
    expect(client.get).not.toHaveBeenCalledWith('user:1')
  })

  it('returns undefined for missing keys', async () => {
    const { client } = makeMock()
    const s = new RedisStorage({ client })

    expect(await s.get('nope')).toBeUndefined()
  })

  it('applies ttl via PX when ttlMs is configured', async () => {
    const { client } = makeMock()
    const s = new RedisStorage({ client, ttlMs: 5_000 })

    await s.set('k', 'v')

    expect(client.set).toHaveBeenCalledWith('puregram:k', JSON.stringify('v'), 'PX', 5_000)
  })

  it('omits PX when no ttlMs is configured', async () => {
    const { client } = makeMock()
    const s = new RedisStorage({ client })

    await s.set('k', 'v')

    expect(client.set).toHaveBeenCalledWith('puregram:k', JSON.stringify('v'))
  })

  it('touch rolls the ttl forward via pexpire', async () => {
    const { client } = makeMock()
    const s = new RedisStorage({ client, ttlMs: 5_000 })

    await s.set('k', 'v')
    await s.touch('k')

    expect(client.pexpire).toHaveBeenCalledWith('puregram:k', 5_000)
  })

  it('touch is a no-op without a configured ttl', async () => {
    const { client } = makeMock()
    const s = new RedisStorage({ client })

    await s.touch('k')

    expect(client.pexpire).not.toHaveBeenCalled()
  })

  it('delete and has forward to del / exists', async () => {
    const { client } = makeMock()
    const s = new RedisStorage({ client })

    await s.set('k', 'v')

    expect(await s.has('k')).toBe(true)

    await s.delete('k')

    expect(await s.has('k')).toBe(false)
  })

  it('keys iterator strips the prefix and walks KEYS pattern', async () => {
    const { client } = makeMock()
    const s = new RedisStorage({ client, prefix: 'pg:' })

    await s.set('a', 1)
    await s.set('b', 2)

    const seen: string[] = []

    for await (const k of s.keys?.() ?? []) {
      seen.push(k)
    }

    expect(seen.sort()).toEqual(['a', 'b'])
    expect(client.keys).toHaveBeenCalledWith('pg:*')
  })

  it('keys() treats the namespace prefix literally, not as a glob', async () => {
    const { client } = makeMock()
    const s = new RedisStorage({ client, prefix: 'tenant[1]:' })
    const other = new RedisStorage({ client, prefix: 'tenant1:' })

    await s.set('own', 1)
    await other.set('other', 2)

    const seen: string[] = []

    for await (const k of s.keys()) {
      seen.push(k)
    }

    expect(seen).toEqual(['own'])
  })

  it('keys() sends the prefix with every glob metacharacter escaped', async () => {
    const { client } = makeMock()
    const s = new RedisStorage({ client, prefix: 'a*?\\[x]:' })

    await s.keys()[Symbol.asyncIterator]().next()

    expect(client.keys).toHaveBeenCalledWith('a\\*\\?\\\\\\[x\\]:*')
  })

  it('set rejects values JSON cannot represent instead of storing garbage', async () => {
    const { client, store } = makeMock()
    const s = new RedisStorage<unknown>({ client })

    await expect(s.set('k', undefined)).rejects.toThrow(TypeError)
    await expect(s.set('k', () => 1)).rejects.toThrow(TypeError)

    expect(store.size).toBe(0)
  })

  it('validates ttlMs and rounds fractions up for PX', async () => {
    const { client } = makeMock()

    for (const bad of [0, -1, Number.NaN, Infinity]) {
      expect(() => new RedisStorage({ client, ttlMs: bad })).toThrow(TypeError)
    }

    await new RedisStorage({ client, ttlMs: 1.2 }).set('k', 1)

    expect(client.set).toHaveBeenCalledWith('puregram:k', '1', 'PX', 2)
  })

  describe('keys() with scan', () => {
    const withScan = (pages: string[][]) => {
      const { client, store } = makeMock()
      const scan = vi.fn((cursor: string) => {
        const i = Number(cursor)
        const next = i + 1 < pages.length ? String(i + 1) : '0'

        return Promise.resolve<[string, string[]]>([next, pages[i]])
      })

      return { client: { ...client, scan }, scan, store }
    }

    it('pages through scan with the escaped pattern and never calls KEYS', async () => {
      const { client, scan } = withScan([['pg:a', 'pg:b'], ['pg:b', 'other:c'], ['pg:d']])
      const s = new RedisStorage({ client, prefix: 'pg:' })
      const seen: string[] = []

      for await (const k of s.keys()) {
        seen.push(k)
      }

      expect(seen).toEqual(['a', 'b', 'd'])
      expect(scan).toHaveBeenCalledTimes(3)
      expect(scan).toHaveBeenNthCalledWith(1, '0', 'MATCH', 'pg:*', 'COUNT', 100)
      expect(client.keys).not.toHaveBeenCalled()
    })

    it('escapes glob metacharacters in the scan pattern', async () => {
      const { client, scan } = withScan([[]])

      await new RedisStorage({ client, prefix: 'a*:' }).keys()[Symbol.asyncIterator]().next()

      expect(scan).toHaveBeenCalledWith('0', 'MATCH', 'a\\*:*', 'COUNT', 100)
    })
  })
})
