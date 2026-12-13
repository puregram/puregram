import { inspect } from 'node:util'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildUpdate } from '../../src/dispatch/update-builder'
import { Telegram } from '../../src/telegram'

const TOKEN = '123456:SYNTHETIC-token_value-for-tests-only'

const nested = {
  update_id: 9,
  message: {
    message_id: 3,
    date: 1,
    chat: { id: 10, type: 'supergroup', title: 't', is_forum: true },
    text: 'hi',
    reply_to_message: { message_id: 2, date: 1, chat: { id: 10, type: 'supergroup' } },
    pinned_message: { message_id: 1, date: 1, chat: { id: 10, type: 'supergroup' } }
  }
}

const callback = {
  update_id: 10,
  callback_query: {
    id: 'q',
    from: { id: 1, is_bot: false, first_name: 'a' },
    chat_instance: 'x',
    message: { message_id: 7, date: 1, chat: { id: 10, type: 'private' } }
  }
}

const business = {
  update_id: 11,
  business_message: {
    message_id: 5,
    date: 1,
    business_connection_id: 'bc',
    chat: { id: 10, type: 'private' },
    text: 'x'
  }
}

describe('token stays out of update output', () => {
  const tg = new Telegram({ token: TOKEN })

  for (const raw of [nested, callback, business]) {
    it(`inspect and JSON of update ${raw.update_id}`, () => {
      const update = buildUpdate(raw, tg)

      expect(inspect(update, { depth: 20, showHidden: true })).not.toContain(TOKEN)
      expect(JSON.stringify(update)).not.toContain(TOKEN)
    })
  }

  it('console.log of Telegram and its api proxy', () => {
    expect(inspect(tg, { depth: 20, showHidden: true })).not.toContain(TOKEN)
    expect(inspect(tg.api, { depth: 20, showHidden: true })).not.toContain(TOKEN)
  })
})

describe('token stays out of errors', () => {
  const url = `https://api.telegram.org/bot${TOKEN}/getMe`

  const failWith = async (error: unknown) => {
    const tg = new Telegram({ token: TOKEN, httpClient: { request: () => Promise.reject(error) } })

    return tg.api.getMe().then(() => undefined, (e: unknown) => e)
  }

  it('scrubs own string properties carried by http client errors', async () => {
    const original = Object.assign(new Error('boom'), { url, path: `/bot${TOKEN}/getMe` })
    const error = await failWith(original)

    expect(inspect(error, { depth: 10 })).not.toContain(TOKEN)
  })

  it('scrubs the url-encoded token', async () => {
    const encoded = encodeURIComponent(TOKEN)
    const error = await failWith(new Error(`bad ${encoded}`))

    expect(inspect(error, { depth: 10 })).not.toContain(encoded)
  })
})

describe('token stays out of debug output', () => {
  const previous = process.env.PUREGRAM_DEBUG

  afterEach(() => {
    process.env.PUREGRAM_DEBUG = previous
    vi.restoreAllMocks()
  })

  it('puregram:* logs for failing and succeeding calls', async () => {
    process.env.PUREGRAM_DEBUG = 'puregram:*'
    const written: string[] = []

    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      written.push(String(chunk))

      return true
    })

    const ok = new Telegram({
      token: TOKEN,
      httpClient: { request: () => Promise.resolve(new Response(JSON.stringify({ ok: true, result: true }))) }
    })
    const bad = new Telegram({
      token: TOKEN,
      httpClient: { request: () => Promise.reject(new Error(`x https://api.telegram.org/bot${TOKEN}/getMe`)) }
    })

    await ok.api.deleteWebhook()
    await bad.api.getMe().catch(() => undefined)

    expect(written.length).toBeGreaterThan(0)
    expect(written.join('')).not.toContain(TOKEN)
  })
})
