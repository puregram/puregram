import { describe, it, expect, vi } from 'vitest'

import { Telegram } from '../../src/telegram'

const stubApi = (tg: Telegram, methods: Record<string, (...args: any[]) => any>) => {
  const stub: Record<string, any> = {}

  for (const [name, fn] of Object.entries(methods)) {
    stub[name] = vi.fn().mockImplementation(fn)
  }

  Object.defineProperty(tg, 'api', { value: stub, configurable: true })
}

describe('polling', () => {
  it('dispatches updates to handlers', async () => {
    const tg = new Telegram({ token: 'X' })

    const updates = [
      { update_id: 1, message: { message_id: 1, date: 0, chat: { id: 100, type: 'private' }, text: 'hello' } }
    ]

    let calls = 0

    stubApi(tg, {
      getMe: () => ({ id: 0, is_bot: true, first_name: 'bot', username: 'testbot' }),
      getUpdates: () => {
        calls++

        if (calls > 1) {
          tg.stopPolling()

          return []
        }

        return updates
      }
    })

    const received: unknown[] = []

    const dispatched = new Promise<void>((resolve) => {
      tg.onMessage((u) => {
        received.push(u)
        resolve()
      })
    })

    await tg.startPolling()
    await dispatched

    expect(received).toHaveLength(1)
    expect((received[0] as { kind: string }).kind).toBe('message')
  })

  it('dropPendingUpdates returns count', async () => {
    const tg = new Telegram({ token: 'X' })

    let pulls = 0

    stubApi(tg, {
      getUpdates: () => {
        pulls++

        if (pulls === 1) {
          return [{ update_id: 1 }, { update_id: 2 }]
        }

        if (pulls === 2) {
          return [{ update_id: 3 }]
        }

        return []
      }
    })

    const dropped = await tg.dropPendingUpdates()

    expect(dropped).toBe(3)
  })

  const message = (id: number) => ({ update_id: id, message: { message_id: id, date: 0, chat: { id: 100, type: 'private' }, text: 'hi' } })

  it('dispatches updates after dropPendingUpdates', async () => {
    const tg = new Telegram({ token: 'X' })
    let pulls = 0

    stubApi(tg, {
      getMe: () => ({ id: 0, is_bot: true, first_name: 'bot', username: 'testbot' }),
      getUpdates: () => {
        pulls++

        if (pulls === 1) {
          return [{ update_id: 1 }]
        }

        if (pulls === 2) {
          return []
        }

        if (pulls === 3) {
          return [message(2)]
        }

        tg.stopPolling()

        return []
      }
    })

    const received: unknown[] = []
    const dispatched = new Promise<void>((resolve) => {
      tg.onMessage((u) => {
        received.push(u)
        resolve()
      })
    })

    await tg.dropPendingUpdates()
    await tg.startPolling()
    await dispatched

    expect(received).toHaveLength(1)
  })

  it('advances past an explicit starting offset', async () => {
    const tg = new Telegram({ token: 'X' })
    const offsets: unknown[] = []

    stubApi(tg, {
      getMe: () => ({ id: 0, is_bot: true, first_name: 'bot', username: 'testbot' }),
      getUpdates: (params: { offset?: number }) => {
        offsets.push(params.offset)

        if (offsets.length === 1) {
          return [message(42)]
        }

        tg.stopPolling()

        return []
      }
    })

    let handled = 0
    const dispatched = new Promise<void>((resolve) => {
      tg.onMessage(() => {
        handled++
        resolve()
      })
    })

    await tg.startPolling({ offset: 42 })
    await dispatched
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(offsets.slice(0, 2)).toEqual([42, 43])
    expect(handled).toBe(1)
  })

  it('dropPendingUpdates(false) does not touch the queue', async () => {
    const tg = new Telegram({ token: 'X' })
    const getUpdates = vi.fn().mockResolvedValue([{ update_id: 1 }])

    stubApi(tg, { getUpdates })

    expect(await tg.dropPendingUpdates(false)).toBe(0)
    expect(getUpdates).not.toHaveBeenCalled()
  })

  const controlled = (tg: Telegram) => {
    const pending: { params: any, resolve: (value: unknown[]) => void, reject: (error: unknown) => void }[] = []
    const log: any[] = []
    let active = 0
    let maxActive = 0

    stubApi(tg, {
      getMe: () => ({ id: 0, is_bot: true, first_name: 'bot', username: 'testbot' }),
      getUpdates: (params: any) => {
        active++
        maxActive = Math.max(maxActive, active)
        log.push(params)

        return new Promise((resolve, reject) => {
          pending.push({
            params,
            resolve: (value) => {
              active--
              resolve(value)
            },
            reject: (error) => {
              active--
              reject(error)
            }
          })
        })
      }
    })

    return { pending, log, maxActive: () => maxActive }
  }

  const tick = () => new Promise(resolve => setTimeout(resolve, 5))

  it('never overlaps getUpdates when dropping while polling', async () => {
    const tg = new Telegram({ token: 'X' })
    const stub = controlled(tg)
    const received: number[] = []

    tg.onMessage((u) => {
      received.push((u as any).id)
    })

    await tg.startPolling()
    await tick()
    expect(stub.pending).toHaveLength(1)

    const dropping = tg.dropPendingUpdates()

    await tick()
    expect(stub.pending).toHaveLength(1)

    stub.pending.shift()!.resolve([])
    await tick()
    stub.pending.shift()!.resolve([{ update_id: 5 }])
    await tick()
    stub.pending.shift()!.resolve([])
    expect(await dropping).toBe(1)
    await tick()

    const next = stub.pending.shift()!

    expect(next.params.offset).toBe(6)
    next.resolve([message(7)])
    await tick()

    expect(received).toEqual([7])
    expect(stub.maxActive()).toBe(1)

    tg.stopPolling()
    stub.pending.shift()?.resolve([])
  })

  it('keeps the cursor monotonic when an older batch lands after a drop', async () => {
    const tg = new Telegram({ token: 'X' })
    const stub = controlled(tg)

    tg.onMessage(() => {})
    await tg.startPolling({ offset: 100 })
    await tick()

    stub.pending.shift()!.resolve([message(3)])
    await tick()

    expect(stub.pending.shift()!.params.offset).toBe(100)
    tg.stopPolling()
  })

  it('runs at most one loop after a quick stop and start', async () => {
    const tg = new Telegram({ token: 'X' })
    const stub = controlled(tg)
    const received: number[] = []

    tg.onMessage((u) => {
      received.push((u as any).id)
    })

    await tg.startPolling()
    await tick()

    tg.stopPolling()
    await tg.startPolling()
    await tick()

    expect(stub.pending).toHaveLength(1)

    stub.pending.shift()!.resolve([message(1)])
    await tick()

    expect(received).toEqual([])
    expect(stub.pending).toHaveLength(1)
    expect(stub.pending[0]!.params.offset).toBeUndefined()

    stub.pending.shift()!.resolve([message(1)])
    await tick()

    expect(received).toEqual([1])
    expect(stub.pending).toHaveLength(1)
    expect(stub.maxActive()).toBe(1)

    tg.stopPolling()
    stub.pending.shift()?.resolve([])
  })

  it('does not stop the new loop when a stale loop fails', async () => {
    const tg = new Telegram({ token: 'X', apiRetryLimit: 0 })
    const stub = controlled(tg)

    tg.onMessage(() => {})
    await tg.startPolling()
    await tick()

    tg.stopPolling()
    await tg.startPolling()
    stub.pending.shift()!.reject(new Error('boom'))
    await tick()
    stub.pending.shift()?.resolve([message(1)])
    await tick()

    expect(stub.pending).toHaveLength(1)
    tg.stopPolling()
    stub.pending.shift()?.resolve([])
  })

  it('resets the retry budget after an empty successful poll', async () => {
    const tg = new Telegram({ token: 'X', apiRetryLimit: 1, apiWait: 1 })
    let calls = 0

    stubApi(tg, {
      getMe: () => ({ id: 0, is_bot: true, first_name: 'bot', username: 'testbot' }),
      getUpdates: () => {
        calls++

        if (calls % 2 === 1 && calls < 6) {
          throw new Error('flaky')
        }

        return new Promise(resolve => setTimeout(resolve, 2, []))
      }
    })

    await tg.startPolling()
    await new Promise(resolve => setTimeout(resolve, 80))

    expect(calls).toBeGreaterThan(6)
    tg.stopPolling()
  })
})
