import { MemoryStorage, type KVStorage } from '@puregram/storage'
import { describe, expect, it, vi } from 'vitest'

import { flow } from '../../src'
import type { PersistedFlow } from '../../src/persistent/types'
import { feed, rawCallback, rawMessage } from '../helpers/feed'
import { makeTg } from '../helpers/make-tg'

async function boot (storage: KVStorage<PersistedFlow>) {
  const { tg, mock } = await makeTg(t => t.extend(flow({ storage })))
  const sent: Record<string, unknown>[] = []

  mock.expect('sendMessage', (params: Record<string, unknown>) => {
    sent.push(params)

    return { ok: true, result: { message_id: 1, date: 0, chat: { id: params.chat_id, type: 'private' }, text: params.text } }
  })

  tg.catch(() => {})
  await tg.start()

  return { tg, mock, sent }
}

function countingStorage (base: KVStorage<PersistedFlow>) {
  const calls = { get: 0, keys: 0 }
  const storage = {
    get: (key: string) => {
      calls.get++

      return base.get(key)
    },
    set: (key: string, value: PersistedFlow) => base.set(key, value),
    delete: (key: string) => base.delete(key),
    has: (key: string) => base.has(key),
    keys: () => {
      calls.keys++

      return base.keys()
    }
  } as unknown as KVStorage<PersistedFlow>

  return { storage, calls }
}

describe('persistent flows across restarts', () => {
  it('answers a pending prompt on a fresh Telegram instance over the same storage', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const first = await boot(storage)

    first.tg.flow.handle('ask', { onAnswer: vi.fn() })
    await first.tg.flow.prompt(100, 'name?', { id: 'ask', from: 7, payload: { step: 1 } })
    await first.tg.shutdown()
    await first.mock.stop()

    const second = await boot(storage)
    const onAnswer = vi.fn()

    second.tg.flow.handle('ask', { transform: m => m.text, onAnswer })
    await feed(second.tg, rawMessage(100, 7, 'alice'))

    expect(onAnswer).toHaveBeenCalledOnce()
    expect(onAnswer.mock.calls[0]![0]).toBe('alice')
    expect(onAnswer.mock.calls[0]![1].payload).toEqual({ step: 1 })
    expect(await storage.has('100:7:message')).toBe(false)

    await second.tg.shutdown()
    await second.mock.stop()
  })

  it('resolves a callback_query prompt from a real callback update through the full pipeline', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const { tg, mock } = await boot(storage)
    const onAnswer = vi.fn()

    tg.flow.handle('pick', { kind: 'callback_query', transform: q => q.data, onAnswer })
    await tg.flow.prompt(100, 'yes?', { id: 'pick', kind: 'callback_query', from: 7 })
    await feed(tg, rawCallback(100, 8, 'no'))

    expect(onAnswer).not.toHaveBeenCalled()

    await feed(tg, rawCallback(100, 7, 'yes'))

    expect(onAnswer).toHaveBeenCalledOnce()
    expect(onAnswer.mock.calls[0]![0]).toBe('yes')

    await tg.shutdown()
    await mock.stop()
  })
})

describe('simultaneous persistent prompts', () => {
  it('keeps prompts for different users and chats independent', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const { tg, mock } = await boot(storage)
    const answers: string[] = []

    tg.flow.handle('ask', {
      transform: m => `${m.chat?.id}:${m.from?.id}:${m.text}`,
      onAnswer: (value) => {
        answers.push(value)
      }
    })

    await Promise.all([
      tg.flow.prompt(100, 'q', { id: 'ask', from: 1 }),
      tg.flow.prompt(100, 'q', { id: 'ask', from: 2 }),
      tg.flow.prompt(200, 'q', { id: 'ask', from: 1 })
    ])

    await Promise.all([
      feed(tg, rawMessage(200, 1, 'c')),
      feed(tg, rawMessage(100, 2, 'b')),
      feed(tg, rawMessage(100, 1, 'a'))
    ])

    expect(answers.sort()).toEqual(['100:1:a', '100:2:b', '200:1:c'])
    expect([...await collect(storage.keys())]).toEqual([])

    await tg.shutdown()
    await mock.stop()
  })

  it('lets a second prompt for the same (chat, user, kind) replace the first', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const { tg, mock } = await boot(storage)
    const first = vi.fn()
    const second = vi.fn()

    tg.flow.handle('one', { onAnswer: first })
    tg.flow.handle('two', { onAnswer: second })

    await tg.flow.prompt(100, 'q', { id: 'one', from: 1 })
    await tg.flow.prompt(100, 'q', { id: 'two', from: 1 })
    await feed(tg, rawMessage(100, 1, 'x'))

    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledOnce()

    await tg.shutdown()
    await mock.stop()
  })
})

