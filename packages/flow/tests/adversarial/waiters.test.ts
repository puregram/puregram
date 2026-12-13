import { describe, expect, it, vi } from 'vitest'

import { flow, WaitForCancelled } from '../../src'
import { WaiterRegistry } from '../../src/wait-for/registry'
import { Waiter } from '../../src/wait-for/waiter'
import { feed, rawMessage } from '../helpers/feed'
import { makeTg } from '../helpers/make-tg'
import { makeUpdate } from '../helpers/make-update'

async function boot () {
  const { tg, mock } = await makeTg(t => t.extend(flow()))

  tg.catch(() => {})
  await tg.start()

  return { tg, mock }
}

const boom = () => {
  throw new Error('boom')
}

describe('waiter registration races', () => {
  it('does not resolve a waiter armed during dispatch with the update being dispatched', async () => {
    const { tg, mock } = await boot()
    const armed = Promise.withResolvers<void>()
    const seen: string[] = []

    tg.onMessage(async (m) => {
      if (m.text !== 'first') {
        return
      }

      const pending = tg.flow.waitFor('message', { timeout: 1000, nullOnTimeout: true })

      armed.resolve()
      seen.push((await pending)?.text ?? 'null')
    })

    const first = feed(tg, rawMessage(1, 1, 'first'))

    await armed.promise
    await feed(tg, rawMessage(1, 1, 'second'))
    await first

    expect(seen).toEqual(['second'])

    await tg.shutdown()
    await mock.stop()
  })

  it('hands consecutive updates to two waiters for the same key in arming order', async () => {
    const { tg, mock } = await boot()
    const a = tg.flow.waitFor('message')
    const b = tg.flow.waitFor('message')

    await feed(tg, rawMessage(1, 1, 'one'))
    await feed(tg, rawMessage(1, 1, 'two'))

    expect((await a)?.text).toBe('one')
    expect((await b)?.text).toBe('two')

    await tg.shutdown()
    await mock.stop()
  })

  it('resolves a waiter armed by an earlier handler step when the next update arrives mid-handler', async () => {
    const { tg, mock } = await boot()
    const gate = Promise.withResolvers<void>()
    const answers: string[] = []

    tg.onMessage(async (m) => {
      if (m.text !== '/ask') {
        return
      }

      const one = await tg.flow.waitFor('message')

      answers.push(one!.text!)
      await gate.promise

      const two = await tg.flow.waitFor('message')

      answers.push(two!.text!)
    })

    const running = feed(tg, rawMessage(1, 1, '/ask'))

    await Promise.resolve()
    await feed(tg, rawMessage(1, 1, 'a'))
    await feed(tg, rawMessage(1, 1, 'b'))
    gate.resolve()
    await feed(tg, rawMessage(1, 1, 'c'))
    await running

    expect(answers).toEqual(['a', 'c'])

    await tg.shutdown()
    await mock.stop()
  })
})

describe('throwing user callbacks', () => {
  it.each([
    ['filter', { filter: boom }],
    ['validate', { validate: boom }],
    ['transform', { transform: boom }]
  ])('a throwing %s rejects only its waiter, never wedges the next update', async (_name, options) => {
    const { tg, mock } = await boot()
    const bad = tg.flow.waitFor('message', options as never)
    const good = tg.flow.waitFor('message', { timeout: 1000 })
    const handler = vi.fn()

    tg.onMessage(handler)
    bad.catch(() => {})

    await feed(tg, rawMessage(1, 1, 'x'))
    await feed(tg, rawMessage(1, 1, 'y'))

    await expect(bad).rejects.toThrow('boom')
    expect(['x', 'y']).toContain((await good).text)
    expect(handler.mock.calls.length).toBeLessThanOrEqual(1)

    await tg.shutdown()
    await mock.stop()
  })

  it('a throwing validate does not block handlers once the waiter is gone', async () => {
    const { tg, mock } = await boot()
    const handler = vi.fn()
    const bad = tg.flow.waitFor('message', { validate: boom })

    bad.catch(() => {})
    tg.onMessage(handler)

    await feed(tg, rawMessage(1, 1, 'x'))
    await expect(bad).rejects.toThrow('boom')
    await feed(tg, rawMessage(1, 1, 'y'))

    expect(handler).toHaveBeenCalledTimes(2)

    await tg.shutdown()
    await mock.stop()
  })
})

