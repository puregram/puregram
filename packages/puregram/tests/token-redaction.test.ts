import { inspect } from 'node:util'

import { describe, expect, it } from 'vitest'

import { Telegram } from '../src/telegram'

const TOKEN = '123456:SECRET-token-value'

describe('token redaction', () => {
  it('keeps the token out of inspect and JSON output', () => {
    const tg = new Telegram({ token: TOKEN })

    expect(inspect(tg, { depth: 10 })).not.toContain(TOKEN)
    expect(inspect({ tg }, { depth: 10, showHidden: false })).not.toContain(TOKEN)
    expect(inspect(tg.options, { depth: 10 })).not.toContain(TOKEN)
    expect(JSON.stringify(tg.options)).not.toContain(TOKEN)
    expect(tg.options.token).toBe(TOKEN)
  })

  it('scrubs the token from network errors and their causes', async () => {
    const url = `https://api.telegram.org/bot${TOKEN}/getMe`
    const tg = new Telegram({
      token: TOKEN,
      httpClient: {
        request: () => Promise.reject(new TypeError(`fetch failed ${url}`, { cause: new Error(`connect ECONNREFUSED ${url}`) }))
      }
    })

    const error = await tg.api.getMe().then(() => undefined, (e: unknown) => e)

    expect(error).toBeInstanceOf(Error)
    expect(inspect(error, { depth: 10 })).not.toContain(TOKEN)
    expect((error as Error).message).toContain('<token>')
  })
})

describe('token redaction edge cases', () => {
  const failing = (error: unknown) => new Telegram({
    token: TOKEN,
    httpClient: { request: () => Promise.reject(error) }
  })

  it('keeps the original error when it is frozen', async () => {
    const original = Object.freeze(new Error(`boom ${TOKEN}`))
    const error = await failing(original).api.getMe().then(() => undefined, (e: unknown) => e)

    expect(error).toBe(original)
  })

  it('keeps the original error when message is getter-only', async () => {
    const original = new Error('x')

    Object.defineProperty(original, 'message', { get: () => `boom ${TOKEN}`, configurable: true })

    const error = await failing(original).api.getMe().then(() => undefined, (e: unknown) => e)

    expect(error).toBe(original)
    expect((error as Error).message).not.toContain(TOKEN)
  })

  it('scrubs members of an AggregateError', async () => {
    const original = new AggregateError([new Error(`a ${TOKEN}`)], `agg ${TOKEN}`)
    const error = await failing(original).api.getMe().then(() => undefined, (e: unknown) => e)

    expect(inspect(error, { depth: 10 })).not.toContain(TOKEN)
  })
})
