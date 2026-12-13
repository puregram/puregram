import { CallbackQueryUpdate, MessageUpdate } from '@puregram/api'
import { MemoryStorage, type KVStorage } from '@puregram/storage'
import { describe, expect, it, vi } from 'vitest'

import { FlowHandlerMissing } from '../../src/errors'
import { HandlerRegistry } from '../../src/persistent/handlers'
import { createPersistentMiddleware } from '../../src/persistent/middleware'
import { writeRecord } from '../../src/persistent/persist'
import type { PersistedFlow } from '../../src/persistent/types'

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

function slowStorage () {
  const base = new MemoryStorage<PersistedFlow>()
  const storage = {
    get: async (key: string) => {
      await sleep(5)

      return base.get(key)
    },
    set: (key: string, value: PersistedFlow) => base.set(key, value),
    delete: async (key: string) => {
      await sleep(5)

      return base.delete(key)
    },
    has: (key: string) => base.has(key),
    keys: () => base.keys()
  } as unknown as KVStorage<PersistedFlow>

  return { storage, base }
}

const record = (over: Partial<PersistedFlow> = {}) => ({
  id: 'h',
  kind: 'message',
  chatId: 1,
  fromId: 2,
  payload: undefined,
  createdAt: Date.now(),
  ...over
} as PersistedFlow)

const throwBoom = () => {
  throw new Error('boom')
}

const tgStub = { send: vi.fn() } as never

const message = (text = 'hi') => new MessageUpdate({
  message_id: 1,
  date: 1,
  chat: { id: 1, type: 'private' },
  from: { id: 2, is_bot: false, first_name: 'a' },
  text
}, {} as never)

describe('persistent claim', () => {
  it('resolves a callback_query prompt from a real wrapped update', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const handlers = new HandlerRegistry()
    const onAnswer = vi.fn()

    handlers.register('pick', { kind: 'callback_query', onAnswer })
    await writeRecord(storage, record({ id: 'pick', kind: 'callback_query', chatId: 100, fromId: 7 }))

    const mw = createPersistentMiddleware({ storage, handlers, tg: tgStub, defaultTtl: undefined })
    const next = vi.fn()
    const query = new CallbackQueryUpdate({
      id: 'c',
      chat_instance: 'x',
      from: { id: 7, is_bot: false, first_name: 'a' },
      data: 'yes',
      message: { message_id: 5, date: 1, chat: { id: 100, type: 'private' }, text: 'q' }
    }, {} as never)

    await mw(query, next)

    expect(onAnswer).toHaveBeenCalledTimes(1)
    expect(next).not.toHaveBeenCalled()
    expect(await storage.has('100:7:callback_query')).toBe(false)
  })

  it('lets only one of two concurrent updates answer a record', async () => {
    const { storage } = slowStorage()
    const handlers = new HandlerRegistry()
    const onAnswer = vi.fn()
    const next = vi.fn()

    handlers.register('h', { onAnswer })
    await writeRecord(storage, record())

    const mw = createPersistentMiddleware({ storage, handlers, tg: tgStub, defaultTtl: undefined })

    await Promise.all([mw(message('a'), next), mw(message('b'), next)])

    expect(onAnswer).toHaveBeenCalledTimes(1)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('does not leak lock state between updates', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const handlers = new HandlerRegistry()

    handlers.register('h', { onAnswer: () => {} })

    const mw = createPersistentMiddleware({ storage, handlers, tg: tgStub, defaultTtl: undefined })

    await mw(message(), async () => {})
    await mw(message(), async () => {})
  })

  it.each([
    ['validate', { validate: throwBoom }],
    ['transform', { transform: throwBoom }],
    ['filter', { filter: throwBoom }]
  ])('deletes the record and rethrows when %s throws', async (_name, config) => {
    const storage = new MemoryStorage<PersistedFlow>()
    const handlers = new HandlerRegistry()

    handlers.register('h', { ...config, onAnswer: () => {} })
    await writeRecord(storage, record())

    const mw = createPersistentMiddleware({ storage, handlers, tg: tgStub, defaultTtl: undefined })
    const next = vi.fn()

    await expect(mw(message(), next)).rejects.toThrow('boom')
    expect(await storage.has('1:2:message')).toBe(false)

    await mw(message(), next)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('throws FlowHandlerMissing once per id, then falls through and keeps the record', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const handlers = new HandlerRegistry()

    await writeRecord(storage, record({ id: 'ghost' }))

    const mw = createPersistentMiddleware({ storage, handlers, tg: tgStub, defaultTtl: undefined })
    const next = vi.fn()

    await expect(mw(message(), next)).rejects.toBeInstanceOf(FlowHandlerMissing)
    await mw(message(), next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(await storage.has('1:2:message')).toBe(true)
  })
})
