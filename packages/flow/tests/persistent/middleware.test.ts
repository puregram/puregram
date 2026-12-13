import { MemoryStorage } from '@puregram/storage'
import type { Telegram } from 'puregram'
import { describe, expect, it, vi } from 'vitest'

import { HandlerRegistry } from '../../src/persistent/handlers'
import { createPersistentMiddleware } from '../../src/persistent/middleware'
import { writeRecord } from '../../src/persistent/persist'
import type { PersistedFlow } from '../../src/persistent/types'

const fakeTg = (send = vi.fn(() => Promise.resolve({}))) =>
  ({ send } as unknown as Telegram)

describe('createPersistentMiddleware', () => {
  it('matches a persisted record, calls onAnswer, deletes the record, consumes the update', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const handlers = new HandlerRegistry()
    const onAnswer = vi.fn()

    handlers.register('register:name', { onAnswer })

    await writeRecord(storage, {
      id: 'register:name',
      kind: 'message',
      chatId: 100,
      fromId: 9,
      payload: undefined,
      createdAt: Date.now()
    })

    const mw = createPersistentMiddleware({
      storage,
      handlers,
      tg: fakeTg(),
      defaultTtl: undefined
    })
    const next = vi.fn(() => Promise.resolve())
    const update = { kind: 'message', chat: { id: 100 }, from: { id: 9 }, text: 'alice' } as any

    await mw(update, next)

    expect(onAnswer).toHaveBeenCalledOnce()
    expect(await storage.has('100:9:message')).toBe(false)
    expect(next).not.toHaveBeenCalled()
  })

  it('passes through when no record exists for the (chat, user, kind) triple', async () => {
    const mw = createPersistentMiddleware({
      storage: new MemoryStorage<PersistedFlow>(),
      handlers: new HandlerRegistry(),
      tg: fakeTg(),
      defaultTtl: undefined
    })
    const next = vi.fn(() => Promise.resolve())

    await mw({ kind: 'message', chat: { id: 1 }, from: { id: 2 } } as any, next)

    expect(next).toHaveBeenCalledOnce()
  })

  it('falls back to fromId=undefined record when the keyed-by-fromId record is absent', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const handlers = new HandlerRegistry()
    const onAnswer = vi.fn()

    handlers.register('open:any', { onAnswer })

    await writeRecord(storage, {
      id: 'open:any',
      kind: 'message',
      chatId: 100,
      fromId: undefined,
      payload: undefined,
      createdAt: Date.now()
    })

    const mw = createPersistentMiddleware({
      storage,
      handlers,
      tg: fakeTg(),
      defaultTtl: undefined
    })
    const next = vi.fn(() => Promise.resolve())

    await mw({ kind: 'message', chat: { id: 100 }, from: { id: 7 } } as any, next)

    expect(onAnswer).toHaveBeenCalledOnce()
  })

  it('throws FlowHandlerMissing when a record matches but no handler is registered', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const handlers = new HandlerRegistry()

    await writeRecord(storage, {
      id: 'unknown',
      kind: 'message',
      chatId: 100,
      fromId: undefined,
      payload: undefined,
      createdAt: Date.now()
    })

    const mw = createPersistentMiddleware({
      storage,
      handlers,
      tg: fakeTg(),
      defaultTtl: undefined
    })

    await expect(mw({ kind: 'message', chat: { id: 100 } } as any, () => Promise.resolve())).rejects.toMatchObject({
      name: 'FlowHandlerMissing',
      id: 'unknown'
    })

    // record kept so a later boot with the handler can resume
    expect(await storage.has('100:*:message')).toBe(true)
  })

  it('on validate-string feedback, sends the feedback, bumps attempts, keeps the record', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const handlers = new HandlerRegistry()

    handlers.register('age', {
      validate: () => 'must be a number',
      onAnswer: () => {}
    })

    await writeRecord(storage, {
      id: 'age',
      kind: 'message',
      chatId: 100,
      fromId: 9,
      payload: undefined,
      createdAt: Date.now()
    })

    const send = vi.fn(() => Promise.resolve({}))
    const mw = createPersistentMiddleware({
      storage,
      handlers,
      tg: fakeTg(send),
      defaultTtl: undefined
    })

    await mw(
      { kind: 'message', chat: { id: 100 }, from: { id: 9 }, text: 'oops' } as any,
      () => Promise.resolve()
    )

    expect(send).toHaveBeenCalledWith(100, 'must be a number')
    expect((await storage.get('100:9:message'))!.attempts).toBe(1)
  })

  it('expired record fires onTimeout (if registered), deletes the record, and propagates next', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const handlers = new HandlerRegistry()
    const onTimeout = vi.fn()

    handlers.register('age', { onAnswer: () => {}, onTimeout })

    await writeRecord(storage, {
      id: 'age',
      kind: 'message',
      chatId: 100,
      fromId: 9,
      payload: undefined,
      createdAt: 0,
      expiresAt: 1000
    })

    const mw = createPersistentMiddleware({
      storage,
      handlers,
      tg: fakeTg(),
      defaultTtl: undefined,
      now: () => 5000
    })
    const next = vi.fn(() => Promise.resolve())

    await mw({ kind: 'message', chat: { id: 100 }, from: { id: 9 }, text: 'late' } as any, next)

    expect(onTimeout).toHaveBeenCalledOnce()
    expect(await storage.has('100:9:message')).toBe(false)
    expect(next).toHaveBeenCalledOnce()
  })
})

