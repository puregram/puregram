import { createTestEnv } from '@puregram/test'
import { Telegram } from 'puregram'
import { describe, expect, it } from 'vitest'

import { stream } from '../src/plugin'

const CHAT = 8780552344

describe('shutdown with a live stream', () => {
  it('stops the run so the drain does not wait for the source', async () => {
    const tg = new Telegram({ token: 'X' }).extend(stream())
    const env = createTestEnv(tg)

    await tg.start()

    env.onApi('sendMessageDraft', true)
    env.onApi('sendMessage', { message_id: 1, date: 0, chat: { id: CHAT, type: 'private' }, text: 'x' })

    const outcome = Promise.withResolvers<{ stopped: boolean }>()

    tg.onMessage(async (message) => {
      const source = (async function * () {
        while (true) {
          yield 'tick '

          await new Promise(resolve => setTimeout(resolve, 10))
        }
      })()

      outcome.resolve(await (message as unknown as {
        stream: (s: AsyncIterable<string>, o: Record<string, unknown>) => Promise<{ stopped: boolean }>
      }).stream(source, { thinkingPlaceholder: false, editIntervalMs: 0 }))
    })

    const injected = env.inject({
      update_id: 1,
      message: {
        message_id: 1,
        date: 0,
        chat: { id: CHAT, type: 'private', first_name: 'u' },
        from: { id: CHAT, is_bot: false, first_name: 'u' },
        text: 'go'
      }
    })

    while (env.callsTo('sendMessageDraft').length === 0) {
      await new Promise(resolve => setImmediate(resolve))
    }

    const started = Date.now()

    await env.shutdown()

    expect(Date.now() - started).toBeLessThan(2000)
    expect((await outcome.promise).stopped).toBe(true)
    await injected
  })
})
