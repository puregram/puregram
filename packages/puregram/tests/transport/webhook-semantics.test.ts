import { Readable } from 'node:stream'

import { describe, expect, it, vi } from 'vitest'

import { Telegram } from '../../src/telegram'

/* eslint-disable @typescript-eslint/no-explicit-any */
const STUB_BOT = { id: 1, is_bot: true, first_name: 'stub', username: 'stubbot' } as any

const ok = (result: unknown = true) => ({ status: 200, json: () => Promise.resolve({ ok: true, result }) })

const message = (id: number, chatId = id) => ({
  update_id: id,
  message: { message_id: id, date: 0, chat: { id: chatId, type: 'private' }, text: 'x' }
})

const flush = () => new Promise(resolve => setImmediate(resolve))

function client () {
  const calls: { method: string, url: string }[] = []

  return {
    calls,
    request: ({ url }: { url: string }) => {
      calls.push({ method: url.split('?')[0]!.split('/').pop()!, url })

      return Promise.resolve(ok())
    }
  }
}

const post = (handler: ReturnType<Telegram['webhookHandler']>, body: Record<string, unknown>, headers: Record<string, string | undefined> = {}) =>
  handler({ method: 'POST', headers, body })

describe('concurrent deliveries', () => {
  it('give every delivery its own reply slot', async () => {
    const http = client()
    const tg = new Telegram({ token: 'X', bot: STUB_BOT, httpClient: http })
    const handler = tg.webhookHandler()
    let seed = 7
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0

      return seed / 2 ** 32
    }

    tg.onMessage(async (update) => {
      await new Promise(resolve => setTimeout(resolve, Math.floor(random() * 5)))
      await tg.api.sendChatAction({ chat_id: update.raw.chat.id, action: 'typing' })
    })

    const responses = await Promise.all(Array.from({ length: 40 }, (_, i) => post(handler, message(i + 1, 1000 + i))))

    responses.forEach((response, i) => {
      expect(response.status).toBe(200)
      expect(JSON.parse(response.body)).toEqual({ method: 'sendChatAction', chat_id: 1000 + i, action: 'typing' })
    })
    expect(http.calls).toHaveLength(0)

    await tg.shutdown()
  })

  it('a second safe call in the same delivery goes over http while the first rides the response', async () => {
    const http = client()
    const tg = new Telegram({ token: 'X', bot: STUB_BOT, httpClient: http })

    tg.onMessage(async (update) => {
      await tg.api.sendChatAction({ chat_id: update.raw.chat.id, action: 'typing' })
      await tg.api.sendChatAction({ chat_id: update.raw.chat.id, action: 'upload_photo' })
    })

    const response = await post(tg.webhookHandler(), message(1))

    await tg.shutdown()

    expect(JSON.parse(response.body).action).toBe('typing')
    expect(http.calls.map(call => call.method)).toEqual(['sendChatAction'])
  })
})