describe('waiter cleanup', () => {
  it('leaves no timer and no queue entry after resolve, cancel, abort and timeout', () => {
    vi.useFakeTimers()

    try {
      const registry = new WaiterRegistry()
      const controller = new AbortController()
      const resolved = new Waiter<'message'>('message', { timeout: 1000 })
      const cancelled = new Waiter<'message'>('message', { timeout: 1000 })
      const aborted = new Waiter<'message'>('message', { timeout: 1000, signal: controller.signal })
      const timedOut = new Waiter<'message'>('message', { timeout: 10 })

      for (const waiter of [resolved, cancelled, aborted, timedOut]) {
        waiter.promise.catch(() => {})
        registry.register(waiter)
      }

      cancelled.cancel()
      controller.abort()
      vi.advanceTimersByTime(10)

      expect(registry.size('message')).toBe(1)
      expect(registry.match('message', makeUpdate('message', { text: 'x' }))).toBe(resolved)
      resolved.resolve(makeUpdate('message', { text: 'x' }))

      expect(registry.size('message')).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not retain settled waiters in a kind that receives no updates', () => {
    vi.useFakeTimers()

    try {
      const registry = new WaiterRegistry()

      for (let i = 0; i < 1000; i++) {
        const waiter = new Waiter<'chat_member'>('chat_member', { timeout: 5, nullOnTimeout: true })

        registry.register(waiter)
      }

      vi.advanceTimersByTime(5)

      expect(registry.size('chat_member')).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not retain cancelled or aborted waiters in a kind that receives no updates', () => {
    const registry = new WaiterRegistry()
    const controller = new AbortController()

    for (let i = 0; i < 100; i++) {
      const waiter = new Waiter<'chat_member'>('chat_member', { signal: controller.signal })

      waiter.promise.catch(() => {})
      registry.register(waiter)

      if (i % 2 === 0) {
        waiter.cancel()
      }
    }

    controller.abort()

    expect(registry.size('chat_member')).toBe(0)
  })
})

describe('shutdown with live waiters', () => {
  it('rejects a waiter armed after the cleanup ran, so the drain cannot hang on it', async () => {
    const { tg, mock } = await boot()
    const gate = Promise.withResolvers<void>()
    const outcome = Promise.withResolvers<unknown>()

    tg.onMessage(async (m) => {
      if (m.text !== '/ask') {
        return
      }

      await tg.flow.waitFor('message')
      await gate.promise

      try {
        await tg.flow.waitFor('message', { timeout: 60_000 })
        outcome.resolve('resolved')
      } catch (error) {
        outcome.resolve(error)
      }
    })

    const running = feed(tg, rawMessage(1, 1, '/ask'))

    await Promise.resolve()
    await feed(tg, rawMessage(1, 1, 'answer'))

    const shutdown = tg.shutdown()

    await Promise.resolve()
    gate.resolve()

    await running
    await shutdown

    expect(await outcome.promise).toBeInstanceOf(WaitForCancelled)

    await mock.stop()
  }, 5000)

  it('stops a prompt armed after the cleanup ran from messaging the user', async () => {
    const { tg, mock } = await boot()
    const gate = Promise.withResolvers<void>()
    const outcome = Promise.withResolvers<unknown>()
    const send = vi.fn().mockResolvedValue({ message_id: 1 })

    ;(tg as { send: unknown }).send = send

    tg.onMessage(async (m) => {
      if (m.text !== '/ask') {
        return
      }

      await gate.promise

      try {
        await tg.flow.prompt(1, 'next step?', { timeout: 60_000 })
        outcome.resolve('resolved')
      } catch (error) {
        outcome.resolve(error)
      }
    })

    const running = feed(tg, rawMessage(1, 1, '/ask'))
    const shutdown = tg.shutdown()

    await Promise.resolve()
    gate.resolve()

    await running
    await shutdown

    expect(await outcome.promise).toBeInstanceOf(WaitForCancelled)
    expect(send).not.toHaveBeenCalled()

    await mock.stop()
  }, 5000)

  it('accepts waiters again after a restart', async () => {
    const { tg, mock } = await boot()

    await tg.shutdown()
    await tg.start()

    const pending = tg.flow.waitFor('message', { timeout: 1000 })

    await feed(tg, rawMessage(1, 1, 'again'))

    expect((await pending).text).toBe('again')

    await tg.shutdown()
    await mock.stop()
  })
})

describe('shutdown with a pending album', () => {
  it('resolves collectMediaGroup with what arrived so far instead of waiting out the window', async () => {
    const { tg, mock } = await makeTg(t => t.extend(flow({ mediaGroupWindow: 600_000 })))
    const outcome = Promise.withResolvers<number>()
    const arrived = Promise.withResolvers<void>()
    let seen = 0

    tg.catch(() => {})
    await tg.start()

    tg.onMessage(async (m) => {
      seen++

      if (seen === 2) {
        arrived.resolve()
      }

      const album = await m.flow.collectMediaGroup()

      outcome.resolve([...album].length)
    })

    const running = [
      feed(tg, rawMessage(1, 1, 'a', { media_group_id: 'g' })),
      feed(tg, rawMessage(1, 1, 'b', { media_group_id: 'g' }))
    ]

    await arrived.promise
    await tg.shutdown()
    await Promise.all(running)

    expect(await outcome.promise).toBe(2)

    await mock.stop()
  })
})
