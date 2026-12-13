import { describe, expect, it } from 'vitest'

import { flow, WaitForCancelled } from '../../src'
import { makeTg } from '../helpers/make-tg'

describe('@puregram/flow — shutdown with a handler awaiting a waiter', () => {
  it('cancels the waiter so the drain does not block on it', async () => {
    const { tg, mock } = await makeTg(t => t.extend(flow()))
    const outcome = Promise.withResolvers<unknown>()

    tg.onMessage(async () => {
      try {
        await tg.flow.waitFor('message', { timeout: 60_000 })
        outcome.resolve('resolved')
      } catch (error) {
        outcome.resolve(error)
      }
    })

    await tg.start()

    const handler = tg.webhookHandler({ webhookReply: false })

    await handler({
      method: 'POST',
      headers: {},
      body: { update_id: 1, message: { message_id: 1, date: 0, chat: { id: 5, type: 'private' }, from: { id: 5, is_bot: false, first_name: 'a' }, text: 'x' } }
    })

    await new Promise(resolve => setTimeout(resolve, 20))

    const started = Date.now()

    await tg.shutdown()

    expect(Date.now() - started).toBeLessThan(2000)
    expect(await outcome.promise).toBeInstanceOf(WaitForCancelled)

    await mock.stop()
  })
})
