import { CallbackQueryUpdate, MessageUpdate } from '@puregram/api'
import { MemoryStorage } from '@puregram/storage'
import { describe, expect, it, vi } from 'vitest'

import { flow } from '../src'
import { EXTRACTORS } from '../src/augment/extractors'
import { HandlerRegistry } from '../src/persistent/handlers'
import { createPersistentMiddleware } from '../src/persistent/middleware'
import { writeRecord } from '../src/persistent/persist'
import { buildKey, parseKey } from '../src/persistent/storage-keys'
import type { PersistedFlow } from '../src/persistent/types'

import { makeTg } from './helpers/make-tg'

interface Routing {
  thread?: number
  connection?: string
  from?: number
}

const message = ({ thread, connection, from = 2 }: Routing = {}) => new MessageUpdate({
  message_id: 1,
  date: 1,
  chat: { id: 1, type: 'supergroup' },
  from: { id: from, is_bot: false, first_name: 'a' },
  text: 'x',
  ...thread === undefined ? {} : { message_thread_id: thread, is_topic_message: true },
  ...connection === undefined ? {} : { business_connection_id: connection }
} as never, {} as never)

const rawOf = (update: MessageUpdate) => ({ kind: update.kind, raw: update.raw })

describe('extractor routing', () => {
  it('reads the topic only for topic messages', () => {
    expect(EXTRACTORS.message!(rawOf(message({ thread: 7 }))).thread).toBe(7)

    const reply = new MessageUpdate({
      message_id: 1, date: 1, chat: { id: 1, type: 'supergroup' }, message_thread_id: 9, text: 'x'
    } as never, {} as never)

    expect(EXTRACTORS.message!(rawOf(reply)).thread).toBeUndefined()
  })

  it('reads the business connection', () => {
    expect(EXTRACTORS.message!(rawOf(message({ connection: 'bc' }))).businessConnectionId).toBe('bc')
  })
})

describe('storage keys', () => {
  it('keeps the plain format without routing', () => {
    expect(buildKey(1, 2, 'message')).toBe('1:2:message')
  })

  it('round-trips thread and business connection', () => {
    const key = buildKey(1, undefined, 'message', { threadId: 7, businessConnectionId: 'a:b' })

    expect(parseKey(key)).toEqual({
      chatId: 1, fromId: undefined, kind: 'message', threadId: 7, businessConnectionId: 'a:b'
    })
  })
})

const setup = async () => {
  const storage = new MemoryStorage<PersistedFlow>()
  const { tg, mock } = await makeTg(t => t.extend(flow({ storage })))
  const sent: Record<string, unknown>[] = []

  mock.expect('sendMessage', (params: Record<string, unknown>) => {
    sent.push(params)

    return { ok: true, result: { message_id: 9, date: 0, chat: { id: params.chat_id, type: 'supergroup' }, text: params.text } }
  })

  await tg.start()

  const dispatch = (update: unknown) =>
    (tg as unknown as { dispatch: (u: unknown) => Promise<void> }).dispatch(update)

  return { tg, mock, storage, sent, dispatch }
}

const flowOf = (update: MessageUpdate) =>
  (update as unknown as { flow: { waitFor: (k: 'message') => Promise<unknown>, prompt: (t: string) => Promise<unknown> } }).flow

describe('in-memory scoping', () => {
  it.each([
    ['topic', { thread: 1 }, { thread: 2 }],
    ['business connection', { connection: 'A' }, { connection: 'B' }]
  ])('does not satisfy a waiter armed in one %s from another', async (_name, origin, other) => {
    const { mock, tg, dispatch } = await setup()
    const source = message(origin)

    await dispatch(source)

    let settled = false
    const pending = flowOf(source).waitFor('message').then(() => {
      settled = true
    })

    await dispatch(message(other))
    await Promise.resolve()
    expect(settled).toBe(false)

    await dispatch(message(origin))
    await pending
    expect(settled).toBe(true)

    tg.flow.cancelAll()
    await mock.stop()
  })

  it('sends update.flow.prompt into the same topic and business connection', async () => {
    const { mock, tg, sent, dispatch } = await setup()
    const source = message({ thread: 7, connection: 'bc' })

    await dispatch(source)

    const pending = flowOf(source).prompt('name?').catch(() => {})

    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ chat_id: 1, text: 'name?', message_thread_id: 7, business_connection_id: 'bc' })

    tg.flow.cancelAll()
    await pending
    await mock.stop()
  })

  it('sends a plain prompt without routing params outside topics', async () => {
    const { mock, tg, sent, dispatch } = await setup()
    const source = message()

    await dispatch(source)

    const pending = flowOf(source).prompt('name?').catch(() => {})

    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).not.toHaveProperty('message_thread_id')
    expect(sent[0]).not.toHaveProperty('business_connection_id')

    tg.flow.cancelAll()
    await pending
    await mock.stop()
  })
})

