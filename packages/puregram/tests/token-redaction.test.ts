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
