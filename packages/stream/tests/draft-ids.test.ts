import { createTestEnv } from '@puregram/test'
import { Telegram } from 'puregram'
import { expect, it } from 'vitest'

import { stream } from '../src/plugin'

it('concurrent update.stream calls on one update own disjoint draft ids', async () => {
  const tg = new Telegram({ token: 'X' }).extend(stream())
  const env = createTestEnv(tg)
  const gate = Promise.withResolvers<void>()
  const stopped: boolean[] = []

  const source = () => (async function * () {
    yield 'hello'

    await gate.promise
  })()

  tg.onMessage(async (update) => {
    const runs = [
      update.stream(source(), { editIntervalMs: 0, canStop: true }),
      update.stream(source(), { editIntervalMs: 0, canStop: true })
    ]

    await new Promise(resolve => setTimeout(resolve, 50))

    const draftId = (5 * 256) + 1

    await env.inject({
      update_id: 2,
      stopped_message_generation: { chat: { id: 7, type: 'private', first_name: 'u' }, draft_id: draftId }
    })

    gate.resolve()
    stopped.push(...(await Promise.all(runs)).map(result => result.stopped))
  })

  await env.inject({
    update_id: 1,
    message: { message_id: 5, date: 0, chat: { id: 7, type: 'private' as const, first_name: 'u' }, from: { id: 7, is_bot: false, first_name: 'u' }, text: 'hi' }
  })

  expect(stopped).toEqual([true, false])
})

it('an explicit draftIdOffset pushes a derived claim aside', async () => {
  const tg = new Telegram({ token: 'X' }).extend(stream())
  const env = createTestEnv(tg)
  const gate = Promise.withResolvers<void>()
  const drafts: number[] = []

  tg.useHook('onBeforeRequest', (ctx) => {
    if (ctx.method === 'sendMessageDraft') {
      drafts.push((ctx.params as { draft_id: number } | undefined)?.draft_id ?? -1)
    }
  })

  const source = () => (async function * () {
    yield 'hello'

    await gate.promise
  })()

  tg.onMessage(async (update) => {
    const runs = [
      update.stream(source(), { editIntervalMs: 0, thinkingPlaceholder: false, draftIdOffset: 5 * 256 }),
      update.stream(source(), { editIntervalMs: 0, thinkingPlaceholder: false })
    ]

    await new Promise(resolve => setTimeout(resolve, 50))

    gate.resolve()
    await Promise.all(runs)
  })

  await env.inject({
    update_id: 1,
    message: { message_id: 5, date: 0, chat: { id: 7, type: 'private' as const, first_name: 'u' }, from: { id: 7, is_bot: false, first_name: 'u' }, text: 'hi' }
  })

  expect(new Set(drafts).size).toBe(2)
})
