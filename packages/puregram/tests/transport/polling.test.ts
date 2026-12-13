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
})
