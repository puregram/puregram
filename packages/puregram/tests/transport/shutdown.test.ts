import { describe, expect, it, vi } from 'vitest'

import { Telegram } from '../../src/telegram'

const STUB_BOT = { id: 1, is_bot: true, first_name: 'stub', username: 'stubbot' } as any

const update = { update_id: 1, message: { message_id: 1, date: 0, chat: { id: 1, type: 'private' }, text: 'x' } }

describe('shutdown ordering', () => {
  it('runs cleanups, then drains in-flight handlers, then onShutdown hooks', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT })
    const order: string[] = []

    tg.onMessage(async () => {
      await new Promise(resolve => setTimeout(resolve, 30))
      order.push('handler done')
    })
    tg.registerCleanup(() => {
      order.push('cleanup')

      return Promise.resolve()
    })
    tg.useHook('onShutdown', () => {
      order.push('onShutdown')
    })

    await tg.webhookHandler({ webhookReply: false })({ method: 'POST', headers: {}, body: update })
    await tg.shutdown()

    expect(order).toEqual(['cleanup', 'handler done', 'onShutdown'])
  })

  it('wins over a startPolling that is still starting', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const getUpdates = vi.fn().mockResolvedValue([])
    const tg = new Telegram({ token: 'X' })

    Object.defineProperty(tg, 'api', {
      value: {
        getMe: () => gate.then(() => STUB_BOT),
        getUpdates
      },
      configurable: true
    })

    const starting = tg.startPolling()
    const stopping = tg.shutdown()

    release()
    await Promise.all([starting, stopping])
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(getUpdates).not.toHaveBeenCalled()
  })
})
