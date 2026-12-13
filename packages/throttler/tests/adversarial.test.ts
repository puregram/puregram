import { apiError, createTestEnv } from '@puregram/test'
import { Telegram } from 'puregram'
import type { RequestContext } from 'puregram'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { throttler, type ThrottlerExtension } from '../src/throttler'

type Hook = (ctx: RequestContext, next: () => Promise<void>) => unknown

function harness (opts: Parameters<typeof throttler>[0] = {}) {
  const hooks: Record<string, Hook> = {}
  const tg = {
    useHook (name: string, fn: Hook) {
      hooks[name] = fn

      return tg
    }
  } as unknown as Telegram

  const ext = throttler(opts).install(tg) as ThrottlerExtension
  const noop = () => Promise.resolve()

  return {
    ext,
    hooks,
    tg,
    run: (ctx: RequestContext, next: () => Promise<void> = noop) => hooks.onBeforeRequest?.(ctx, next) as Promise<void>,
    shutdown: () => hooks.onShutdown?.({ tg } as never, noop) as Promise<void>
  }
}

const send = (chat: number, signal?: AbortSignal) => ({
  method: 'sendMessage',
  params: { chat_id: chat, text: 'x' },
  ...(signal === undefined ? {} : { init: { signal } })
} satisfies RequestContext)

