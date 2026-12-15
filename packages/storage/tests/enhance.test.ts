import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { enhanceStorage } from '../src/enhance'
import { isTtlStorage } from '../src/kv-storage'
import type { TtlStorage } from '../src/kv-storage'
import { MemoryStorage } from '../src/memory'

describe('enhanceStorage()', () => {
  it('round-trips primitive and object values through the envelope', async () => {
    const base = new MemoryStorage()
    const s = enhanceStorage<{ counter: number }>(base)

    await s.set('k', { counter: 42 })

    expect(await s.get('k')).toEqual({ counter: 42 })
    // raw shape exposes the envelope but the wrapper hides it from callers
    expect(await base.get('k')).toMatchObject({ __v: 0, data: { counter: 42 } })
  })

  it('returns undefined for missing keys', async () => {
    const s = enhanceStorage(new MemoryStorage())

    expect(await s.get('nope')).toBeUndefined()
  })

  it('chains migrations v0 -> v3 sequentially', async () => {
    const base = new MemoryStorage()

    // seed a legacy unversioned value
    await base.set('user', { name: 'a' })

    const s = enhanceStorage<{ name: string, age: number, role: string, kind: 'user' }>(base, {
      migrations: {
        1: (d: any) => ({ ...d, age: 0 }),
        2: (d: any) => ({ ...d, role: 'guest' }),
        3: (d: any) => ({ ...d, kind: 'user' as const })
      }
    })

    expect(await s.get('user')).toEqual({ name: 'a', age: 0, role: 'guest', kind: 'user' })

    // migrated envelope is written back at the latest version
    const raw = await base.get('user') as { __v: number, data: unknown }

    expect(raw.__v).toBe(3)
  })

  it('treats non-versioned data as v0 and migrates it forward', async () => {
    const base = new MemoryStorage()

    await base.set('legacy', 'raw-string')

    const s = enhanceStorage<{ value: string }>(base, {
      migrations: {
        1: (d: any) => ({ value: d as string })
      }
    })

    expect(await s.get('legacy')).toEqual({ value: 'raw-string' })
  })

  it('runs only outstanding migrations when data is already partway upgraded', async () => {
    const base = new MemoryStorage()

    // already at v1 — only v2 should fire
    await base.set('x', { __v: 1, data: { step: 1 } })

    const m1 = vi.fn((d: any) => ({ ...d, step: 1 }))
    const m2 = vi.fn((d: any) => ({ ...d, step: 2 }))

    const s = enhanceStorage(base, { migrations: { 1: m1, 2: m2 } })

    expect(await s.get('x')).toEqual({ step: 2 })
    expect(m1).not.toHaveBeenCalled()
    expect(m2).toHaveBeenCalledOnce()
  })

  describe('expiry', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('returns undefined and deletes the entry when __exp has elapsed', async () => {
      const base = new MemoryStorage()
      const deleteSpy = vi.spyOn(base, 'delete')

      await base.set('k', { __v: 0, __exp: Date.now() + 1_000, data: 'live' })

      const s = enhanceStorage(base)

      expect(await s.get('k')).toBe('live')

      vi.advanceTimersByTime(2_000)

      expect(await s.get('k')).toBeUndefined()
      expect(deleteSpy).toHaveBeenCalledWith('k')
    })

    it('preserves __exp across migrated writes', async () => {
      const base = new MemoryStorage()
      const exp = Date.now() + 60_000

      await base.set('k', { __v: 0, __exp: exp, data: { v: 1 } })

      const s = enhanceStorage(base, {
        migrations: { 1: (d: any) => ({ ...d, migrated: true }) }
      })

      expect(await s.get('k')).toEqual({ v: 1, migrated: true })

      const raw = await base.get('k') as { __v: number, __exp: number }

      expect(raw.__exp).toBe(exp)
    })
  })

  it('concurrent migration calls converge (last write wins)', async () => {
    const base = new MemoryStorage()

    await base.set('k', { name: 'legacy' })

    const s = enhanceStorage(base, {
      migrations: { 1: (d: any) => ({ ...d, upgraded: true }) }
    })

    const [a, b] = await Promise.all([s.get('k'), s.get('k')])

    expect(a).toEqual({ name: 'legacy', upgraded: true })
    expect(b).toEqual({ name: 'legacy', upgraded: true })

    const raw = await base.get('k') as { __v: number, data: unknown }

    expect(raw.__v).toBe(1)
    expect(raw.data).toEqual({ name: 'legacy', upgraded: true })
  })

  it('a set during a paused migration survives the write-back', async () => {
    const base = new MemoryStorage()

    await base.set('k', { name: 'legacy' })

    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const entered = vi.fn()

    const s = enhanceStorage<any>(base, {
      migrations: {
        1: async (d: any) => {
          entered()
          await gate

          return { ...d, upgraded: true }
        }
      }
    })

    const read = s.get('k')

    await vi.waitFor(() => expect(entered).toHaveBeenCalled())

    const write = s.set('k', { name: 'fresh' })

    release()
    await Promise.all([read, write])

    expect(await s.get('k')).toEqual({ name: 'fresh' })
  })

  it('a delete during a paused migration keeps the key absent', async () => {
    const base = new MemoryStorage()

    await base.set('k', { name: 'legacy' })

    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const entered = vi.fn()

    const s = enhanceStorage<any>(base, {
      migrations: {
        1: async (d: any) => {
          entered()
          await gate

          return { ...d, upgraded: true }
        }
      }
    })

    const read = s.get('k')

    await vi.waitFor(() => expect(entered).toHaveBeenCalled())

    const removal = s.delete('k')

    release()
    await Promise.all([read, removal])

    expect(await s.get('k')).toBeUndefined()
    expect(await base.has('k')).toBe(false)
  })

  it('a failed operation does not block later ones on the same key', async () => {
    const base = new MemoryStorage()

    await base.set('k', { name: 'legacy' })

    let fail = true

    const s = enhanceStorage<any>(base, {
      migrations: {
        1: (d: any) => {
          if (fail) {
            throw new Error('boom')
          }

          return d
        }
      }
    })

    await expect(s.get('k')).rejects.toThrow('boom')

    fail = false

    expect(await s.get('k')).toEqual({ name: 'legacy' })
  })

  it('forwards delete and has to the base storage', async () => {
    const base = new MemoryStorage()
    const s = enhanceStorage<number>(base)

    await s.set('k', 1)

    expect(await s.has('k')).toBe(true)

    await s.delete('k')

    expect(await s.has('k')).toBe(false)
  })

  it('keys iterator is forwarded when the base exposes one', async () => {
    const base = new MemoryStorage()
    const s = enhanceStorage<number>(base)

    await s.set('a', 1)
    await s.set('b', 2)

    const seen: string[] = []

    for await (const k of s.keys?.() ?? []) {
      seen.push(k)
    }

    expect(seen.sort()).toEqual(['a', 'b'])
  })

  describe('expiry and ttl forwarding', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('does not carry an expired __exp onto a rewritten value', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(1_000)

      const base = new MemoryStorage()
      const s = enhanceStorage<string>(base, { millisecondPrecision: true })

      await base.set('k', { __v: 0, __exp: 1_500, data: 'old' })

      vi.setSystemTime(2_000)
      await s.set('k', 'new')

      expect(await s.get('k')).toBe('new')
    })

    it('keeps a still-future __exp across rewrites', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(1_000)

      const base = new MemoryStorage()
      const s = enhanceStorage<string>(base, { millisecondPrecision: true })

      await base.set('k', { __v: 0, __exp: 5_000, data: 'old' })
      await s.set('k', 'new')

      expect(await base.get('k')).toMatchObject({ __exp: 5_000, data: 'new' })
    })

    it('forwards touch for ttl bases and keeps plain bases untouched', async () => {
      const touch = vi.fn(() => Promise.resolve())
      const ttl: TtlStorage<unknown> = Object.assign(new MemoryStorage(), { touch })
      const wrapped = enhanceStorage<number>(ttl)

      expect(isTtlStorage(wrapped)).toBe(true)

      await wrapped.touch('k')

      expect(touch).toHaveBeenCalledWith('k')
      expect(isTtlStorage(enhanceStorage<number>(new MemoryStorage()))).toBe(false)
    })

    it('has and keys ignore expired entries', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(1_000)

      const base = new MemoryStorage()
      const s = enhanceStorage<string>(base)

      await base.set('dead', { __v: 0, __exp: 1_500, data: 'x' })
      await base.set('live', { __v: 0, __exp: 9_000, data: 'y' })
      await s.set('plain', 'z')

      vi.setSystemTime(2_000)

      const seen: string[] = []

      for await (const k of s.keys?.() ?? []) {
        seen.push(k)
      }

      expect(seen.sort()).toEqual(['live', 'plain'])
      expect(await s.has('live')).toBe(true)
      expect(await s.has('dead')).toBe(false)
      expect(await base.has('dead')).toBe(false)
    })
    it('runs touch in order with set and delete on the same key', async () => {
      const log: string[] = []
      const gate = Promise.withResolvers<void>()
      const base: TtlStorage<unknown> = {
        get: () => Promise.resolve(undefined),
        set: async (key) => {
          await gate.promise; log.push(`set ${key}`)
        },
        delete: (key) => {
          log.push(`delete ${key}`)

          return Promise.resolve()
        },
        has: () => Promise.resolve(false),
        touch: (key) => {
          log.push(`touch ${key}`)

          return Promise.resolve()
        }
      }
      const s = enhanceStorage<number>(base)

      const ops = [s.set('k', 1), s.touch('k'), s.delete('k'), s.touch('k')]

      await Promise.resolve()

      expect(log).toEqual([])

      gate.resolve()
      await Promise.all(ops)

      expect(log).toEqual(['set k', 'touch k', 'delete k', 'touch k'])
    })

    it('touch does not revive an expired envelope', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(1_000)

      const base = Object.assign(new MemoryStorage(), { touch: () => Promise.resolve() })
      const s = enhanceStorage<string>(base)

      await base.set('k', { __v: 0, __exp: 1_500, data: 'x' })

      vi.setSystemTime(2_000)
      await s.touch('k')

      expect(await s.has('k')).toBe(false)
      expect(await s.get('k')).toBeUndefined()
      expect(await base.has('k')).toBe(false)
    })

    it('has is true for legacy unversioned values and enveloped undefined', async () => {
      const base = new MemoryStorage()
      const s = enhanceStorage<unknown>(base)

      await base.set('legacy', { name: 'a' })
      await base.set('empty', { __v: 0, data: undefined })

      expect(await s.has('legacy')).toBe(true)
      expect(await s.has('empty')).toBe(true)
      expect(await s.has('missing')).toBe(false)
      expect(await base.get('legacy')).toEqual({ name: 'a' })
    })
  })

  describe('values and entries', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('unwraps envelopes, migrates legacy data and skips expired entries', async () => {
      vi.useFakeTimers()

      const base = new MemoryStorage()

      await base.set('fresh', { __v: 1, data: 'a' })
      await base.set('legacy', 'b')
      await base.set('stale', { __v: 1, __exp: Date.now() - 1, data: 'c' })

      const s = enhanceStorage<string>(base, { migrations: { 1: data => `${String(data)}!` } })
      const values: string[] = []
      const entries: (readonly [string, string])[] = []

      for await (const value of s.values!()) {
        values.push(value)
      }

      for await (const entry of s.entries!()) {
        entries.push(entry)
      }

      expect(values).toEqual(['a', 'b!'])
      expect(entries).toEqual([['fresh', 'a'], ['legacy', 'b!']])
    })

    it('stays absent when the base has none', () => {
      const s = enhanceStorage({
        get: () => Promise.resolve(undefined),
        set: () => Promise.resolve(),
        delete: () => Promise.resolve(),
        has: () => Promise.resolve(false)
      })

      expect(s.values).toBeUndefined()
      expect(s.entries).toBeUndefined()
    })
  })
})
