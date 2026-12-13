import { AsyncLocalStorage } from 'node:async_hooks'

import { describe, expect, it, vi } from 'vitest'

import { TelegramCore } from '../../src/core'
import { Telegram } from '../../src/telegram'

/* eslint-disable @typescript-eslint/no-explicit-any */
const STUB_BOT = { id: 1, is_bot: true, first_name: 'stub', username: 'stubbot' } as any

const HUNG = Symbol('hung')

async function settles<T> (promise: Promise<T>, ms = 1000) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const watchdog = new Promise<typeof HUNG>((resolve) => {
    timer = setTimeout(() => resolve(HUNG), ms)
  })

  try {
    return await Promise.race([promise, watchdog])
  } finally {
    clearTimeout(timer)
  }
}

const message = (id: number, chatId = id) => ({
  update_id: id,
  message: { message_id: id, date: 0, chat: { id: chatId, type: 'private' }, text: 'x' }
})

function offline () {
  const tg = new Telegram({
    token: 'X',
    bot: STUB_BOT,
    httpClient: { request: () => Promise.reject(new Error('unexpected request')) }
  })
  const errors: unknown[] = []

  tg.catch((error) => {
    errors.push(error)
  })

  return { tg, errors }
}

const deliver = (tg: Telegram, id: number) =>
  tg.webhookHandler({ webhookReply: false })({ method: 'POST', headers: {}, body: message(id) })

const inject = (tg: TelegramCore, raw: Record<string, unknown>) =>
  (tg as any).handleIncoming(raw) as Promise<void>

function stubPolling (tg: Telegram, batches: Record<string, unknown>[][]) {
  const idle = Promise.withResolvers<never[]>()
  let call = 0
  const getUpdates = vi.fn(() => {
    const batch = batches[call++]

    return batch === undefined ? idle.promise : Promise.resolve(batch)
  })

  Object.defineProperty(tg, 'api', { value: { getUpdates }, configurable: true })

  return { getUpdates, finish: () => idle.resolve([]) }
}

class BareCore extends TelegramCore {
  constructor () {
    super({ bot: STUB_BOT })
  }

  protected callApi () {
    return Promise.reject(new Error('unexpected request'))
  }

  protected reportDispatchError () {}
}

describe('shutdown called from handlers', () => {
  for (const mode of ['one', 'both', 'outside'] as const) {
    it(`completes when ${mode === 'one' ? 'one of two handlers' : mode === 'both' ? 'both handlers' : 'a handler and an outside caller'} await shutdown`, async () => {
      const { tg, errors } = offline()
      const bothEntered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const order: string[] = []
      let entered = 0

      tg.useHook('onShutdown', () => {
        order.push('hook')
      })
      tg.onMessage(async (update) => {
        const id = update.raw.message_id

        if (++entered === 2) {
          bothEntered.resolve()
        }

        await release.promise

        if (id === 1 || mode === 'both') {
          await tg.shutdown()
        }

        order.push(`done:${id}`)
      })

      const responses = await Promise.all([deliver(tg, 1), deliver(tg, 2)])

      expect(responses.map(response => response.status)).toEqual([200, 200])
      await bothEntered.promise

      const outside = mode === 'outside' ? tg.shutdown() : undefined
      const finished = vi.waitFor(() => {
        expect(order).toHaveLength(3)
      })

      release.resolve()

      expect(await settles(Promise.all([finished, outside]))).not.toBe(HUNG)
      expect(order.filter(entry => entry === 'hook')).toHaveLength(1)
      expect(errors).toEqual([])

      if (mode === 'one' || mode === 'outside') {
        expect(order.indexOf('done:2')).toBeLessThan(order.indexOf('hook'))
      }
    })
  }

  it('runs the code after await shutdown() once the hooks are done', async () => {
    const { tg } = offline()
    const order: string[] = []
    const done = Promise.withResolvers<void>()

    tg.useHook('onShutdown', () => {
      order.push('hook')
    })
    tg.onMessage(async () => {
      await tg.shutdown()
      order.push('after')
      done.resolve()
    })

    await deliver(tg, 1)

    expect(await settles(done.promise)).not.toBe(HUNG)
    expect(order).toEqual(['hook', 'after'])
  })

  it('completes when a nested dispatch awaits shutdown inside its parent', async () => {
    const { tg } = offline()
    const done = Promise.withResolvers<void>()

    tg.onMessage(async (update) => {
      if (update.raw.message_id === 1) {
        await inject(tg, message(2))
        done.resolve()

        return
      }

      await tg.shutdown()
    })

    await deliver(tg, 1)

    expect(await settles(done.promise)).not.toBe(HUNG)
  })
})

