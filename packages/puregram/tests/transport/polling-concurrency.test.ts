import { describe, it, expect, vi } from 'vitest'

import { Telegram } from '../../src/telegram'

/* eslint-disable @typescript-eslint/no-explicit-any */
const stubApi = (tg: Telegram, methods: Record<string, (...args: any[]) => any>) => {
  const stub: Record<string, any> = {}

  for (const [name, fn] of Object.entries(methods)) {
    stub[name] = vi.fn().mockImplementation(fn)
  }

  Object.defineProperty(tg, 'api', { value: stub, configurable: true })
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const makeUpdate = (update_id: number, chatId: number, text = 'x') => ({
  update_id,
  message: { message_id: update_id, date: 0, chat: { id: chatId, type: 'private' }, text }
})

describe('polling concurrency + sequentializeBy', () => {
  it('updates with the same key dispatch serially (FIFO)', async () => {
    const tg = new Telegram({ token: 'X' })

    const updates = [
      makeUpdate(1, 100),
      makeUpdate(2, 100),
      makeUpdate(3, 100),
      makeUpdate(4, 100),
      makeUpdate(5, 100)
    ]

    let calls = 0

    stubApi(tg, {
      getMe: () => ({ id: 0, is_bot: true, first_name: 'bot', username: 'testbot' }),
      getUpdates: () => {
        calls++

        if (calls === 1) {
          return updates
        }

        tg.stopPolling()

        return []
      }
    })

    const trace: string[] = []
    const gates: (() => void)[] = []

    tg.onMessage(async (m) => {
      const id = m.raw.message_id

      trace.push(`start:${id}`)
      await new Promise<void>((resolve) => {
        gates.push(resolve)
      })
      trace.push(`end:${id}`)
    })

    await tg.startPolling({
      sequentializeBy: () => 'same'
    })

    // let the backgrounded loop pull the batch and spin up the first dispatch
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))

    // only the first dispatch should have started; all others wait on its completion
    expect(trace).toEqual(['start:1'])

    // release all gates in order, awaiting between each so the next entry can run
    for (let i = 0; i < updates.length; i++) {
      gates[0]?.()
      gates.shift()
      // let microtasks/timers run so the next chained dispatch begins
      await new Promise(resolve => setImmediate(resolve))
      await new Promise(resolve => setImmediate(resolve))
    }

    await tg.shutdown()

    expect(trace).toEqual([
      'start:1', 'end:1',
      'start:2', 'end:2',
      'start:3', 'end:3',
      'start:4', 'end:4',
      'start:5', 'end:5'
    ])
  })

  it('different keys dispatch in parallel up to concurrency cap', async () => {
    const tg = new Telegram({ token: 'X' })

    const updates = [
      makeUpdate(1, 100),
      makeUpdate(2, 200),
      makeUpdate(3, 300),
      makeUpdate(4, 400)
    ]

    let calls = 0

    stubApi(tg, {
      getMe: () => ({ id: 0, is_bot: true, first_name: 'bot', username: 'testbot' }),
      getUpdates: () => {
        calls++

        if (calls === 1) {
          return updates
        }

        tg.stopPolling()

        return []
      }
    })

    const running: Set<number> = new Set()
    let peak = 0
    const gates: (() => void)[] = []

    tg.onMessage(async (m) => {
      const id = m.raw.message_id

      running.add(id)
      peak = Math.max(peak, running.size)
      await new Promise<void>((resolve) => {
        gates.push(resolve)
      })
      running.delete(id)
    })

    await tg.startPolling({
      concurrency: 2,
      sequentializeBy: raw => String(raw.message?.chat.id ?? '')
    })

    // give the loop a couple ticks to spin up the first two dispatches
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))

    expect(running.size).toBe(2)
    expect(peak).toBe(2)

    // drain
    while (gates.length > 0) {
      gates.shift()?.()
      await new Promise(resolve => setImmediate(resolve))
      await new Promise(resolve => setImmediate(resolve))
    }

    await tg.shutdown()

    expect(peak).toBe(2)
  })

  it('maxInFlight pauses fetching while saturated, resumes as dispatches settle', async () => {
    const tg = new Telegram({ token: 'X' })

    let getUpdatesCalls = 0

    stubApi(tg, {
      getMe: () => ({ id: 0, is_bot: true, first_name: 'bot', username: 'testbot' }),
      getUpdates: () => {
        getUpdatesCalls++

        if (getUpdatesCalls === 1) {
          return [makeUpdate(1, 100), makeUpdate(2, 200)]
        }

        tg.stopPolling()

        return []
      }
    })

    let started = 0
    const gates: (() => void)[] = []

    tg.onMessage(async () => {
      started++
      await new Promise<void>((resolve) => {
        gates.push(resolve)
      })
    })

    await tg.startPolling({ maxInFlight: 2 })

    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))

    // both updates admitted and blocked; fetching is parked on backpressure
    expect(started).toBe(2)
    expect(getUpdatesCalls).toBe(1)

    // settle one — capacity frees, the loop resumes and fetches again (then stops)
    gates.shift()?.()

    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))

    expect(getUpdatesCalls).toBeGreaterThanOrEqual(2)

    for (const g of gates.splice(0)) {
      g()
    }

    await tg.shutdown()
  })

  it('unbounded concurrency by default — all updates start in parallel', async () => {
    const tg = new Telegram({ token: 'X' })

    const updates = [
      makeUpdate(1, 100),
      makeUpdate(2, 200),
      makeUpdate(3, 300)
    ]

    let calls = 0

    stubApi(tg, {
      getMe: () => ({ id: 0, is_bot: true, first_name: 'bot', username: 'testbot' }),
      getUpdates: () => {
        calls++

        if (calls === 1) {
          return updates
        }

        tg.stopPolling()

        return []
      }
    })

    let started = 0
    const gates: (() => void)[] = []

    tg.onMessage(async () => {
      started++
      await new Promise<void>((resolve) => {
        gates.push(resolve)
      })
    })

    await tg.startPolling()

    // all three should have started without any release
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))

    expect(started).toBe(3)

    for (const g of gates.splice(0)) {
      g()
    }

    await tg.shutdown()
  })
})

