import { Readable } from 'node:stream'

import { describe, expect, it } from 'vitest'

import { Telegram } from '../../src/telegram'

const STUB_BOT = { id: 1, is_bot: true, first_name: 'stub', username: 'stubbot' } as never

function recordingClient () {
  const calls: string[] = []

  return {
    calls,
    client: {
      request: ({ url }: { url: string }) => {
        calls.push(url)

        return Promise.resolve(new Response(JSON.stringify({ ok: true, result: true })))
      }
    }
  }
}

describe('webhook reply slot is bound to the receiving bot', () => {
  it('a call made through bot B inside bot A handler is sent by bot B, not returned in A response', async () => {
    const a = recordingClient()
    const b = recordingClient()
    const botA = new Telegram({ token: '1:AAA', bot: STUB_BOT, httpClient: a.client })
    const botB = new Telegram({ token: '2:BBB', bot: STUB_BOT, httpClient: b.client })

    botA.onMessage(async (update) => {
      await botB.api.sendChatAction({ chat_id: update.raw.chat.id, action: 'typing' })
    })

    const body = JSON.stringify({ update_id: 1, message: { message_id: 1, date: 0, chat: { id: 1, type: 'private' } } })
    const request = Object.assign(Readable.from([Buffer.from(body)]), { method: 'POST', headers: {} }) as never
    const response = {
      body: '',
      writeHead () {},
      end (chunk?: string) {
        this.body = chunk ?? ''
      }
    }

    await botA.getWebhookCallback()(request, response as never)
    await new Promise(resolve => setImmediate(resolve))
    await botA.shutdown()

    expect(b.calls.some(url => url.includes('/bot2:BBB/sendChatAction'))).toBe(true)
    expect(response.body).not.toContain('sendChatAction')
    expect(a.calls).toHaveLength(0)
  })
})
