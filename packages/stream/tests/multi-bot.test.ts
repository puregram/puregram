import { createTestEnv } from '@puregram/test'
import { Telegram } from 'puregram'
import { describe, expect, it } from 'vitest'

import { stream } from '../src/plugin'

const privateMessage = (id: number) => ({
  update_id: id,
  message: { message_id: id, date: 0, chat: { id: 7, type: 'private' as const, first_name: 'u' }, from: { id: 7, is_bot: false, first_name: 'u' }, text: 'hi' }
})

const makeBot = () => {
  const tg = new Telegram({ token: 'X' }).extend(stream())
  const env = createTestEnv(tg)
  const actives: unknown[][] = []

  tg.onMessage(async (update) => {
    await update.stream((async function * () {
      yield 'hello '
      await Promise.resolve()
      actives.push([...tg.stream.active])
      yield 'world'
    })(), { editIntervalMs: 0 })
  })

  return { tg, env, actives }
}

describe('stream with several bots', () => {
  for (const target of ['a', 'b', 'c'] as const) {
    it(`update.stream of ${target} never goes through the other bots`, async () => {
      const bots = { a: makeBot(), b: makeBot(), c: makeBot() }

      await bots[target].env.inject(privateMessage(1))

      expect(bots[target].env.callsTo('sendMessage')).toHaveLength(1)
      expect(bots[target].env.callsTo('sendMessageDraft').length).toBeGreaterThan(0)
      expect(bots[target].actives.some(list => list.length === 1)).toBe(true)

      for (const [name, bot] of Object.entries(bots)) {
        if (name === target) {
          continue
        }

        expect(bot.env.callsTo('sendMessage')).toEqual([])
        expect(bot.env.callsTo('sendMessageDraft')).toEqual([])
        expect(bot.tg.stream.active).toEqual([])
        expect(bot.actives).toEqual([])
      }

      for (const bot of Object.values(bots)) {
        await bot.env.shutdown()
      }
    })
  }
})