describe('persistent scoping', () => {
  const armed = async (options: { threadId?: number, businessConnectionId?: string }) => {
    const { tg, mock, storage, dispatch } = await setup()
    const onAnswer = vi.fn()

    tg.flow.handle('ask', { onAnswer })
    await tg.flow.waitFor('message', { id: 'ask', chatId: 1, fromId: 2, ...options })

    return { onAnswer, dispatch, storage, stop: () => mock.stop() }
  }

  it('keeps the plain key for unrouted records', async () => {
    const { storage, stop } = await armed({})

    expect(await storage.has('1:2:message')).toBe(true)
    await stop()
  })

  it('answers only inside the pinned topic', async () => {
    const { onAnswer, dispatch, storage, stop } = await armed({ threadId: 5 })

    await dispatch(message({ thread: 6 }))
    expect(onAnswer).not.toHaveBeenCalled()
    expect(await storage.has('1:2:message:t5')).toBe(true)

    await dispatch(message({ thread: 5 }))
    expect(onAnswer).toHaveBeenCalledTimes(1)
    await stop()
  })

  it('answers only on the pinned business connection', async () => {
    const { onAnswer, dispatch, stop } = await armed({ businessConnectionId: 'A' })

    await dispatch(message({ connection: 'B' }))
    expect(onAnswer).not.toHaveBeenCalled()

    await dispatch(message({ connection: 'A' }))
    expect(onAnswer).toHaveBeenCalledTimes(1)
    await stop()
  })

  it('lets an unrouted record answer from any topic', async () => {
    const { onAnswer, dispatch, stop } = await armed({})

    await dispatch(message({ thread: 6 }))
    expect(onAnswer).toHaveBeenCalledTimes(1)
    await stop()
  })

  it('sends persistent prompts into the topic they were opened in', async () => {
    const { tg, mock, sent, storage } = await setup()

    tg.flow.handle('ask', { onAnswer: () => {} })
    await tg.flow.prompt(1, 'q', { id: 'ask', from: 2, threadId: 5, businessConnectionId: 'bc' })

    expect(sent[0]).toMatchObject({ message_thread_id: 5, business_connection_id: 'bc' })
    expect(await storage.has('1:2:message:t5:bbc')).toBe(true)
    await mock.stop()
  })
})

describe('feedback routing', () => {
  it('sends persistent validate feedback into the topic', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const handlers = new HandlerRegistry()
    const send = vi.fn()

    handlers.register('h', { validate: () => 'nope', onAnswer: () => {} })
    await writeRecord(storage, { id: 'h', kind: 'message', chatId: 1, fromId: 2, payload: undefined, createdAt: 1 })

    const mw = createPersistentMiddleware({ storage, handlers, tg: { send } as never, defaultTtl: undefined })

    await mw(message({ thread: 3 }), async () => {})
    expect(send).toHaveBeenCalledWith(1, 'nope', { message_thread_id: 3 })
  })
})

const callback = ({ thread, connection, accessible = true }: { thread?: number, connection?: string, accessible?: boolean }) =>
  new CallbackQueryUpdate({
    id: 'q',
    chat_instance: 'c',
    from: { id: 2, is_bot: false, first_name: 'a' },
    data: 'd',
    message: {
      message_id: 1,
      date: accessible ? 1 : 0,
      chat: { id: 1, type: 'supergroup' },
      ...accessible && thread !== undefined ? { message_thread_id: thread, is_topic_message: true } : {},
      ...accessible && connection !== undefined ? { business_connection_id: connection } : {}
    }
  } as never, {} as never)

