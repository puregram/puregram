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
    await expect(Promise.all([starting, stopping])).resolves.toBeDefined()
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(getUpdates).not.toHaveBeenCalled()
  })
})

describe('shutdown edge cases', () => {
  const post = (tg: Telegram, id = 1) => tg.webhookHandler({ webhookReply: false })({
    method: 'POST',
    headers: {},
    body: { ...update, update_id: id }
  })

  it('does not hang when a handler awaits shutdown itself', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT })
    const done = Promise.withResolvers<void>()

    tg.onMessage(async () => {
      await tg.shutdown()
      done.resolve()
    })

    await post(tg)

    await expect(Promise.race([
      done.promise.then(() => 'done'),
      new Promise(resolve => setTimeout(() => resolve('hung'), 1000))
    ])).resolves.toBe('done')
  })

  it('runs shutdown hooks once for concurrent calls and again after a restart', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT })
    const hook = vi.fn()

    tg.useHook('onShutdown', hook)
    await tg.start()
    await Promise.all([tg.shutdown(), tg.shutdown()])

    expect(hook).toHaveBeenCalledTimes(1)

    await tg.start()
    await tg.shutdown()

    expect(hook).toHaveBeenCalledTimes(2)
  })

  it('rejects webhook deliveries with 503 while shutting down', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT })

    tg.onMessage(() => new Promise(resolve => setTimeout(resolve, 50)))

    await post(tg)

    const stopping = tg.shutdown()
    const late = await post(tg, 2)

    await stopping

    expect(late.status).toBe(503)
  })

  it('stops the listener when shutdown lands during setWebhook', async () => {
    const gate = Promise.withResolvers<void>()
    const tg = new Telegram({
      token: 'X',
      bot: STUB_BOT,
      httpClient: {
        request: () => gate.promise.then(() => ({ status: 200, json: () => Promise.resolve({ ok: true, result: true }) }))
      }
    })

    const starting = tg.startWebhook({ url: 'https://example.com/hook', port: 0, host: '127.0.0.1' })

    await new Promise(resolve => setTimeout(resolve, 20))
    await tg.shutdown()
    gate.resolve()

    const result = await starting

    expect(result.server).toBeUndefined()
  })
})