describe('secret token', () => {
  const secret = 'abcDEF_123-xyz'

  const status = async (headers: Record<string, string | undefined>) => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT })
    const seen = vi.fn()

    tg.onMessage(seen)

    const response = await post(tg.webhookHandler({ secretToken: secret }), message(1), headers)

    await tg.shutdown()

    return { status: response.status, dispatched: seen.mock.calls.length }
  }

  it.each([
    ['missing', {}],
    ['undefined', { 'x-telegram-bot-api-secret-token': undefined }],
    ['wrong', { 'x-telegram-bot-api-secret-token': 'abcDEF_123-xyZ' }],
    ['a prefix', { 'x-telegram-bot-api-secret-token': secret.slice(0, -1) }],
    ['longer', { 'x-telegram-bot-api-secret-token': secret + 'x' }],
    ['empty', { 'x-telegram-bot-api-secret-token': '' }],
    ['unicode of the same length', { 'x-telegram-bot-api-secret-token': 'я'.repeat(secret.length) }],
    ['code units shifted by 256', { 'x-telegram-bot-api-secret-token': String.fromCharCode(...[...secret].map(c => c.charCodeAt(0) + 0x100)) }],
    ['capitalised header name on the raw handler', { 'X-Telegram-Bot-Api-Secret-Token': secret }]
  ])('rejects %s with 401 and dispatches nothing', async (_, headers) => {
    expect(await status(headers)).toEqual({ status: 401, dispatched: 0 })
  })

  it('accepts the exact token', async () => {
    expect(await status({ 'x-telegram-bot-api-secret-token': secret })).toEqual({ status: 200, dispatched: 1 })
  })

  it('treats the header name case-insensitively through the node adapter', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT })
    const seen = vi.fn()

    tg.onMessage(seen)

    const callback = tg.getWebhookCallback({ secretToken: secret })
    const res = {
      statusCode: 0,
      body: '',
      writeHead (code: number) {
        this.statusCode = code
      },
      end (chunk?: string) {
        this.body = chunk ?? ''
      }
    }
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(message(1)))]), {
      method: 'POST',
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret }
    })

    await callback(req as any, res as any)
    await tg.shutdown()

    expect(res.statusCode).toBe(200)
    expect(seen).toHaveBeenCalledTimes(1)
  })

  it('rejects a bad token before starting the bot', async () => {
    const getMe = vi.fn()
    const tg = new Telegram({
      token: 'X',
      httpClient: {
        request: (...args: unknown[]) => {
          getMe(...args)

          return Promise.reject(new Error('no'))
        }
      }
    })

    const response = await post(tg.webhookHandler({ secretToken: secret }), message(1), {})

    expect(response.status).toBe(401)
    expect(getMe).not.toHaveBeenCalled()
  })
})

describe('duplicate delivery', () => {
  it('dispatches a redelivered update id twice by default', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT })
    const seen = vi.fn()

    tg.onMessage(seen)

    const handler = tg.webhookHandler({ webhookReply: false })

    await post(handler, message(1))
    await post(handler, message(1))
    await tg.shutdown()

    expect(seen).toHaveBeenCalledTimes(2)
  })

  it('with dedupeUpdates the second delivery is acknowledged at once while the first still runs', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT, dedupeUpdates: true })
    const gate = Promise.withResolvers<void>()
    const seen = vi.fn(() => gate.promise)

    tg.onMessage(seen)

    const handler = tg.webhookHandler()
    const first = post(handler, message(1))
    const second = await post(handler, message(1))

    expect(second).toMatchObject({ status: 200, body: '' })
    expect(seen).toHaveBeenCalledTimes(1)

    gate.resolve()
    await first
    await tg.shutdown()
  })

  it('with dedupeUpdates a failed first delivery is not retried by a redelivery', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT, dedupeUpdates: true, swallowDispatchErrors: true })
    const seen = vi.fn(() => {
      throw new Error('boom')
    })

    tg.onMessage(seen)

    const handler = tg.webhookHandler({ webhookReply: false })

    expect((await post(handler, message(1))).status).toBe(200)
    expect((await post(handler, message(1))).status).toBe(200)
    await tg.shutdown()

    expect(seen).toHaveBeenCalledTimes(1)
  })
})

