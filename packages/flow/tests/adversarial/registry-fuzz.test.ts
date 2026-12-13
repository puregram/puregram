import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { WaiterRegistry } from '../../src/wait-for/registry'
import { Waiter } from '../../src/wait-for/waiter'
import { makeUpdate } from '../helpers/make-update'

function mulberry32 (seed: number) {
  let a = seed

  return () => {
    a = (a + 0x6D2B79F5) | 0

    let t = Math.imul(a ^ (a >>> 15), 1 | a)

    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const SEEDS = [1, 7, 42, 1337, 20260101]

describe('waiter registry under random operation sequences', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(SEEDS)('keeps queue size equal to live waiters and settles each waiter once (seed %i)', async (seed) => {
    const random = mulberry32(seed)
    const registry = new WaiterRegistry()
    const kinds = ['message', 'callback_query'] as const
    const live = new Set<Waiter<'message' | 'callback_query'>>()
    const outcomes = new Map<Waiter<'message' | 'callback_query'>, string[]>()
    const controllers = new Map<Waiter<'message' | 'callback_query'>, AbortController>()

    const track = (waiter: Waiter<'message' | 'callback_query'>) => {
      outcomes.set(waiter, [])
      waiter.promise.then(
        () => outcomes.get(waiter)!.push('resolved'),
        () => outcomes.get(waiter)!.push('rejected')
      )
    }

    for (let step = 0; step < 400; step++) {
      const op = Math.floor(random() * 6)
      const kind = kinds[Math.floor(random() * 2)]!

      if (op <= 1) {
        const controller = new AbortController()
        const waiter = new Waiter<'message' | 'callback_query'>(kind, {
          timeout: random() < 0.5 ? 1 + Math.floor(random() * 20) : undefined,
          signal: random() < 0.3 ? controller.signal : undefined,
          filter: random() < 0.2
            ? () => {
                throw new Error('boom')
              }
            : undefined
        } as never)

        track(waiter)
        controllers.set(waiter, controller)
        registry.register(waiter)
        live.add(waiter)
      } else if (op === 2) {
        const matched = registry.match(kind, makeUpdate(kind, { text: 'x' }) as never)

        if (matched !== undefined) {
          matched.resolve(makeUpdate(kind, { text: 'x' }) as never)
        }
      } else if (op === 3) {
        const pick = [...live][Math.floor(random() * live.size)]

        pick?.cancel()
      } else if (op === 4) {
        const pick = [...live][Math.floor(random() * live.size)]

        controllers.get(pick as never)?.abort()
      } else {
        vi.advanceTimersByTime(Math.floor(random() * 10))
      }

      for (const waiter of live) {
        if (waiter.settled) {
          live.delete(waiter)
        }
      }

      const expected = { message: 0, callback_query: 0 }

      for (const waiter of live) {
        expected[waiter.kind]++
      }

      expect(registry.size('message')).toBe(expected.message)
      expect(registry.size('callback_query')).toBe(expected.callback_query)
    }

    registry.cancelAll()
    await Promise.resolve()
    await Promise.resolve()

    expect(registry.size('message') + registry.size('callback_query')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)

    for (const list of outcomes.values()) {
      expect(list).toHaveLength(1)
    }
  })
})
