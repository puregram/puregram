import { describe, expect, it, vi } from 'vitest'

import { ApiError } from '../../src/errors'
import { Telegram } from '../../src/telegram'

/* eslint-disable @typescript-eslint/no-explicit-any */
const STUB_BOT = { id: 1, is_bot: true, first_name: 'stub', username: 'stubbot' } as any

const message = (id: number, chatId = id) => ({
  update_id: id,
  message: { message_id: id, date: 0, chat: { id: chatId, type: 'private' }, text: 'x' }
})

const flush = () => new Promise(resolve => setImmediate(resolve))

class FakeServer {
  readonly calls: any[] = []
  private queue: any[] = []
  private parked: { resolve: (updates: any[]) => void }[] = []
  private script: (() => unknown)[] = []

  constructor (ids: number[] = []) {
    this.queue = ids.map(id => message(id))
  }

  push (...ids: number[]) {
    this.queue.push(...ids.map(id => message(id)))
    this.wake()
  }

  failNext (error: Error) {
    this.script.push(() => {
      throw error
    })
  }

  wake () {
    for (const parked of this.parked.splice(0)) {
      parked.resolve([])
    }
  }

  getUpdates = (params: any = {}) => {
    this.calls.push(params)

    const scripted = this.script.shift()

    if (scripted !== undefined) {
      return Promise.resolve(scripted())
    }

    const offset = params.offset ?? 0

    this.queue = this.queue.filter(update => update.update_id >= offset)

    if (this.queue.length > 0) {
      return Promise.resolve(this.queue.slice(0, params.limit ?? 100))
    }

    if (params.timeout === undefined) {
      return Promise.resolve([])
    }

    return new Promise<any[]>((resolve) => {
      this.parked.push({ resolve })
    })
  }
}

function bot (server: FakeServer, options: Record<string, unknown> = {}) {
  const tg = new Telegram({ token: 'X', bot: STUB_BOT, ...options })

  Object.defineProperty(tg, 'api', {
    value: { getUpdates: vi.fn(server.getUpdates) },
    configurable: true
  })

  return tg
}

const offsets = (server: FakeServer) => server.calls.map(call => call.offset)

describe('offsets', () => {
  it('progresses across batches and holds through empty polls', async () => {
    const server = new FakeServer([1, 2, 3])
    const tg = bot(server)
    const seen: number[] = []

    tg.onMessage((u) => {
      seen.push((u as any).id)
    })

    await tg.startPolling()
    await flush()
    server.push(4, 5)
    await flush()
    server.wake()
    await flush()
    server.wake()
    await flush()

    expect(seen).toEqual([1, 2, 3, 4, 5])
    expect(offsets(server)).toEqual([undefined, 4, 4, 6, 6, 6])

    tg.stopPolling()
    server.wake()
  })

  it('sends an explicit initial offset and skips older updates', async () => {
    const server = new FakeServer([1, 2, 3, 4])
    const tg = bot(server)
    const seen: number[] = []

    tg.onMessage((u) => {
      seen.push((u as any).id)
    })

    await tg.startPolling({ offset: 3 })
    await flush()

    expect(seen).toEqual([3, 4])
    expect(offsets(server).slice(0, 2)).toEqual([3, 5])

    tg.stopPolling()
    server.wake()
  })

  it('an explicit offset of 0 keeps the cursor-less first poll', async () => {
    const server = new FakeServer([1])
    const tg = bot(server)

    await tg.startPolling({ offset: 0 })
    await flush()

    expect(server.calls[0].offset).toBeUndefined()

    tg.stopPolling()
    server.wake()
  })

  it('dropPendingUpdates discards the backlog before the first dispatch', async () => {
    const server = new FakeServer([1, 2, 3])
    const tg = bot(server)
    const seen: number[] = []

    tg.onMessage((u) => {
      seen.push((u as any).id)
    })

    await tg.startPolling({ dropPendingUpdates: true })
    await flush()
    server.push(4)
    await flush()

    expect(seen).toEqual([4])

    tg.stopPolling()
    server.wake()
  })

  it('dropPendingUpdates wins over a lower explicit offset', async () => {
    const server = new FakeServer([1, 2, 3, 4, 5])
    const tg = bot(server)
    const seen: number[] = []

    tg.onMessage((u) => {
      seen.push((u as any).id)
    })

    await tg.startPolling({ dropPendingUpdates: true, offset: 2 })
    await flush()

    expect(seen).toEqual([])

    tg.stopPolling()
    server.wake()
  })

  it('a higher explicit offset still skips past the dropped backlog', async () => {
    const server = new FakeServer([1, 2])
    const tg = bot(server)
    const seen: number[] = []

    tg.onMessage((u) => {
      seen.push((u as any).id)
    })

    await tg.startPolling({ dropPendingUpdates: true, offset: 10 })
    await flush()
    server.push(10, 11)
    await flush()

    expect(seen).toEqual([10, 11])

    tg.stopPolling()
    server.wake()
  })

  it('keeps the offset across stopPolling and startPolling', async () => {
    const server = new FakeServer([1, 2])
    const tg = bot(server)
    const seen: number[] = []

    tg.onMessage((u) => {
      seen.push((u as any).id)
    })

    await tg.startPolling()
    await flush()
    tg.stopPolling()
    server.wake()
    await flush()
    server.push(3)
    await tg.startPolling()
    await flush()

    expect(seen).toEqual([1, 2, 3])
    expect(server.calls.at(-1).offset).toBe(4)

    tg.stopPolling()
    server.wake()
  })
})

