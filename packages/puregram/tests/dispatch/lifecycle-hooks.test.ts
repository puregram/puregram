import type { TelegramBotFullInfo } from '@puregram/api'
import { describe, expect, it } from 'vitest'

import { Telegram } from '../../src/telegram'

const STUB_BOT = { id: 1, is_bot: true, first_name: 'stub', username: 'stubbot' } as TelegramBotFullInfo

function offline () {
  return new Telegram({
    token: 'X',
    bot: STUB_BOT,
    swallowDispatchErrors: true,
    httpClient: { request: () => Promise.reject(new Error('unexpected request')) }
  })
}

describe('lifecycle hooks', () => {
  it('runs every onInit and onShutdown hook, even ones that never call next', async () => {
    const tg = offline()
    const seen: string[] = []

    tg.useHook('onInit', () => {
      seen.push('init:a')
    })
    tg.useHook('onInit', () => {
      seen.push('init:b')
    })
    tg.useHook('onShutdown', () => {
      seen.push('down:a')
    })
    tg.useHook('onShutdown', () => {
      seen.push('down:b')
    })

    await tg.start()
    await tg.shutdown()

    expect(seen).toEqual(['init:a', 'init:b', 'down:a', 'down:b'])
  })

  it('still lets a hook that calls next wrap the hooks after it', async () => {
    const tg = offline()
    const seen: string[] = []

    tg.useHook('onShutdown', async (_ctx, next) => {
      seen.push('a:before')
      await next()
      seen.push('a:after')
    })
    tg.useHook('onShutdown', () => {
      seen.push('b')
    })

    await tg.start()
    await tg.shutdown()

    expect(seen).toEqual(['a:before', 'b', 'a:after'])
  })
})
