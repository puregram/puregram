import { ApiError, InlineKeyboard, MediaSource, Telegram } from 'puregram'
import { afterEach, describe, expect, it } from 'vitest'

import { createTestEnv } from '../src'

const STUB_BOT = { id: 1, is_bot: true, first_name: 'stub', username: 'stubbot' } as never

function setup () {
  const tg = new Telegram({ token: 'TEST', bot: STUB_BOT })
  const env = createTestEnv(tg)

  cleanups.push(() => env.shutdown())

  return { tg, env, user: env.createUser() }
}

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(fn => fn()))
})

describe('concurrent requests', () => {
  it('record each call with its own params and write to its own chat', async () => {
    const { tg, env } = setup()

    tg.useHook('onBeforeRequest', async (_ctx, next) => {
      await new Promise(resolve => setTimeout(resolve, 5))

      return next()
    })

    await Promise.all([
      tg.api.sendMessage({ chat_id: 1, text: 'A' }),
      tg.api.sendMessage({ chat_id: 2, text: 'B' })
    ])

    expect(env.apiCalls.map(c => c.params.text).sort()).toEqual(['A', 'B'])
    expect(env.chats.find(c => c.id === 1)!.lastBotMessage!.text).toBe('A')
    expect(env.chats.find(c => c.id === 2)!.lastBotMessage!.text).toBe('B')
  })
})

describe('params rewritten by other plugins', () => {
  it('stub the request as sent and record it as the handler wrote it', async () => {
    const { tg, env, user } = setup()
    const formatted = { plain: 'hi there' }

    tg.useHook('onBeforeRequest', (ctx, next) => {
      if (ctx.params?.text === formatted) {
        ctx.params = { ...ctx.params, text: formatted.plain, entities: [{ type: 'bold', offset: 0, length: 2 }] }
      }

      return next()
    })

    await tg.api.sendMessage({ chat_id: user.pmChat.id, text: formatted as never })

    const [call] = env.callsTo('sendMessage')

    expect(call?.error).toBeUndefined()
    expect(call?.params.text).toBe(formatted)
    expect(user.pmChat.lastBotMessage?.text).toBe('hi there')
  })

  it('keep text that only looks like json as the string that was sent', async () => {
    const { tg, user } = setup()

    await tg.api.sendMessage({ chat_id: user.pmChat.id, text: '123' })
    expect(user.pmChat.lastBotMessage?.text).toBe('123')

    await tg.api.sendMessage({ chat_id: user.pmChat.id, text: 'null' })
    expect(user.pmChat.lastBotMessage?.text).toBe('null')
  })
})

describe('reply_markup', () => {
  it('builders are stored as wire json so clickByText works', async () => {
    const { tg, user } = setup()

    await tg.api.sendMessage({
      chat_id: user.pmChat.id,
      text: 'hi',
      reply_markup: InlineKeyboard.keyboard([[InlineKeyboard.text({ text: 'Go', payload: 'go' })]])
    } as never)

    const msg = user.pmChat.lastBotMessage!

    expect(msg.replyMarkup).toEqual({ inline_keyboard: [[{ text: 'Go', callback_data: 'go' }]] })
    await expect(user.clickByText('Go', msg)).resolves.toBeUndefined()
  })

  it('media sends keep their reply_markup', async () => {
    const { tg, user } = setup()

    await tg.api.sendPhoto({
      chat_id: user.pmChat.id,
      photo: 'AgACfile',
      reply_markup: { inline_keyboard: [[{ text: 'A', callback_data: 'a' }]] }
    })

    expect(user.pmChat.lastBotMessage!.replyMarkup).toEqual({ inline_keyboard: [[{ text: 'A', callback_data: 'a' }]] })
  })

  it('editMessageText replaces or removes the keyboard', async () => {
    const { tg, user } = setup()
    const sent = await tg.api.sendMessage({
      chat_id: user.pmChat.id,
      text: 'a',
      reply_markup: { inline_keyboard: [[{ text: 'A', callback_data: 'a' }]] }
    })

    await tg.api.editMessageText({
      chat_id: user.pmChat.id,
      message_id: sent.message_id,
      text: 'b',
      reply_markup: { inline_keyboard: [[{ text: 'Z', callback_data: 'z' }]] }
    })

    expect(user.pmChat.lastBotMessage!.replyMarkup).toEqual({ inline_keyboard: [[{ text: 'Z', callback_data: 'z' }]] })

    await tg.api.editMessageText({ chat_id: user.pmChat.id, message_id: sent.message_id, text: 'c' })

    expect(user.pmChat.lastBotMessage!.replyMarkup).toBeUndefined()
  })

  it('editMessageCaption removes the keyboard when none is given', async () => {
    const { tg, user } = setup()
    const sent = await tg.api.sendPhoto({
      chat_id: user.pmChat.id,
      photo: 'AgACfile',
      caption: 'x',
      reply_markup: { inline_keyboard: [[{ text: 'A', callback_data: 'a' }]] }
    })

    await tg.api.editMessageCaption({ chat_id: user.pmChat.id, message_id: sent.message_id, caption: 'y' })

    expect(user.pmChat.lastBotMessage!.replyMarkup).toBeUndefined()
  })
})

