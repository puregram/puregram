import { afterAll, describe, expect, it } from 'vitest'

import { BotApiFailure, botApi } from '../bot-api'
import { readLiveEnv, readWebhookUrl } from '../env'

const env = readLiveEnv()
const url = readWebhookUrl()

interface WebhookInfo {
  url: string
  allowed_updates?: string[]
  has_custom_certificate: boolean
}

describe.skipIf(env === null)('setWebhook secret token and allowed_updates', () => {
  const api = botApi(env ?? { token: '', chatId: 0 })
  const target = url ?? 'https://example.com/puregram-live'

  afterAll(async () => {
    await api.call('deleteWebhook', {}).catch(() => undefined)
  })

  it('rejects a secret token over 256 characters', async () => {
    await expect(api.call('setWebhook', { url: target, secret_token: 'a'.repeat(257) })).rejects.toThrow(/secret token is too long/)
  })

  it('rejects characters outside A-Z a-z 0-9 _ -', async () => {
    for (const secret of ['has space', 'dot.dot', 'plus+', 'pad==', 'ünicode']) {
      const failure = await api.call('setWebhook', { url: target, secret_token: secret }).catch((error: unknown) => error)

      expect(failure, secret).toBeInstanceOf(BotApiFailure)
      expect((failure as BotApiFailure).description, secret).toMatch(/illegal characters/)
    }
  })

  it('accepts a 256 character token and an empty one', async () => {
    await api.call('setWebhook', { url: target, secret_token: 'a'.repeat(256) })
    await api.call('setWebhook', { url: target, secret_token: '' })
  })

  it('an omitted allowed_updates keeps the previous list and [] resets it to the default', async () => {
    await api.call('setWebhook', { url: target, allowed_updates: ['message', 'callback_query'] })

    const kept = await api.call<WebhookInfo>('getWebhookInfo')

    await api.call('setWebhook', { url: target })

    const omitted = await api.call<WebhookInfo>('getWebhookInfo')

    await api.call('setWebhook', { url: target, allowed_updates: [] })

    const reset = await api.call<WebhookInfo>('getWebhookInfo')

    expect([...kept.allowed_updates ?? []].sort()).toEqual(['callback_query', 'message'])
    expect([...omitted.allowed_updates ?? []].sort()).toEqual(['callback_query', 'message'])
    expect(reset.allowed_updates ?? []).toEqual([])
  })

  it.skipIf(url === null)('delivers the secret token header (needs PUREGRAM_LIVE_WEBHOOK_URL pointing at a receiver you run)', async () => {
    await api.call('setWebhook', { url: url ?? target, secret_token: 'live_secret-1' })
    console.info('[live] secret header delivery must be observed on the receiver at', url)
  })
})