describe('polling restart', () => {
  it('keeps the concurrency cap across stop and start while old dispatches still run', async () => {
    const tg = new Telegram({ token: 'X', swallowDispatchErrors: true })
    let phase: 'first' | 'second' | 'idle' = 'first'

    stubApi(tg, {
      getMe: () => ({ id: 0, is_bot: true, first_name: 'bot', username: 'testbot' }),
      getUpdates: () => {
        if (phase === 'first') {
          phase = 'idle'

          return [makeUpdate(1, 1)]
        }

        if (phase === 'second') {
          phase = 'idle'

          return [makeUpdate(2, 2)]
        }

        return new Promise(resolve => setTimeout(() => resolve([]), 5))
      }
    })

    const started: number[] = []
    const gates: (() => void)[] = []

    tg.onMessage(async (m) => {
      started.push(m.raw.message_id)
      await new Promise<void>((resolve) => {
        gates.push(resolve)
      })
    })

    await tg.startPolling({ concurrency: 1 })
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(started).toEqual([1])

    tg.stopPolling()
    phase = 'second'
    await tg.startPolling({ concurrency: 1 })
    await new Promise(resolve => setTimeout(resolve, 30))

    expect(started).toEqual([1])

    gates[0]?.()
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(started).toEqual([1, 2])

    gates[1]?.()
    tg.stopPolling()
  })

  it('counts in-flight dispatches when the cap goes from unbounded to bounded and wakes waiters on a raise', async () => {
    const tg = new Telegram({ token: 'X', swallowDispatchErrors: true })
    const batches = [
      { concurrency: undefined as number | undefined, updates: [makeUpdate(1, 1), makeUpdate(2, 2)] },
      { concurrency: 3, updates: [makeUpdate(3, 3), makeUpdate(4, 4)] },
      { concurrency: 4, updates: [] as ReturnType<typeof makeUpdate>[] }
    ]
    let phase = -1

    stubApi(tg, {
      getMe: () => ({ id: 0, is_bot: true, first_name: 'bot', username: 'testbot' }),
      getUpdates: () => {
        const next = batches[phase]

        phase = -1

        return next === undefined ? new Promise(resolve => setTimeout(() => resolve([]), 5)) : next.updates
      }
    })

    const started: number[] = []
    const gates = new Map<number, VoidFunction>()

    tg.onMessage(async (m) => {
      started.push(m.raw.message_id)
      await new Promise<void>((resolve) => {
        gates.set(m.raw.message_id, resolve)
      })
    })

    phase = 0
    await tg.startPolling()
    await new Promise(resolve => setTimeout(resolve, 20))
    tg.stopPolling()

    phase = 1
    await tg.startPolling({ concurrency: 3 })
    await new Promise(resolve => setTimeout(resolve, 30))

    expect(started).toEqual([1, 2, 3])

    tg.stopPolling()
    phase = 2
    await tg.startPolling({ concurrency: 4 })
    await new Promise(resolve => setTimeout(resolve, 30))

    expect(started).toEqual([1, 2, 3, 4])

    for (const release of gates.values()) {
      release()
    }

    tg.stopPolling()
  })
})