describe('api errors', () => {
  async function failure (promise: Promise<unknown>) {
    const error = await promise.then(() => undefined, (e: unknown) => e)

    expect(error).toBeInstanceOf(ApiError)

    return error as ApiError
  }

  it('edit of a missing message is a 400', async () => {
    const { tg, user } = setup()
    const error = await failure(tg.api.editMessageText({ chat_id: user.pmChat.id, message_id: 999, text: 'x' }))

    expect(error.code).toBe(400)
    expect(error.message).toContain('message to edit not found')
  })

  it('forward and copy of a missing message are 400s', async () => {
    const { tg, user } = setup()
    const forward = await failure(tg.api.forwardMessage({
      chat_id: user.pmChat.id,
      from_chat_id: user.pmChat.id,
      message_id: 5
    }))
    const copy = await failure(tg.api.copyMessage({
      chat_id: user.pmChat.id,
      from_chat_id: user.pmChat.id,
      message_id: 5
    }))

    expect(forward.message).toContain('message to forward not found')
    expect(copy.message).toContain('message to copy not found')
  })

  it('inline edits resolve to true', async () => {
    const { tg } = setup()

    await expect(tg.api.editMessageText({ inline_message_id: 'abc', text: 'x' })).resolves.toBe(true)
    await expect(tg.api.editMessageReplyMarkup({ inline_message_id: 'abc' })).resolves.toBe(true)
  })

  it('deleteMessage of a missing message is a 400', async () => {
    const { tg, user } = setup()
    const error = await failure(tg.api.deleteMessage({ chat_id: user.pmChat.id, message_id: 999 }))

    expect(error.message).toContain('message to delete not found')
  })

  it('rejects empty and overlong text and a missing chat_id', async () => {
    const { tg, env, user } = setup()
    const empty = await failure(tg.api.sendMessage({ chat_id: user.pmChat.id, text: '' }))
    const long = await failure(tg.api.sendMessage({ chat_id: user.pmChat.id, text: 'x'.repeat(4097) }))
    const noChat = await failure(tg.api.sendMessage({ text: 'x' } as never))

    expect(empty.message).toContain('message text is empty')
    expect(long.message).toContain('message is too long')
    expect(noChat.message).toContain('chat_id is empty')
    expect(env.chats).toHaveLength(1)

    await expect(tg.api.sendMessage({ chat_id: user.pmChat.id, text: 'x'.repeat(4096) })).resolves.toBeDefined()
  })

  it('blocked users are enforced on media sends too', async () => {
    const { tg, user } = setup()

    user.block()

    const error = await failure(tg.api.sendPhoto({ chat_id: user.pmChat.id, photo: 'AgACfile' }))

    expect(error.code).toBe(403)
  })
})

