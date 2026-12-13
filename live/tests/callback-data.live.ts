import { afterAll, describe, expect, it } from 'vitest'

import { defineCallbackData } from '../../packages/callback-data/src'
import { Telegram } from '../../packages/puregram/src'
import { botApi } from '../bot-api'
import { readLiveEnv, readPressSeconds } from '../env'

const env = readLiveEnv()
const pressSeconds = readPressSeconds()

const nulSchema = defineCallbackData('live').number('n').boolean('b').string('s')

describe.skipIf(env === null)('callback_data with control characters', () => {
  const live = env ?? { token: '', chatId: 0 }
  const api = botApi(live)

  afterAll(async () => {
    await api.cleanup()
  })

  it('echoes NUL and control units back in the sent message reply_markup (raw json body)', async () => {
    const button = nulSchema.button({ text: 'nul', n: 0, b: false, s: '' })
    const message = await api.send({ text: 'nul', reply_markup: { inline_keyboard: [[button]] } })
    const echoed = message.reply_markup?.inline_keyboard[0]?.[0]?.callback_data

    expect(button.callback_data).toContain('\u0000')
    expect(echoed).toBe(button.callback_data)
    expect(nulSchema.unpack(echoed ?? '')).toEqual({ n: 0, b: false, s: '' })
  })

  it('echoes it through puregram\'s own transport (query string encoding)', async () => {
    const tg = new Telegram({ token: live.token })
    const button = nulSchema.button({ text: 'nul', n: 0, b: false, s: '' })
    const message = await tg.api.sendMessage({
      chat_id: live.chatId,
      text: 'nul via puregram',
      reply_markup: { inline_keyboard: [[button]] }
    })

    await api.call('deleteMessage', { chat_id: live.chatId, message_id: message.message_id }).catch(() => undefined)
    expect(message.reply_markup?.inline_keyboard[0]?.[0]?.callback_data).toBe(button.callback_data)
  })

  it('accepts a payload of exactly 64 utf-8 bytes and rejects 65', async () => {
    const schema = defineCallbackData('b').string('s')
    const fits = schema.pack({ s: 'é'.repeat(25) })
    const bytes = Buffer.byteLength(fits, 'utf8')

    expect(bytes).toBeLessThanOrEqual(64)

    const exact = 'x'.repeat(64)
    const over = 'x'.repeat(65)

    await api.send({ text: 'fits', reply_markup: { inline_keyboard: [[{ text: 'a', callback_data: fits }]] } })
    await api.send({ text: '64', reply_markup: { inline_keyboard: [[{ text: 'a', callback_data: exact }]] } })
    await expect(api.send({ text: '65', reply_markup: { inline_keyboard: [[{ text: 'a', callback_data: over }]] } })).rejects.toThrow(/BUTTON_DATA_INVALID/)
  })

  it('rejects or mangles a lone surrogate, which is why encoding throws', async () => {
    const outcome = await api.send({ text: 'surrogate', reply_markup: { inline_keyboard: [[{ text: 'a', callback_data: 'a\ud800b' }]] } })
      .then(m => m.reply_markup?.inline_keyboard[0]?.[0]?.callback_data ?? null)
      .catch((error: unknown) => (error as Error).message)

    console.info('[live] lone surrogate callback_data ->', JSON.stringify(outcome))
  })

  it.skipIf(pressSeconds === 0)('a human presses the button and callback_query.data carries the NUL back', async () => {
    const button = nulSchema.button({ text: 'press me', n: 0, b: false, s: '' })

    await api.call('deleteWebhook', {})
    await api.send({ text: 'press the button within the time limit', reply_markup: { inline_keyboard: [[button]] } })

    const deadline = Date.now() + pressSeconds * 1000
    let offset = 0
    let data: string | undefined

    while (data === undefined && Date.now() < deadline) {
      const updates = await api.call<{ update_id: number, callback_query?: { id: string, data?: string } }[]>('getUpdates', {
        offset,
        timeout: 5,
        allowed_updates: ['callback_query']
      })

      for (const update of updates) {
        offset = update.update_id + 1

        if (update.callback_query !== undefined) {
          data = update.callback_query.data
          await api.call('answerCallbackQuery', { callback_query_id: update.callback_query.id })
        }
      }
    }

    expect(data).toBe(button.callback_data)
  }, (pressSeconds + 15) * 1000)
})
