import { describe, expect, it } from 'vitest'

import { LruMemoryStorage } from '../src/lru-memory'

async function collectKeys (s: LruMemoryStorage<unknown>) {
  const out: string[] = []

  for await (const k of s.keys()) {
    out.push(k)
  }

  return out
}

describe('LruMemoryStorage', () => {
  it('throws RangeError for non-positive max', () => {
    expect(() => new LruMemoryStorage({ max: 0 })).toThrow(RangeError)
    expect(() => new LruMemoryStorage({ max: -1 })).toThrow(RangeError)
    expect(() => new LruMemoryStorage({ max: Number.NaN })).toThrow(RangeError)
    expect(() => new LruMemoryStorage({ max: Number.POSITIVE_INFINITY })).toThrow(RangeError)
  })

  it('behaves like MemoryStorage under capacity', async () => {
    const s = new LruMemoryStorage<number>({ max: 5 })

    await s.set('a', 1)
    await s.set('b', 2)

    expect(await s.get('a')).toBe(1)
    expect(await s.has('b')).toBe(true)
    expect(s.size).toBe(2)
  })

  it('evicts the oldest entry when set exceeds capacity', async () => {
    const s = new LruMemoryStorage<number>({ max: 2 })

    await s.set('a', 1)
    await s.set('b', 2)
    await s.set('c', 3)

    expect(await s.has('a')).toBe(false)
    expect(await s.get('b')).toBe(2)
    expect(await s.get('c')).toBe(3)
    expect(s.size).toBe(2)
  })

  it('get bumps recency: previously oldest survives the next eviction', async () => {
    const s = new LruMemoryStorage<number>({ max: 2 })

    await s.set('a', 1)
    await s.set('b', 2)

    // touch a — now b is the oldest
    await s.get('a')
    await s.set('c', 3)

    expect(await s.has('b')).toBe(false)
    expect(await s.has('a')).toBe(true)
    expect(await s.has('c')).toBe(true)
  })

  it('set on an existing key bumps recency', async () => {
    const s = new LruMemoryStorage<number>({ max: 2 })

    await s.set('a', 1)
    await s.set('b', 2)
    await s.set('a', 11) // re-set bumps a to most-recent

    await s.set('c', 3)

    expect(await s.has('b')).toBe(false)
    expect(await s.get('a')).toBe(11)
    expect(await s.has('c')).toBe(true)
  })

  it('has does not bump recency', async () => {
    const s = new LruMemoryStorage<number>({ max: 2 })

    await s.set('a', 1)
    await s.set('b', 2)

    // has on a should NOT save it from eviction
    await s.has('a')
    await s.set('c', 3)

    expect(await s.has('a')).toBe(false)
    expect(await s.has('b')).toBe(true)
    expect(await s.has('c')).toBe(true)
  })

  it('delete on a missing key is a no-op', async () => {
    const s = new LruMemoryStorage<number>({ max: 2 })

    await expect(s.delete('ghost')).resolves.toBeUndefined()
  })

  it('iterates oldest → newest', async () => {
    const s = new LruMemoryStorage<number>({ max: 5 })

    await s.set('a', 1)
    await s.set('b', 2)
    await s.set('c', 3)

    expect(await collectKeys(s)).toEqual(['a', 'b', 'c'])

    // bump b — iteration order should now be a, c, b
    await s.get('b')

    expect(await collectKeys(s)).toEqual(['a', 'c', 'b'])
  })

  it.each(['keys', 'values', 'entries'] as const)('%s() finishes when get() is called mid-iteration', async (method) => {
    const s = new LruMemoryStorage<number>({ max: 5 })

    await s.set('a', 1)

    const it = s[method]()[Symbol.asyncIterator]()
    const first = await it.next()

    expect(first.done).toBe(false)

    await s.get('a')

    expect((await it.next()).done).toBe(true)
  })

  it('iterates a snapshot in oldest to newest order while gets reorder', async () => {
    const s = new LruMemoryStorage<number>({ max: 5 })

    await s.set('a', 1)
    await s.set('b', 2)
    await s.set('c', 3)

    const seen: string[] = []

    for await (const k of s.keys()) {
      seen.push(k)
      await s.get(k)
    }

    expect(seen).toEqual(['a', 'b', 'c'])
  })

  it('skips keys deleted mid-iteration and yields current values', async () => {
    const s = new LruMemoryStorage<number>({ max: 5 })

    await s.set('a', 1)
    await s.set('b', 2)
    await s.set('c', 3)

    const seen: [string, number][] = []

    for await (const [k, v] of s.entries()) {
      seen.push([k, v])

      if (k === 'a') {
        await s.delete('b')
        await s.set('c', 30)
      }
    }

    expect(seen).toEqual([['a', 1], ['c', 30]])
  })
})