describe('overlapping batches', () => {
  const overlapping = () => {
    const calls: any[] = []
    const batches = [[message(1), message(2)], [message(2), message(3)]]

    return {
      calls,
      getUpdates: (params: any) => {
        calls.push(params)

        const batch = batches.shift()

        return batch === undefined ? new Promise<any[]>(() => {}) : Promise.resolve(batch)
      }
    }
  }

  const run = async (options: Record<string, unknown>) => {
    const fake = overlapping()
    const tg = new Telegram({ token: 'X', bot: STUB_BOT, ...options })
    const seen: number[] = []

    Object.defineProperty(tg, 'api', { value: { getUpdates: fake.getUpdates }, configurable: true })
    tg.onMessage((u) => {
      seen.push((u as any).id)
    })

    await tg.startPolling()
    await vi.waitFor(() => {
      expect(fake.calls.length).toBeGreaterThanOrEqual(3)
    })
    tg.stopPolling()

    return seen
  }

  it('dispatches a repeated update id twice by default', async () => {
    expect(await run({})).toEqual([1, 2, 2, 3])
  })

  it('dispatches it once with dedupeUpdates', async () => {
    expect(await run({ dedupeUpdates: true })).toEqual([1, 2, 3])
  })
})

describe('handler failures', () => {
  it('routes a rejection to the error funnel and keeps polling', async () => {
    const server = new FakeServer([1, 2, 3])
    const tg = bot(server)
    const errors: unknown[] = []
    const seen: number[] = []

    tg.catch((error) => {
      errors.push(error)
    })
    tg.onMessage((u) => {
      seen.push((u as any).id)

      if ((u as any).id === 2) {
        throw new Error('boom')
      }
    })

    await tg.startPolling()
    await flush()
    server.push(4)
    await flush()

    expect(seen).toEqual([1, 2, 3, 4])
    expect(errors).toHaveLength(1)
    expect((errors[0] as Error).message).toBe('boom')

    tg.stopPolling()
    server.wake()
  })
})