describe('chats and senders', () => {
  it('auto-created negative ids are groups, not private chats', async () => {
    const { tg, env } = setup()

    await tg.api.sendMessage({ chat_id: -4242, text: 'g' })
    await tg.api.sendMessage({ chat_id: -1001234567890, text: 's' })

    expect(env.chats.find(c => c.id === -4242)!.type).toBe('group')
    expect(env.chats.find(c => c.id === -1001234567890)!.type).toBe('supergroup')
  })

  it('bot messages carry the bot as sender', async () => {
    const { tg, env, user } = setup()
    const sent = await tg.api.sendMessage({ chat_id: user.pmChat.id, text: 'hi' })

    expect(sent.from).toMatchObject({ id: env.bot.id, is_bot: true, username: env.bot.username })
    expect(user.pmChat.lastBotMessage).toBeDefined()
    expect(user.pmChat.lastUserMessage).toBeUndefined()
  })
})

describe('mutateWorld overrides', () => {
  it('adopt the override message_id', async () => {
    const { tg, env, user } = setup()

    env.onApi('sendMessage', {
      message_id: 777,
      date: 5,
      chat: { id: user.pmChat.id, type: 'private' },
      text: 'forced'
    }, { mutateWorld: true })

    const sent = await tg.api.sendMessage({ chat_id: user.pmChat.id, text: 'hi' })

    expect(sent.message_id).toBe(777)
    expect(user.pmChat.messages.map(m => m.message_id)).toEqual([777])

    await expect(tg.api.editMessageText({
      chat_id: user.pmChat.id,
      message_id: 777,
      text: 'edited'
    })).resolves.toBeDefined()
    expect(user.pmChat.lastBotMessage!.text).toBe('edited')
  })
})

describe('validation edge cases', () => {
  it('skips the length limit when parse_mode is set', async () => {
    const { tg, user } = setup()

    await expect(tg.api.sendMessage({
      chat_id: user.pmChat.id,
      text: '<b>' + 'a'.repeat(4090) + '</b>',
      parse_mode: 'HTML'
    })).resolves.toBeDefined()
    await expect(tg.api.sendPhoto({
      chat_id: user.pmChat.id,
      photo: 'AgACfile',
      caption: '<b>' + 'a'.repeat(1020) + '</b>',
      parse_mode: 'HTML'
    })).resolves.toBeDefined()
  })

  it('stringifies non-string text', async () => {
    const { tg, user } = setup()

    await tg.api.sendMessage({ chat_id: user.pmChat.id, text: 42 as never })

    expect(user.pmChat.lastBotMessage!.text).toBe('42')
  })

  it('checks every sendMediaGroup caption', async () => {
    const { tg, user } = setup()
    const error = await tg.api.sendMediaGroup({
      chat_id: user.pmChat.id,
      media: [
        { type: 'photo', media: 'AgACa' },
        { type: 'photo', media: 'AgACb', caption: 'x'.repeat(1025) }
      ]
    }).then(() => undefined, (e: unknown) => e)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).message).toContain('caption is too long')
  })

  it('records params for multipart uploads', async () => {
    const { tg, env, user } = setup()

    await tg.api.sendPhoto({
      chat_id: user.pmChat.id,
      photo: MediaSource.buffer(Buffer.from('png'), { filename: 'a.png' })
    })

    expect(env.lastApiCall('sendPhoto')!.params.chat_id).toBe(user.pmChat.id)
    expect(user.pmChat.lastBotMessage).toBeDefined()
  })

  it('mutateWorld override for a message the stub did not create is ignored safely', async () => {
    const { tg, env, user } = setup()

    env.onApi('getMe', { id: 1, message_id: 5 }, { mutateWorld: true })

    await expect(tg.api.getMe()).resolves.toBeDefined()
    expect(user.pmChat.messages).toHaveLength(0)
  })
})