describe('shutdown drain', () => {
  it('waits for handlers dispatched without a transport', async () => {
    const tg = new BareCore()
    const release = Promise.withResolvers<void>()
    const order: string[] = []

    tg.onMessage(async () => {
      await release.promise
      order.push('handler')
    })
    tg.useHook('onShutdown', () => {
      order.push('hook')
    })

    await tg.start()

    const running = inject(tg, message(1))
    const stopping = tg.shutdown()

    await new Promise(resolve => setImmediate(resolve))
    expect(order).toEqual([])

    release.resolve()
    await Promise.all([running, stopping])

    expect(order).toEqual(['handler', 'hook'])
  })

  it('drains work queued behind a handler that awaits shutdown', async () => {
    const { tg } = offline()
    const { finish } = stubPolling(tg, [[message(1, 7), message(2, 7)]])
    const order: string[] = []
    const done = Promise.withResolvers<void>()

    tg.useHook('onShutdown', () => {
      order.push('hook')
    })
    tg.onMessage(async (update) => {
      const id = update.raw.message_id

      if (id === 1) {
        await tg.shutdown()
        order.push('resumed:1')
        done.resolve()

        return
      }

      order.push('ran:2')
    })

    await tg.startPolling({ sequentializeBy: raw => String(raw.message?.chat.id) })

    expect(await settles(done.promise)).not.toBe(HUNG)
    finish()

    expect(order).toEqual(['ran:2', 'hook', 'resumed:1'])
  })

  it('drains work waiting for a concurrency slot held by a handler that awaits shutdown', async () => {
    const { tg } = offline()
    const { finish } = stubPolling(tg, [[message(1), message(2)]])
    const order: string[] = []
    const done = Promise.withResolvers<void>()

    tg.useHook('onShutdown', () => {
      order.push('hook')
    })
    tg.onMessage(async (update) => {
      if (update.raw.message_id === 1) {
        await tg.shutdown()
        done.resolve()

        return
      }

      order.push('ran:2')
    })

    await tg.startPolling({ concurrency: 1 })

    expect(await settles(done.promise)).not.toBe(HUNG)
    finish()

    expect(order).toEqual(['ran:2', 'hook'])
  })

  it('does not wait for a long poll that is still open, and drops its batch', async () => {
    const { tg } = offline()
    const poll = Promise.withResolvers<Record<string, unknown>[]>()
    const getUpdates = vi.fn(() => poll.promise)
    const handler = vi.fn()

    Object.defineProperty(tg, 'api', { value: { getUpdates }, configurable: true })
    tg.onMessage(handler)

    await tg.startPolling()
    await vi.waitFor(() => {
      expect(getUpdates).toHaveBeenCalledTimes(1)
    })

    expect(await settles(tg.shutdown())).not.toBe(HUNG)

    poll.resolve([message(1)])
    await new Promise(resolve => setImmediate(resolve))

    expect(handler).not.toHaveBeenCalled()
    expect(getUpdates).toHaveBeenCalledTimes(1)
  })

  it('leaves nothing tracked once handlers that awaited shutdown finish', async () => {
    const { tg } = offline()
    const done = Promise.withResolvers<void>()
    let finished = 0

    tg.onMessage(async () => {
      await tg.shutdown()

      if (++finished === 2) {
        done.resolve()
      }
    })

    await Promise.all([deliver(tg, 1), deliver(tg, 2)])
    expect(await settles(done.promise)).not.toBe(HUNG)
    await new Promise(resolve => setImmediate(resolve))

    expect((tg as any).inFlight.size).toBe(0)
    expect((tg as any).admitted.size).toBe(0)
  })
})

describe('shutdown failures', () => {
  it('runs the hooks after a throwing one, rejects with its error, and stays restartable', async () => {
    const { tg } = offline()
    const boom = new Error('boom')
    const later = vi.fn()

    tg.useHook('onShutdown', () => {
      throw boom
    })
    tg.useHook('onShutdown', later)

    await tg.start()
    await expect(tg.shutdown()).rejects.toBe(boom)
    expect(later).toHaveBeenCalledTimes(1)

    await tg.shutdown()
    expect(later).toHaveBeenCalledTimes(1)

    await tg.start()
    await expect(tg.shutdown()).rejects.toBe(boom)
    expect(later).toHaveBeenCalledTimes(2)
  })

  it('runs every cleanup and the hooks when a cleanup throws', async () => {
    const tg = new BareCore()
    const boom = new Error('boom')
    const seen: string[] = []

    tg.registerCleanup(() => Promise.reject(boom))
    tg.registerCleanup(() => {
      seen.push('cleanup:b')

      return Promise.resolve()
    })
    tg.useHook('onShutdown', () => {
      seen.push('hook')
    })

    await tg.start()
    await expect(tg.shutdown()).rejects.toBe(boom)

    expect(seen).toEqual(['cleanup:b', 'hook'])
  })

  it('reports every failure when several cleanups and hooks throw', async () => {
    const tg = new BareCore()

    tg.registerCleanup(() => Promise.reject(new Error('cleanup')))
    tg.useHook('onShutdown', () => {
      throw new Error('hook')
    })

    await tg.start()

    const error = await tg.shutdown().catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(AggregateError)
    expect((error as AggregateError).errors.map(e => (e as Error).message)).toEqual(['cleanup', 'hook'])
  })

  it('keeps shutting down when Telegram logs a throwing cleanup', async () => {
    const { tg } = offline()
    const hook = vi.fn()

    tg.registerCleanup(() => Promise.reject(new Error('boom')))
    tg.useHook('onShutdown', hook)

    await tg.start()
    await tg.shutdown()

    expect(hook).toHaveBeenCalledTimes(1)
  })
})