describe('network failures', () => {
  const network = () => new Error('ECONNRESET')

  it('retries after apiWait and resumes with the same offset', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    try {
      const server = new FakeServer([1])
      const tg = bot(server, { apiWait: 3000 })
      const seen: number[] = []

      tg.onMessage((u) => {
        seen.push((u as any).id)
      })

      await tg.startPolling()
      await flush()
      server.failNext(network())
      server.push(2)
      await flush()

      const before = server.calls.length

      await vi.advanceTimersByTimeAsync(2999)
      expect(server.calls.length).toBe(before)

      await vi.advanceTimersByTimeAsync(1)
      await flush()
      expect(server.calls.length).toBeGreaterThan(before)
      expect(seen).toEqual([1, 2])

      tg.stopPolling()
      server.wake()
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops after apiRetryLimit consecutive failures', async () => {
    const server = new FakeServer()
    const tg = bot(server, { apiRetryLimit: 2, apiWait: 1 })

    for (let i = 0; i < 10; i++) {
      server.failNext(network())
    }

    await tg.startPolling()
    await vi.waitFor(() => {
      expect(server.calls).toHaveLength(3)
    })
    await new Promise(resolve => setTimeout(resolve, 30))

    expect(server.calls).toHaveLength(3)
  })

  it('apiRetryLimit 0 gives up on the first failure', async () => {
    const server = new FakeServer()
    const tg = bot(server, { apiRetryLimit: 0, apiWait: 1 })

    server.failNext(network())
    server.failNext(network())
    await tg.startPolling()
    await new Promise(resolve => setTimeout(resolve, 30))

    expect(server.calls).toHaveLength(1)
  })

  it('apiRetryLimit -1 never gives up', async () => {
    const server = new FakeServer()
    const tg = bot(server, { apiRetryLimit: -1, apiWait: 1 })

    for (let i = 0; i < 25; i++) {
      server.failNext(network())
    }

    await tg.startPolling()
    await vi.waitFor(() => {
      expect(server.calls.length).toBeGreaterThan(25)
    })

    tg.stopPolling()
    server.wake()
  })

  it('stops on 409 conflict unless retries are unlimited', async () => {
    const server = new FakeServer()
    const tg = bot(server, { apiRetryLimit: 5, apiWait: 1 })

    server.failNext(new ApiError({ ok: false, error_code: 409, description: 'Conflict: terminated by other getUpdates request' }))
    await tg.startPolling()
    await new Promise(resolve => setTimeout(resolve, 30))

    expect(server.calls).toHaveLength(1)
  })

  it('keeps retrying a 409 with apiRetryLimit -1', async () => {
    const server = new FakeServer()
    const tg = bot(server, { apiRetryLimit: -1, apiWait: 1 })

    server.failNext(new ApiError({ ok: false, error_code: 409, description: 'Conflict' }))
    server.failNext(new ApiError({ ok: false, error_code: 409, description: 'Conflict' }))
    await tg.startPolling()
    await vi.waitFor(() => {
      expect(server.calls.length).toBeGreaterThanOrEqual(3)
    })

    tg.stopPolling()
    server.wake()
  })

  it('startPolling can start again after the loop gave up', async () => {
    const server = new FakeServer([1])
    const tg = bot(server, { apiRetryLimit: 0, apiWait: 1 })
    const seen: number[] = []

    tg.onMessage((u) => {
      seen.push((u as any).id)
    })
    server.failNext(network())
    await tg.startPolling()
    await new Promise(resolve => setTimeout(resolve, 20))
    await tg.startPolling()
    await flush()

    expect(seen).toEqual([1])

    tg.stopPolling()
    server.wake()
  })
})

