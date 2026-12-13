import type { TelegramBotFullInfo } from '@puregram/api'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Telegram } from '../../src/telegram'

const TOKEN = '123456:SYNTHETIC-token_value-for-tests-only'
const STUB_BOT = { id: 1, is_bot: true, first_name: 'stub', username: 'stubbot' } as TelegramBotFullInfo

describe('token redaction on less common error paths', () => {
  it('redacts a string rejection from a custom http client', async () => {
    const tg = new Telegram({
      token: TOKEN,
      bot: STUB_BOT,
      httpClient: {
        // eslint-disable-next-line prefer-promise-reject-errors -- custom clients may reject with a plain string
        request: input => Promise.reject(`fetch failed ${input.url}`)
      }
    })

    const error = await tg.api.getMe().catch((caught: unknown) => caught)

    expect(typeof error).toBe('string')
    expect(error).not.toContain(TOKEN)
    expect(error).toContain('<token>')
  })

  it('redacts an error an onError hook builds from the request url', async () => {
    const tg = new Telegram({
      token: TOKEN,
      bot: STUB_BOT,
      httpClient: { request: () => Promise.reject(new Error('socket hang up')) }
    })

    tg.useHook('onError', (_error, ctx) => new Error(`request to ${ctx.url} failed`))

    const error = await tg.api.getMe().catch((caught: unknown) => caught) as Error

    expect(error.message).not.toContain(TOKEN)
    expect(error.message).toContain('<token>')
  })

  it('redacts an error raised while a download is streaming', async () => {
    const tg = new Telegram({
      token: TOKEN,
      bot: STUB_BOT,
      httpClient: {
        request: () => Promise.reject(new Error('unexpected request')),
        download: url => Promise.resolve({
          status: 200,
          body: new ReadableStream<Uint8Array>({
            start (controller) {
              controller.enqueue(new Uint8Array([1, 2, 3]))
            },
            pull (controller) {
              controller.error(new Error(`connection reset while reading ${url}`))
            }
          })
        })
      }
    })

    const target = { file_id: 'f', file_unique_id: 'u', file_path: 'photos/a.jpg' }
    const streamed = await (async () => {
      for await (const chunk of await tg.downloadStream(target)) {
        expect(chunk).toBeDefined()
      }
    })().catch((caught: unknown) => caught) as Error
    const buffered = await tg.download(target).catch((caught: unknown) => caught) as Error

    for (const error of [streamed, buffered]) {
      expect(error.message).toContain('connection reset')
      expect(error.message).not.toContain(TOKEN)
    }
  })
})

describe('deep error chains', () => {
  it('redacts every cause in a long chain and survives a cycle', async () => {
    let inner: Error = new Error(`root cause ${TOKEN}`)

    for (let i = 0; i < 8; i++) {
      inner = new Error(`wrapper ${i}`, { cause: inner })
    }

    const looped = new Error(`loop ${TOKEN}`)

    looped.cause = looped

    const outer = new AggregateError([inner, looped], 'both')
    const tg = new Telegram({
      token: TOKEN,
      bot: STUB_BOT,
      httpClient: { request: () => Promise.reject(outer) }
    })

    await tg.api.getMe().catch(() => undefined)

    let cursor: unknown = inner

    while (cursor instanceof Error) {
      expect(cursor.message).not.toContain(TOKEN)
      cursor = cursor.cause
    }

    expect(looped.message).not.toContain(TOKEN)
  })
})

describe('raw debug output', () => {
  const previous = process.env.PUREGRAM_DEBUG

  afterEach(() => {
    process.env.PUREGRAM_DEBUG = previous
    vi.restoreAllMocks()
  })

  it('masks secret request params', async () => {
    process.env.PUREGRAM_DEBUG = 'puregram:api:raw'
    const written: string[] = []

    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      written.push(String(chunk))

      return true
    })

    const tg = new Telegram({
      token: TOKEN,
      bot: STUB_BOT,
      httpClient: { request: () => Promise.resolve(new Response(JSON.stringify({ ok: true, result: true }))) }
    })

    await tg.api.setWebhook({ url: 'https://example.com/hook', secret_token: 'webhook-secret-value' })
    await tg.api.createInvoiceLink({
      title: 't',
      description: 'd',
      payload: 'p',
      provider_token: 'provider-secret-value',
      currency: 'USD',
      prices: [{ label: 'x', amount: 1 }]
    })

    const output = written.join('')

    expect(output).toContain('setWebhook')
    expect(output).not.toContain('webhook-secret-value')
    expect(output).not.toContain('provider-secret-value')
  })

  it('masks a url-encoded token with lowercase hex', async () => {
    const encoded = encodeURIComponent(TOKEN).replace('%3A', '%3a')
    const tg = new Telegram({
      token: TOKEN,
      bot: STUB_BOT,
      httpClient: { request: () => Promise.reject(new Error(`failed ${encoded}`)) }
    })

    const error = await tg.api.getMe().catch((caught: unknown) => caught) as Error

    expect(error.message).not.toContain(encoded)
    expect(error.message).toContain('<token>')
  })
})