describe('shutdown from inside the lifecycle', () => {
  it('resolves when an onShutdown hook calls it', async () => {
    const { tg } = offline()
    const hook = vi.fn(() => tg.shutdown())

    tg.useHook('onShutdown', hook)

    await tg.start()

    expect(await settles(tg.shutdown())).not.toBe(HUNG)
    expect(hook).toHaveBeenCalledTimes(1)
  })

  it('resolves when a cleanup calls it', async () => {
    const { tg } = offline()

    tg.registerCleanup(() => tg.shutdown())

    await tg.start()

    expect(await settles(tg.shutdown())).not.toBe(HUNG)
  })

  it('cancels the start when an onInit hook calls it', async () => {
    const { tg } = offline()
    const later = vi.fn()
    const down = vi.fn()
    let cancel = true

    tg.useHook('onInit', async () => {
      if (cancel) {
        cancel = false
        await tg.shutdown()
      }
    })
    tg.useHook('onInit', later)
    tg.useHook('onShutdown', down)

    expect(await settles(tg.start().then(() => 'started', (error: Error) => error.message))).toMatch(/cancelled/)
    expect(later).not.toHaveBeenCalled()
    expect(down).toHaveBeenCalledTimes(1)

    await tg.start()
    expect(later).toHaveBeenCalledTimes(1)

    await tg.shutdown()
    expect(down).toHaveBeenCalledTimes(2)
  })

  it('cancels the start when a plugin install calls it', async () => {
    const { tg } = offline()
    const down = vi.fn()

    tg.useHook('onShutdown', down)

    const extended = tg.extend({
      name: 'quitter',
      install: async (bot) => {
        await bot.shutdown()

        return {}
      }
    })

    expect(await settles(extended.start().then(() => 'started', (error: Error) => error.message))).toMatch(/cancelled/)
    expect(down).toHaveBeenCalledTimes(1)
  })

  it('runs a cancelled start outside the caller async context', async () => {
    const { tg } = offline()
    const als = new AsyncLocalStorage<string>()
    let seen: string | undefined = 'unset'

    tg.useHook('onInit', async () => {
      tg.registerCleanup(() => {
        seen = als.getStore()

        return Promise.resolve()
      })
      await tg.shutdown()
    })

    await als.run('caller', () => tg.start()).catch(() => {})

    expect(seen).toBeUndefined()
  })

  it('lets a cleanup call the api while the install that cancelled the start is pending', async () => {
    const tg = new Telegram({
      token: 'X',
      bot: STUB_BOT,
      httpClient: { request: () => Promise.resolve({ status: 200, json: () => Promise.resolve({ ok: true, result: true }) }) as any }
    })
    const cleanup = vi.fn()

    tg.catch(() => {})

    const extended = tg.extend({
      name: 'quitter',
      install: async (bot) => {
        bot.registerCleanup(async () => {
          cleanup(await bot.api.deleteWebhook())
        })
        await bot.shutdown()

        return {}
      }
    })

    expect(await settles(extended.start().then(() => 'started', (error: Error) => error.message))).toMatch(/cancelled/)
    expect(cleanup).toHaveBeenCalledWith(true)
  })

  it('waits for a pending plugin install and runs the cleanup it registers', async () => {
    const { tg } = offline()
    const gate = Promise.withResolvers<void>()
    const cleanup = vi.fn(() => Promise.resolve())
    const down = vi.fn()

    tg.useHook('onShutdown', down)

    const extended = tg.extend({
      name: 'slow',
      install: async (bot) => {
        await gate.promise
        bot.registerCleanup(cleanup)

        return {}
      }
    })

    const starting = extended.start()
    const stopping = extended.shutdown()

    gate.resolve()

    expect(await settles(Promise.all([starting, stopping]))).not.toBe(HUNG)
    expect(cleanup).toHaveBeenCalledTimes(1)
    expect(down).toHaveBeenCalledTimes(1)
  })
})
/* eslint-enable @typescript-eslint/no-explicit-any */
