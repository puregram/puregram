import { describe, expect, it } from 'vitest'

import { CallbackQueryUpdate, ChatJoinRequestUpdate, MessageUpdate } from '../src/generated/updates'
import type { TelegramLike } from '../src/telegram-like'

function recordingTg () {
  const calls: { method: string, params: Record<string, unknown> }[] = []
  const api = new Proxy({}, {
    get: (_target, method: string) => (params: Record<string, unknown>) => {
      calls.push({ method, params })

      return Promise.resolve(true)
    }
  })

  return { tg: { api } as unknown as TelegramLike, calls }
}

const BUSINESS_RAW = {
  message_id: 10,
  date: 0,
  chat: { id: 5, type: 'private' as const },
  business_connection_id: 'bc1',
  text: 'hi'
}

describe('business messages', () => {
  it('routes delete to deleteBusinessMessages', async () => {
    const { tg, calls } = recordingTg()

    await new MessageUpdate(BUSINESS_RAW as never, tg).delete()

    expect(calls).toEqual([{
      method: 'deleteBusinessMessages',
      params: { business_connection_id: 'bc1', message_ids: [10] }
    }])
  })

  it('routes deleteMany to deleteBusinessMessages', async () => {
    const { tg, calls } = recordingTg()

    await new MessageUpdate(BUSINESS_RAW as never, tg).deleteMany([1, 2])

    expect(calls).toEqual([{
      method: 'deleteBusinessMessages',
      params: { business_connection_id: 'bc1', message_ids: [1, 2] }
    }])
  })

  it('keeps deleteMessage for regular messages', async () => {
    const { tg, calls } = recordingTg()

    await new MessageUpdate({ ...BUSINESS_RAW, business_connection_id: undefined } as never, tg).delete()

    expect(calls[0]).toEqual({ method: 'deleteMessage', params: { chat_id: 5, message_id: 10 } })
  })

  it('forwards business_connection_id from editRich', async () => {
    const { tg, calls } = recordingTg()

    await new MessageUpdate(BUSINESS_RAW as never, tg).editRich({ html: '<p>x</p>' } as never)

    expect(calls[0]!.params).toMatchObject({ business_connection_id: 'bc1', chat_id: 5, message_id: 10 })
  })

  it('forwards business_connection_id from callback query edits and deletes', async () => {
    const { tg, calls } = recordingTg()
    const update = new CallbackQueryUpdate({
      id: 'q',
      from: { id: 1, is_bot: false, first_name: 'u' },
      chat_instance: 'c',
      message: BUSINESS_RAW
    } as never, tg)

    await update.edit('t')
    await update.editReplyMarkup()
    await update.editRich({ html: '<p>x</p>' } as never)
    await update.delete()

    expect(calls.slice(0, 3).map(c => c.params.business_connection_id)).toEqual(['bc1', 'bc1', 'bc1'])
    expect(calls[3]).toEqual({
      method: 'deleteBusinessMessages',
      params: { business_connection_id: 'bc1', message_ids: [10] }
    })
  })
})

describe('chat join request sends', () => {
  const raw = {
    chat: { id: -100, type: 'supergroup' as const, title: 'g' },
    from: { id: 7, is_bot: false, first_name: 'u' },
    user_chat_id: 7,
    date: 0,
    query_id: 'jq'
  }

  it('sends to the applicant chat', async () => {
    const { tg, calls } = recordingTg()

    await new ChatJoinRequestUpdate(raw as never, tg).send('welcome')

    expect(calls[0]).toEqual({ method: 'sendMessage', params: { chat_id: 7, text: 'welcome' } })
  })

  it('keeps group-level methods on the group', async () => {
    const { tg, calls } = recordingTg()

    await new ChatJoinRequestUpdate(raw as never, tg).approve()

    expect(calls[0]!.params).toMatchObject({ chat_id: -100, user_id: 7 })
  })
})

describe('direct messages chats', () => {
  const raw = {
    message_id: 10,
    date: 0,
    chat: { id: -100, type: 'channel' as const, title: 'c' },
    direct_messages_topic: { topic_id: 42 },
    text: 'hi'
  }

  it('fills direct_messages_topic_id on send and reply', async () => {
    const { tg, calls } = recordingTg()
    const update = new MessageUpdate(raw as never, tg)

    await update.send('a')
    await update.reply('b')

    expect(calls.map(c => c.params.direct_messages_topic_id)).toEqual([42, 42])
  })

  it('lets the caller override the topic', async () => {
    const { tg, calls } = recordingTg()

    await new MessageUpdate(raw as never, tg).send('a', { direct_messages_topic_id: 5 })

    expect(calls[0]!.params.direct_messages_topic_id).toBe(5)
  })

  it('does not add the field outside direct messages chats', async () => {
    const { tg, calls } = recordingTg()

    await new MessageUpdate({ ...raw, direct_messages_topic: undefined } as never, tg).send('a')

    expect('direct_messages_topic_id' in calls[0]!.params).toBe(false)
  })
})
