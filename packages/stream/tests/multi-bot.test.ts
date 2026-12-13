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
  for (const [first, second] of [['a', 'b'], ['b', 'a']] as const) {
    it(`update.stream of ${first} never goes through ${second}`, async () => {
      const bots = { a: makeBot(), b: makeBot() }

      await bots[first].env.inject(privateMessage(1))

      expect(bots[first].env.callsTo('sendMessage')).toHaveLength(1)
      expect(bots[first].env.callsTo('sendMessageDraft').length).toBeGreaterThan(0)
      expect(bots[first].actives.some(list => list.length === 1)).toBe(true)
      expect(bots[second].env.callsTo('sendMessage')).toEqual([])
      expect(bots[second].env.callsTo('sendMessageDraft')).toEqual([])
      expect(bots[second].tg.stream.active).toEqual([])
      expect(bots[second].actives).toEqual([])

      await bots.a.env.shutdown()
      await bots.b.env.shutdown()
    })
  }
})