describe('callback_query routing', () => {
  it('reads topic and business connection from an accessible message', () => {
    expect(EXTRACTORS.callback_query!(rawOf(callback({ thread: 4, connection: 'bc' }) as never))).toMatchObject({
      thread: 4, businessConnectionId: 'bc'
    })
  })

  it('marks the topic unknown for an inaccessible message', () => {
    const scope = EXTRACTORS.callback_query!(rawOf(callback({ accessible: false }) as never))

    expect(scope.thread).toBeUndefined()
    expect(scope.threadUnknown).toBe(true)
  })

  it('arms update.flow.waitFor from a callback query and matches the reply in that topic', async () => {
    const { mock, tg, dispatch } = await setup()
    const source = callback({ thread: 4 })

    await dispatch(source)

    let settled = false
    const pending = (source as unknown as { flow: { waitFor: (k: 'message') => Promise<unknown> } })
      .flow.waitFor('message').then(() => {
        settled = true
      })

    await dispatch(message({ thread: 5 }))
    await Promise.resolve()
    expect(settled).toBe(false)

    await dispatch(message({ thread: 4 }))
    await pending
    expect(settled).toBe(true)

    tg.flow.cancelAll()
    await mock.stop()
  })

  it('matches a topic reply for a waiter armed from an inaccessible callback message', async () => {
    const { mock, tg, dispatch } = await setup()
    const source = callback({ accessible: false })

    await dispatch(source)

    const pending = (source as unknown as { flow: { waitFor: (k: 'message') => Promise<unknown> } }).flow.waitFor('message')

    await dispatch(message({ thread: 4 }))
    await pending

    tg.flow.cancelAll()
    await mock.stop()
  })

  it('finds a topic-pinned record from an inaccessible callback message', async () => {
    const { tg, mock, dispatch } = await setup()
    const onAnswer = vi.fn()

    tg.flow.handle('pick', { kind: 'callback_query', onAnswer })
    await tg.flow.waitFor('callback_query', { id: 'pick', chatId: 1, fromId: 2, threadId: 4 })

    await dispatch(callback({ accessible: false }))
    expect(onAnswer).toHaveBeenCalledTimes(1)
    await mock.stop()
  })

  it('finds a connection-pinned record from a business callback message', async () => {
    const { tg, mock, dispatch } = await setup()
    const onAnswer = vi.fn()

    tg.flow.handle('pick', { kind: 'callback_query', onAnswer })
    await tg.flow.waitFor('callback_query', { id: 'pick', chatId: 1, fromId: 2, businessConnectionId: 'bc' })

    await dispatch(callback({ connection: 'other' }))
    expect(onAnswer).not.toHaveBeenCalled()

    await dispatch(callback({ connection: 'bc' }))
    expect(onAnswer).toHaveBeenCalledTimes(1)
    await mock.stop()
  })
})

describe('persistent edge cases', () => {
  it('keeps a record with a missing handler across topics', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const mw = createPersistentMiddleware({ storage, handlers: new HandlerRegistry(), tg: { send: vi.fn() } as never, defaultTtl: undefined })
    const next = vi.fn()

    await writeRecord(storage, { id: 'ghost', kind: 'message', chatId: 1, fromId: 2, payload: undefined, createdAt: 1 })

    await expect(mw(message({ thread: 1 }), next)).rejects.toThrow()
    await mw(message({ thread: 2 }), next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(await storage.has('1:2:message')).toBe(true)
  })

  it('resolves an old-format key when the update carries routing', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const handlers = new HandlerRegistry()
    const onAnswer = vi.fn()

    handlers.register('h', { onAnswer })
    await storage.set('1:2:message', { id: 'h', kind: 'message', chatId: 1, fromId: 2, payload: undefined, createdAt: 1 })

    const mw = createPersistentMiddleware({ storage, handlers, tg: { send: vi.fn() } as never, defaultTtl: undefined })

    await mw(message({ thread: 3, connection: 'bc' }), async () => {})
    expect(onAnswer).toHaveBeenCalledTimes(1)
  })
})