describe('throwing persistent callbacks', () => {
  it.each(['filter', 'validate', 'transform'] as const)('a throwing %s does not wedge the key or other users', async (which) => {
    const storage = new MemoryStorage<PersistedFlow>()
    const { tg, mock } = await boot(storage)
    const onAnswer = vi.fn()
    const errors: unknown[] = []
    let armed = true

    tg.flow.handle('ask', {
      [which]: () => {
        if (armed) {
          throw new Error('boom')
        }

        return which === 'transform' ? 'ok' : true
      },
      onAnswer
    })

    await tg.flow.prompt(100, 'q', { id: 'ask', from: 1 })
    await tg.flow.prompt(100, 'q', { id: 'ask', from: 2 })

    await feed(tg, rawMessage(100, 1, 'x')).catch((error: unknown) => errors.push(error))
    armed = false
    await feed(tg, rawMessage(100, 2, 'y'))

    expect(onAnswer).toHaveBeenCalledOnce()
    expect(errors).toHaveLength(1)

    await feed(tg, rawMessage(100, 1, 'z'))

    expect(onAnswer).toHaveBeenCalledOnce()

    await tg.flow.prompt(100, 'q', { id: 'ask', from: 1 })
    await feed(tg, rawMessage(100, 1, 'again'))

    expect(onAnswer).toHaveBeenCalledTimes(2)

    await tg.shutdown()
    await mock.stop()
  })
})

describe('routing isolation', () => {
  it('keeps one user apart across business connections and topics', async () => {
    const storage = new MemoryStorage<PersistedFlow>()
    const { tg, mock } = await boot(storage)
    const answered: string[] = []

    tg.flow.handle('biz', {
      kind: 'business_message',
      transform: m => m.text,
      onAnswer: (value) => {
        answered.push(`biz:${value as string}`)
      }
    })
    tg.flow.handle('topic', {
      transform: m => m.text,
      onAnswer: (value) => {
        answered.push(`topic:${value as string}`)
      }
    })

    await tg.flow.prompt(100, 'q', { id: 'biz', kind: 'business_message', from: 7, businessConnectionId: 'b1' })
    await tg.flow.prompt(100, 'q', { id: 'topic', from: 7, threadId: 5 })

    await feed(tg, rawMessage(100, 7, 'wrong-conn', { business_connection_id: 'b2' }, 'business_message'))
    await feed(tg, rawMessage(100, 7, 'wrong-topic', { is_topic_message: true, message_thread_id: 6 }))
    await feed(tg, rawMessage(100, 7, 'no-topic'))

    expect(answered).toEqual([])

    await feed(tg, rawMessage(100, 7, 'right-conn', { business_connection_id: 'b1' }, 'business_message'))
    await feed(tg, rawMessage(100, 7, 'right-topic', { is_topic_message: true, message_thread_id: 5 }))

    expect(answered).toEqual(['biz:right-conn', 'topic:right-topic'])

    await tg.shutdown()
    await mock.stop()
  })
})

describe('storage cost per update', () => {
  it('reads at most 8 keys for a plain private message and none for kinds without a chat', async () => {
    const base = new MemoryStorage<PersistedFlow>()
    const { storage, calls } = countingStorage(base)
    const { tg, mock } = await boot(storage)

    await feed(tg, rawMessage(100, 7, 'hi'))

    expect(calls).toEqual({ get: 2, keys: 0 })

    calls.get = 0
    await feed(tg, rawMessage(100, 7, 'hi', { is_topic_message: true, message_thread_id: 5, business_connection_id: 'b' }, 'business_message'))

    expect(calls.get).toBe(8)
    expect(calls.keys).toBe(0)

    await tg.shutdown()
    await mock.stop()
  })

  it('scans keys once for a tap on an inaccessible message and only when no direct record exists', async () => {
    const base = new MemoryStorage<PersistedFlow>()
    const { storage, calls } = countingStorage(base)
    const { tg, mock } = await boot(storage)

    await feed(tg, rawCallback(100, 7, 'd', { date: 0 }))

    expect(calls.keys).toBe(1)

    await tg.shutdown()
    await mock.stop()
  })
})

async function collect<T> (iterable: AsyncIterable<T>) {
  const out: T[] = []

  for await (const item of iterable) {
    out.push(item)
  }

  return out
}