describe('createPersistentMiddleware record lookup', () => {
  const routed = { kind: 'message', raw: { chat: { id: 100 }, from: { id: 9 }, is_topic_message: true, message_thread_id: 7, business_connection_id: 'bc' } } as any

  it('issues every candidate read at once on a miss', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const get = storage.get.bind(storage)
    let inFlight = 0
    let peak = 0

    storage.get = async (key) => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise(resolve => setTimeout(resolve, 5))
      inFlight--

      return get(key)
    }

    const mw = createPersistentMiddleware({ storage, handlers: new HandlerRegistry(), tg: fakeTg(), defaultTtl: undefined })
    const next = vi.fn(() => Promise.resolve())

    await mw(routed, next)

    expect(peak).toBe(8)
    expect(next).toHaveBeenCalledOnce()
  })

  it('prefers the most specific record over a broader one', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const handlers = new HandlerRegistry()
    const specific = vi.fn()
    const broad = vi.fn()

    handlers.register('specific', { onAnswer: specific })
    handlers.register('broad', { onAnswer: broad })

    await writeRecord(storage, { id: 'broad', kind: 'message', chatId: 100, fromId: undefined, payload: undefined, createdAt: 0 })
    await writeRecord(storage, { id: 'specific', kind: 'message', chatId: 100, fromId: 9, threadId: 7, businessConnectionId: 'bc', payload: undefined, createdAt: 0 })

    const mw = createPersistentMiddleware({ storage, handlers, tg: fakeTg(), defaultTtl: undefined })

    await mw(routed, vi.fn(() => Promise.resolve()))

    expect(specific).toHaveBeenCalledOnce()
    expect(broad).not.toHaveBeenCalled()
  })

  it('ignores a failing read that comes after the hit', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const handlers = new HandlerRegistry()
    const onAnswer = vi.fn()

    handlers.register('hit', { onAnswer })
    await writeRecord(storage, { id: 'hit', kind: 'message', chatId: 100, fromId: 9, threadId: 7, businessConnectionId: 'bc', payload: undefined, createdAt: 0 })

    const get = storage.get.bind(storage)

    storage.get = key => key === '100:*:message' ? Promise.reject(new Error('down')) : get(key)

    const mw = createPersistentMiddleware({ storage, handlers, tg: fakeTg(), defaultTtl: undefined })

    await mw(routed, vi.fn(() => Promise.resolve()))

    expect(onAnswer).toHaveBeenCalledOnce()
  })
})