describe('response outcome with webhookReply', () => {
  it('answers 200 with an empty body when the handler throws before claiming', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT })
    const errors: unknown[] = []

    tg.catch((error) => {
      errors.push(error)
    })
    tg.onMessage(() => {
      throw new Error('boom')
    })

    const response = await post(tg.webhookHandler(), message(1))

    await flush()

    expect(response).toMatchObject({ status: 200, body: '' })
    expect(errors).toHaveLength(1)

    await tg.shutdown()
  })

  it('keeps the claimed reply when the handler throws after claiming', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT, httpClient: client() })
    const errors: unknown[] = []

    tg.catch((error) => {
      errors.push(error)
    })
    tg.onMessage(async (update) => {
      await tg.api.sendChatAction({ chat_id: update.raw.chat.id, action: 'typing' })
      throw new Error('after')
    })

    const response = await post(tg.webhookHandler(), message(1, 5))

    await flush()

    expect(JSON.parse(response.body)).toEqual({ method: 'sendChatAction', chat_id: 5, action: 'typing' })
    expect(errors).toHaveLength(1)

    await tg.shutdown()
  })

  it('answers when the timeout fires and lets the handler finish afterwards', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    try {
      const tg = new Telegram({ token: 'X', bot: STUB_BOT })
      const gate = Promise.withResolvers<void>()
      let finished = false

      tg.onMessage(async () => {
        await gate.promise
        finished = true
      })

      const pending = post(tg.webhookHandler({ timeoutMilliseconds: 1000 }), message(1))

      await vi.advanceTimersByTimeAsync(999)
      expect(finished).toBe(false)

      const answered = vi.fn()
      const watching = pending.then(answered)

      await vi.advanceTimersByTimeAsync(0)
      expect(answered).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1)
      expect(await watching).toBeUndefined()
      expect(await pending).toMatchObject({ status: 200, body: '' })
      expect(finished).toBe(false)

      const stopping = tg.shutdown()

      gate.resolve()
      await stopping
      expect(finished).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers when the handler releases itself through shutdown', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT })
    const gate = Promise.withResolvers<void>()

    tg.onMessage(async () => {
      await tg.shutdown()
      await gate.promise
    })

    const response = await post(tg.webhookHandler(), message(1))

    expect(response).toMatchObject({ status: 200, body: '' })

    gate.resolve()
    await flush()
  })

  it('does not hold the response for a handler that never settles when webhookReply is off', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT })

    tg.onMessage(() => new Promise(() => {}))

    expect(await post(tg.webhookHandler({ webhookReply: false }), message(1))).toMatchObject({ status: 200, body: '' })
  })
})

describe('shutdown and webhooks', () => {
  it('answers 503 for every delivery while the drain waits on a running handler', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT })
    const gate = Promise.withResolvers<void>()

    tg.onMessage(() => gate.promise)

    const handler = tg.webhookHandler({ webhookReply: false })

    await post(handler, message(1))

    const stopping = tg.shutdown()
    const late = await Promise.all([post(handler, message(2)), post(handler, message(3))])

    expect(late.map(response => response.status)).toEqual([503, 503])

    gate.resolve()
    await stopping
  })

  it('does not answer 503 on a method or auth failure ahead of the shutdown check', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT })
    const gate = Promise.withResolvers<void>()

    tg.onMessage(() => gate.promise)

    const handler = tg.webhookHandler({ webhookReply: false, secretToken: 'abc' })

    await post(handler, message(1), { 'x-telegram-bot-api-secret-token': 'abc' })

    const stopping = tg.shutdown()

    expect((await handler({ method: 'GET', headers: {}, body: undefined })).status).toBe(405)

    gate.resolve()
    await stopping
  })

  it('a delivery after shutdown completed starts the bot again and runs its handler', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT })
    const init = vi.fn()
    const seen = vi.fn()

    tg.useHook('onInit', init)
    tg.onMessage(seen)

    const handler = tg.webhookHandler({ webhookReply: false })

    await post(handler, message(1))
    await tg.shutdown()
    expect(init).toHaveBeenCalledTimes(1)

    const late = await post(handler, message(2))

    await tg.shutdown()

    expect(late.status).toBe(200)
    expect(init).toHaveBeenCalledTimes(2)
    expect(seen).toHaveBeenCalledTimes(2)
  })

  it('a delivery parked on a slow start is drained by a shutdown that lands meanwhile', async () => {
    const tg = new Telegram({ token: 'X', bot: STUB_BOT })
    const gate = Promise.withResolvers<void>()
    const order: string[] = []

    tg.useHook('onInit', async (_, next) => {
      await gate.promise
      await next()
    })
    tg.useHook('onShutdown', () => {
      order.push('shutdown-hook')
    })
    tg.onMessage(() => {
      order.push('handler')
    })

    const delivery = post(tg.webhookHandler({ webhookReply: false }), message(1))

    await flush()

    const stopping = tg.shutdown()

    gate.resolve()

    const response = await delivery

    await stopping

    expect(response.status).toBe(200)
    expect(order).toEqual(['handler', 'shutdown-hook'])
  })
})