describe('maxInFlight', () => {
  function gated (server: FakeServer, tg: Telegram, options: { concurrency?: number } = {}) {
    const gates = new Map<number, PromiseWithResolvers<void>>()
    const started: number[] = []
    const settled: number[] = []
    let running = 0
    let peakRunning = 0

    tg.onMessage(async (u) => {
      const id = (u as any).id as number
      const gate = Promise.withResolvers<void>()

      gates.set(id, gate)
      started.push(id)
      running += 1
      peakRunning = Math.max(peakRunning, running)
      await gate.promise
      running -= 1
      settled.push(id)
    })

    return {
      started,
      settled,
      peak: () => peakRunning,
      open: (id: number) => gates.get(id)!.resolve(),
      options
    }
  }

  it('limits the batch to the free capacity and never admits more than the cap', async () => {
    const server = new FakeServer([1, 2, 3, 4, 5, 6])
    const tg = bot(server)
    const g = gated(server, tg)

    await tg.startPolling({ maxInFlight: 2 })
    await flush()

    expect(server.calls[0].limit).toBe(2)
    expect(g.started).toEqual([1, 2])
    expect(server.calls).toHaveLength(1)

    g.open(1)
    await flush()

    expect(server.calls.at(-1).limit).toBe(1)
    expect(g.started).toEqual([1, 2, 3])

    g.open(2)
    g.open(3)
    await flush()
    g.open(4)
    g.open(5)
    await flush()
    g.open(6)
    await flush()

    expect(g.settled.sort()).toEqual([1, 2, 3, 4, 5, 6])
    expect(g.peak()).toBeLessThanOrEqual(2)
    expect(server.calls.every(call => call.limit >= 1 && call.limit <= 2)).toBe(true)

    tg.stopPolling()
    server.wake()
  })

  it('composes with concurrency: running <= concurrency, admitted <= maxInFlight', async () => {
    const server = new FakeServer([1, 2, 3, 4, 5, 6, 7, 8])
    const tg = bot(server)
    const g = gated(server, tg)

    await tg.startPolling({ maxInFlight: 4, concurrency: 2 })
    await flush()

    expect(g.started).toEqual([1, 2])
    expect(server.calls[0].limit).toBe(4)
    expect(server.calls).toHaveLength(1)

    for (let id = 1; id <= 8; id++) {
      await vi.waitFor(() => {
        expect(g.started).toContain(id)
      })
      expect(g.peak()).toBeLessThanOrEqual(2)
      expect(server.calls.at(-1).limit).toBeLessThanOrEqual(4)
      g.open(id)
      await flush()
    }

    expect(g.settled).toHaveLength(8)

    tg.stopPolling()
    server.wake()
  })

  it('seeded random arrivals never exceed the cap and keep per-key order', async () => {
    let seed = 20260101
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0

      return seed / 2 ** 32
    }

    const total = 60
    const server = new FakeServer(Array.from({ length: total }, (_, i) => i + 1))
    const chatOf = (id: number) => (id * 7) % 5
    const tg = bot(server)
    const order = new Map<number, number[]>()
    let admittedPeak = 0
    let running = 0
    let runningPeak = 0
    let done = 0
    const all = Promise.withResolvers<void>()

    tg.onMessage(async (u) => {
      const id = (u as any).id as number
      const chat = chatOf(id)

      running += 1
      runningPeak = Math.max(runningPeak, running)
      admittedPeak = Math.max(admittedPeak, (tg as any).admitted.size)
      order.set(chat, [...(order.get(chat) ?? []), id])
      await new Promise(resolve => setTimeout(resolve, Math.floor(random() * 4)))
      running -= 1

      if (++done === total) {
        all.resolve()
      }
    })

    await tg.startPolling({
      maxInFlight: 7,
      concurrency: 3,
      sequentializeBy: raw => String(chatOf(raw.update_id))
    })
    await all.promise

    expect(runningPeak).toBeLessThanOrEqual(3)
    expect(admittedPeak).toBeLessThanOrEqual(7)

    for (const ids of order.values()) {
      expect(ids).toEqual([...ids].sort((a, b) => a - b))
    }

    expect(done).toBe(total)

    tg.stopPolling()
    server.wake()
  })
})

describe('acknowledgement', () => {
  it('confirms a batch with the next getUpdates while its handlers are still running', async () => {
    const server = new FakeServer([1, 2])
    const tg = bot(server)
    const gate = Promise.withResolvers<void>()

    tg.onMessage(() => gate.promise)

    await tg.startPolling()
    await flush()

    expect(server.calls.at(-1).offset).toBe(3)

    gate.resolve()
    tg.stopPolling()
    server.wake()
  })

  it('shutdown waits for running handlers and the unconfirmed tail stays on the server', async () => {
    const server = new FakeServer([1])
    const tg = bot(server)
    const gate = Promise.withResolvers<void>()
    const finished = vi.fn()

    tg.onMessage(async () => {
      await gate.promise
      finished()
    })

    await tg.startPolling()
    await flush()
    server.push(2)

    const stopping = tg.shutdown()

    await flush()
    expect(finished).not.toHaveBeenCalled()

    gate.resolve()
    await stopping

    expect(finished).toHaveBeenCalledTimes(1)
    expect(server.calls.at(-1).offset).toBe(2)
  })
})