const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6D2B79F5) | 0

  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)

  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t

  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('throttler — callers that give up while queued', () => {
  it('rejects an aborted waiter at once and hands its slot to the next caller', async () => {
    const h = harness({ perChatPerSec: 1 })

    await h.run(send(1))

    const controller = new AbortController()
    const aborted = h.run(send(1, controller.signal)).then(() => 'sent', (e: unknown) => e)
    let followerAt = -1
    const started = Date.now()
    const follower = h.run(send(1)).then(() => {
      followerAt = Date.now() - started
    })

    await vi.advanceTimersByTimeAsync(100)
    controller.abort()
    await vi.advanceTimersByTimeAsync(0)

    expect(await aborted).toBe(controller.signal.reason)
    expect(h.ext.pending).toBe(1)

    await vi.advanceTimersByTimeAsync(2000)
    await follower

    expect(followerAt).toBe(1000)
    expect(h.ext.chatWindows).toBe(1)
  })

  it('rejects a waiter whose signal is already aborted without recording a slot', async () => {
    const h = harness({ perChatPerSec: 1 })
    const controller = new AbortController()

    controller.abort()

    await expect(h.run(send(1, controller.signal))).rejects.toBe(controller.signal.reason)
    await expect(h.run(send(1))).resolves.toBeUndefined()
    expect(h.ext.pending).toBe(0)
  })

  it('aborts a waiter parked behind another waiter without breaking the order of the rest', async () => {
    const h = harness({ perChatPerSec: 1 })

    await h.run(send(1))

    const controller = new AbortController()
    const order: string[] = []
    const a = h.run(send(1)).then(() => order.push('a'))
    const b = h.run(send(1, controller.signal)).then(() => order.push('b'), () => order.push('b-aborted'))
    const c = h.run(send(1)).then(() => order.push('c'))

    await vi.advanceTimersByTimeAsync(10)
    controller.abort()
    await vi.advanceTimersByTimeAsync(5000)
    await Promise.all([a, b, c])

    expect(order).toEqual(['b-aborted', 'a', 'c'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves no abort listener behind on a signal shared by settled requests', async () => {
    const h = harness({ perChatPerSec: 1 })
    const controller = new AbortController()
    const add = vi.spyOn(controller.signal, 'addEventListener')
    const remove = vi.spyOn(controller.signal, 'removeEventListener')

    await h.run(send(1, controller.signal))

    const second = h.run(send(1, controller.signal))

    await vi.advanceTimersByTimeAsync(1000)
    await second

    expect(add.mock.calls.length).toBe(remove.mock.calls.length)
  })
})

describe('throttler — randomized load', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('seed %i keeps every window, serves each chat in arrival order, and drains', async (seed) => {
    const random = mulberry32(seed)
    const h = harness({ globalPerSec: 5, perChatPerSec: 2, perGroupPerMin: 3 })
    const chats = [11, 12, 13, -21, -22, -23]
    const total = 150
    const arrivals: { chat: number, index: number, at: number }[] = []
    const sent: { chat: number, index: number, at: number }[] = []
    const started = Date.now()

    for (let index = 0; index < total; index++) {
      const chat = chats[Math.floor(random() * chats.length)] as number
      const delay = Math.floor(random() * 20_000)

      arrivals.push({ chat, index, at: delay })
      setTimeout(() => {
        h.run(send(chat), () => {
          sent.push({ chat, index, at: Date.now() - started })

          return Promise.resolve()
        }).catch(() => {})
      }, delay)
    }

    for (let step = 0; step < 4000 && sent.length < total; step++) {
      await vi.advanceTimersByTimeAsync(1000)
    }

    expect(sent.length).toBe(total)
    expect(h.ext.pending).toBe(0)

    const spaced = (times: number[], limit: number, windowMs: number) => {
      for (let i = 0; i + limit < times.length; i++) {
        expect((times[i + limit] as number) - (times[i] as number)).toBeGreaterThanOrEqual(windowMs)
      }
    }

    const byTime = [...sent].sort((a, b) => a.at - b.at)

    spaced(byTime.map(s => s.at), 5, 1000)

    for (const chat of chats) {
      const own = sent.filter(s => s.chat === chat)
      const times = own.map(s => s.at).sort((a, b) => a - b)

      spaced(times, chat > 0 ? 2 : 3, chat > 0 ? 1000 : 60_000)

      const arrivalOrder = arrivals
        .filter(a => a.chat === chat)
        .sort((a, b) => a.at - b.at || a.index - b.index)
        .map(a => a.index)

      expect(own.map(s => s.index)).toEqual(arrivalOrder)
    }

    await vi.advanceTimersByTimeAsync(61_000)
    h.ext.sweep()

    expect(h.ext.chatWindows).toBe(0)
    expect(h.ext.groupWindows).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not starve a quiet chat behind a flooded one', async () => {
    const h = harness({ globalPerSec: 30, perChatPerSec: 1 })
    const flood = Array.from({ length: 50 }, () => h.run(send(1)))
    let quietAt = -1
    const started = Date.now()
    const quiet = h.run(send(2)).then(() => {
      quietAt = Date.now() - started
    })

    await vi.advanceTimersByTimeAsync(0)
    await quiet

    expect(quietAt).toBe(0)

    await vi.advanceTimersByTimeAsync(60_000)
    await Promise.all(flood)
  })
})

describe('throttler — registry growth', () => {
  it('evicts every idle chat and group window after a burst across many chats', async () => {
    const h = harness({ globalPerSec: 1_000_000, perChatPerSec: 1, perGroupPerMin: 1 })

    for (let i = 1; i <= 5000; i++) {
      await h.run(send(i))
      await h.run(send(-i))
    }

    expect(h.ext.chatWindows).toBe(5000)
    expect(h.ext.groupWindows).toBe(5000)

    await vi.advanceTimersByTimeAsync(61_000)
    await h.run(send(1))

    expect(h.ext.chatWindows).toBe(1)
    expect(h.ext.groupWindows).toBe(0)
  })

  it('evicts per-method registries the same way', async () => {
    const h = harness({ globalPerSec: 1_000_000, perMethod: { sendVideo: { perChatPerSec: 1 } } })

    for (let i = 1; i <= 100; i++) {
      await h.run({ method: 'sendVideo', params: { chat_id: i } })
    }

    expect(h.ext.chatWindows).toBe(100)

    await vi.advanceTimersByTimeAsync(10_000)
    h.ext.sweep()

    expect(h.ext.chatWindows).toBe(0)
  })
})

describe('throttler — config values', () => {
  it.each([
    { globalPerSec: Number.NEGATIVE_INFINITY },
    { globalPerSec: Number.NaN },
    { globalPerSec: -0.5 },
    { perChatPerSec: -1 },
    { perChatPerSec: Number.NEGATIVE_INFINITY },
    { perGroupPerMin: 0 },
    { perGroupPerMin: Number.NaN },
    { perMethod: { sendVideo: { perGroupPerMin: 0 } } },
    { perMethod: { sendVideo: { perChatPerSec: Number.NaN } } },
    { perMethod: { sendVideo: { perChatPerSec: -1 } } },
    { maxQueueDepth: Number.NaN },
    { maxQueueDepth: -1 },
    { maxQueueDepth: 0 }
  ])('rejects %j at construction', (opts) => {
    expect(() => throttler(opts)).toThrow(RangeError)
  })

  it.each([
    ['globalPerSec', (i: number) => i + 1],
    ['perChatPerSec', () => 7],
    ['perGroupPerMin', () => -7]
  ] as const)('treats %s: Infinity as unlimited', async (name, chatFor) => {
    const h = harness({ [name]: Number.POSITIVE_INFINITY, ...(name === 'globalPerSec' ? {} : { globalPerSec: 1_000_000 }) })

    for (let i = 0; i < 100; i++) {
      await h.run(send(chatFor(i)))
    }

    expect(vi.getTimerCount()).toBe(0)
  })

  it('accepts fractional rates below one', async () => {
    const h = harness({ perChatPerSec: 0.5 })
    let second = false

    await h.run(send(1))

    const queued = h.run(send(1)).then(() => {
      second = true
    })

    await vi.advanceTimersByTimeAsync(1999)

    expect(second).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    await queued

    expect(second).toBe(true)
  })
})

describe('throttler — shutdown', () => {
  it('rejects every waiter across buckets, leaves no timer and no pending count', async () => {
    const h = harness({ perChatPerSec: 1, perGroupPerMin: 1 })

    await h.run(send(1))
    await h.run(send(-1))

    const waiting = [h.run(send(1)), h.run(send(1)), h.run(send(-1)), h.run(send(2))]
    const settled = waiting.map(p => p.then(() => 'ok', (e: unknown) => (e as Error).name))

    await vi.advanceTimersByTimeAsync(10)
    await h.shutdown()

    expect((await Promise.all(settled)).filter(r => r === 'ThrottlerShutdownError').length).toBe(3)
    expect(h.ext.pending).toBe(0)

    await vi.advanceTimersByTimeAsync(120_000)

    expect(vi.getTimerCount()).toBe(0)
  })

  it('a queued request fails when core aborts it at apiTimeout instead of waiting out the queue', async () => {
    const tg = new Telegram({ token: 'X', apiTimeout: 500 }).extend(throttler({ perChatPerSec: 1 }))
    const env = createTestEnv(tg)

    await tg.start()
    await tg.api.sendMessage({ chat_id: 5, text: 'a' })

    const second = tg.api.sendMessage({ chat_id: 5, text: 'b' }).then(() => 'sent', (e: unknown) => (e as Error).name)

    await vi.advanceTimersByTimeAsync(499)
    expect(tg.throttler.pending).toBe(1)

    await vi.advanceTimersByTimeAsync(1)

    expect(await second).toBe('AbortError')
    expect(tg.throttler.pending).toBe(0)
    expect(env.callsTo('sendMessage')).toHaveLength(1)

    await env.shutdown()
  })

  it('a flood-wait retry goes back through the throttler and waits for a fresh slot', async () => {
    const tg = new Telegram({ token: 'X', retryOnFloodWait: { max: 1 } }).extend(throttler({ perChatPerSec: 0.5 }))
    const env = createTestEnv(tg)

    await tg.start()
    env.onApi('sendMessage', apiError(429, 'Too Many Requests: retry after 1', { retry_after: 1 }), { times: 1 })

    const started = Date.now()
    let finishedAt = -1
    const sent = tg.api.sendMessage({ chat_id: 5, text: 'a' }).then(() => {
      finishedAt = Date.now() - started
    })

    await vi.advanceTimersByTimeAsync(1_000)
    expect(finishedAt).toBe(-1)

    await vi.advanceTimersByTimeAsync(1_000)
    await sent

    expect(finishedAt).toBe(2_000)
    expect(env.callsTo('sendMessage')).toHaveLength(2)

    await env.shutdown()
  })

  it('a handler queued behind the throttler holds the shutdown drain until its slot arrives', async () => {
    const tg = new Telegram({ token: 'X' }).extend(throttler({ perChatPerSec: 1 }))
    const env = createTestEnv(tg)

    await tg.start()

    const chat = 4242
    const outcome: string[] = []

    tg.onMessage(async (message) => {
      try {
        for (let i = 0; i < 3; i++) {
          await message.send('x')
        }

        outcome.push('done')
      } catch (e) {
        outcome.push((e as Error).name)
      }
    })

    const webhook = tg.webhookHandler({ webhookReply: false })
    const delivered = await webhook({
      method: 'POST',
      headers: {},
      body: {
        update_id: 1,
        message: {
          message_id: 1,
          date: 0,
          chat: { id: chat, type: 'private', first_name: 'u' },
          from: { id: chat, is_bot: false, first_name: 'u' },
          text: 'go'
        }
      }
    })

    expect(delivered.status).toBe(200)

    await vi.advanceTimersByTimeAsync(10)

    let shutDown = false
    const shutdown = env.shutdown().then(() => {
      shutDown = true
    })

    await vi.advanceTimersByTimeAsync(900)

    expect(shutDown).toBe(false)
    expect(outcome).toEqual([])

    await vi.advanceTimersByTimeAsync(1200)
    await shutdown

    expect(outcome).toEqual(['done'])
  })
})
