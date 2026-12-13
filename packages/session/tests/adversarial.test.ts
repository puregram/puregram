/* eslint-disable @typescript-eslint/require-await -- KVStorage contract is async */
import type { KVStorage } from '@puregram/storage'
import { MemoryStorage } from '@puregram/storage'
import { Telegram } from 'puregram'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { session } from '../src/session'
import { ttl } from '../src/ttl'
import type { SessionOptions } from '../src/types'

const bot = (id: number) => ({ id, is_bot: true as const, first_name: 'bot', username: `bot${id}` })

class WireStorage implements KVStorage<unknown> {
  readonly data = new Map<string, string>()
  readonly log: string[] = []
  inflight = 0
  maxInflight = 0
  beforeWrite?: (op: 'set' | 'delete', key: string) => Promise<void>
  failNext: Error[] = []

  async get (key: string) {
    const raw = this.data.get(key)

    return raw === undefined ? undefined : JSON.parse(raw) as unknown
  }

  async set (key: string, value: unknown) {
    const snapshot = JSON.stringify(value)

    await this.write('set', key, () => this.data.set(key, snapshot))
  }

  async delete (key: string) {
    await this.write('delete', key, () => this.data.delete(key))
  }

  async has (key: string) {
    return this.data.has(key)
  }

  json (key: string) {
    const raw = this.data.get(key)

    return raw === undefined ? undefined : JSON.parse(raw) as unknown
  }

  private async write (op: 'set' | 'delete', key: string, apply: () => void) {
    this.inflight++
    this.maxInflight = Math.max(this.maxInflight, this.inflight)
    this.log.push(`${op}:start`)

    try {
      await this.beforeWrite?.(op, key)

      const failure = this.failNext.shift()

      if (failure !== undefined) {
        throw failure
      }

      apply()
      this.log.push(`${op}:end`)
    } finally {
      this.inflight--
    }
  }
}

const makeApp = async (storage: KVStorage<unknown>, options: SessionOptions = {}, botId = 1) => {
  const tg = new Telegram({ token: 'TEST', bot: bot(botId), swallowDispatchErrors: true } as any)
    .extend(session({ storage, ...options }))

  await tg.start()
  tg.defineUpdate('adv')

  return tg
}

const on = (tg: Telegram, handler: (update: any) => Promise<void> | void) => {
  (tg as any).on('adv', handler)
}

const emit = (tg: Telegram, payload: Record<string, unknown>) => (tg as any).emit('adv', payload) as Promise<void>

describe('concurrent updates sharing a key', () => {
  const scripted = (tg: Telegram) => {
    const gates = new Map<string, { loaded: PromiseWithResolvers<void>, go: PromiseWithResolvers<void> }>()

    const gate = (name: string) => {
      const found = gates.get(name) ?? { loaded: Promise.withResolvers<void>(), go: Promise.withResolvers<void>() }

      gates.set(name, found)

      return found
    }

    on(tg, async (update) => {
      const s = await update.session as Record<string, unknown>
      const { name } = update as { name: string }

      gate(name).loaded.resolve()
      await gate(name).go.promise

      s[name] = true
    })

    return gate
  }

  it('last write wins on a serializing backend: the earlier update\'s field is lost', async () => {
    const storage = new WireStorage()
    const tg = await makeApp(storage)
    const gate = scripted(tg)

    const a = emit(tg, { from: { id: 1 }, name: 'a' })
    const b = emit(tg, { from: { id: 1 }, name: 'b' })

    await Promise.all([gate('a').loaded.promise, gate('b').loaded.promise])

    gate('a').go.resolve()
    await a
    expect(storage.json('user:1')).toEqual({ a: true })

    gate('b').go.resolve()
    await b
    expect(storage.json('user:1')).toEqual({ b: true })

    await tg.shutdown()
  })

  it('MemoryStorage hands out the stored object, so the same race merges by aliasing', async () => {
    const storage = new MemoryStorage()
    const tg = await makeApp(storage)
    const gate = scripted(tg)

    await storage.set('user:1', { seed: true })

    const a = emit(tg, { from: { id: 1 }, name: 'a' })
    const b = emit(tg, { from: { id: 1 }, name: 'b' })

    await Promise.all([gate('a').loaded.promise, gate('b').loaded.promise])
    gate('a').go.resolve()
    await a
    gate('b').go.resolve()
    await b

    expect(await storage.get('user:1')).toEqual({ seed: true, a: true, b: true })

    await tg.shutdown()
  })

  it('MemoryStorage keeps a mutation made by a handler that then throws; a serializing backend does not', async () => {
    const memory = new MemoryStorage()
    const wire = new WireStorage()

    for (const storage of [memory, wire]) {
      await storage.set('user:1', { n: 0 })

      const tg = await makeApp(storage)

      on(tg, async (update) => {
        const s = await update.session as { n: number }

        s.n = 1
        throw new Error('handler failed')
      })

      await emit(tg, { from: { id: 1 } })
      await tg.shutdown()
    }

    expect(await memory.get('user:1')).toEqual({ n: 1 })
    expect(wire.json('user:1')).toEqual({ n: 0 })
  })

  it('saves from one update never overlap even when other updates save the same key', async () => {
    const storage = new WireStorage()
    const tg = await makeApp(storage)
    const release = Promise.withResolvers<void>()

    storage.beforeWrite = async () => {
      await release.promise
    }

    on(tg, async (update) => {
      const s = await update.session as Record<string, unknown>

      s[update.name as string] = 1
      await Promise.all([s.$forceUpdate, s.$forceUpdate, s.$forceUpdate].map(fn => (fn as () => Promise<void>)()))
    })

    const updates = Promise.all([
      emit(tg, { from: { id: 1 }, name: 'a' }),
      emit(tg, { from: { id: 2 }, name: 'b' })
    ])

    release.resolve()
    await updates

    expect(storage.maxInflight).toBe(2)
    expect(storage.json('user:1')).toEqual({ a: 1 })
    expect(storage.json('user:2')).toEqual({ b: 1 })

    await tg.shutdown()
  })
})

describe('writes within one update', () => {
  it('serializes N concurrent $forceUpdate calls (one write in flight at a time)', async () => {
    const storage = new WireStorage()
    const tg = await makeApp(storage)
    const release = Promise.withResolvers<void>()

    storage.beforeWrite = async () => {
      await release.promise
    }

    on(tg, async (update) => {
      const s = await update.session as { n: number, $forceUpdate: () => Promise<void> }

      s.n = 1

      const pending = [s.$forceUpdate(), s.$forceUpdate(), s.$forceUpdate()]

      s.n = 2
      release.resolve()
      await Promise.all(pending)
    })

    await emit(tg, { from: { id: 1 } })

    expect(storage.maxInflight).toBe(1)
    expect(storage.json('user:1')).toEqual({ n: 2 })

    await tg.shutdown()
  })

  it('every $forceUpdate writes, but an unchanged session is not rewritten by the final flush', async () => {
    const storage = new WireStorage()
    const tg = await makeApp(storage)

    on(tg, async (update) => {
      const s = await update.session as { n: number, $forceUpdate: () => Promise<void> }

      s.n = 1
      await s.$forceUpdate()
      await s.$forceUpdate()
    })

    await emit(tg, { from: { id: 1 } })

    expect(storage.log).toEqual(['set:start', 'set:end', 'set:start', 'set:end'])

    await tg.shutdown()
  })

  it('a failed $forceUpdate rejects, keeps the change dirty, and the final flush retries it', async () => {
    const storage = new WireStorage()
    const tg = await makeApp(storage)
    const outcomes: string[] = []

    storage.failNext.push(new Error('write failed'))

    on(tg, async (update) => {
      const s = await update.session as { n: number, $forceUpdate: () => Promise<void> }

      s.n = 1
      outcomes.push(await s.$forceUpdate().then(() => 'saved', (error: Error) => error.message))
    })

    await emit(tg, { from: { id: 1 } })

    expect(outcomes).toEqual(['write failed'])
    expect(storage.json('user:1')).toEqual({ n: 1 })

    await tg.shutdown()
  })

  it('a failing final flush leaves the stored value intact and the next update recovers', async () => {
    const storage = new WireStorage()
    const tg = await makeApp(storage)

    await storage.set('user:1', { n: 0 })
    storage.failNext.push(new Error('disk full'))

    on(tg, async (update) => {
      const s = await update.session as { n: number }

      s.n++
    })

    await emit(tg, { from: { id: 1 } })
    expect(storage.json('user:1')).toEqual({ n: 0 })

    await emit(tg, { from: { id: 1 } })
    expect(storage.json('user:1')).toEqual({ n: 1 })

    await tg.shutdown()
  })

  it('a change made while a delete is in flight is written after it', async () => {
    const storage = new WireStorage()
    const tg = await makeApp(storage)
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()

    await storage.set('user:1', { a: 1 })
    storage.log.length = 0

    storage.beforeWrite = async (op) => {
      if (op === 'delete') {
        started.resolve()
        await release.promise
      }
    }

    on(tg, async (update) => {
      const s = await update.session as Record<string, unknown>

      delete s.a

      const deleting = (s.$forceUpdate as () => Promise<void>)()

      await started.promise
      s.b = 1
      release.resolve()
      await deleting
    })

    await emit(tg, { from: { id: 1 } })

    expect(storage.log).toEqual(['delete:start', 'delete:end', 'set:start', 'set:end'])
    expect(storage.json('user:1')).toEqual({ b: 1 })

    await tg.shutdown()
  })

  it('a stalled save does not let a second update on another key overtake bookkeeping', async () => {
    const storage = new WireStorage()
    const tg = await makeApp(storage)
    const stalled = Promise.withResolvers<void>()

    storage.beforeWrite = async (_op, key) => {
      if (key === 'user:1') {
        await stalled.promise
      }
    }

    on(tg, async (update) => {
      (await update.session as { n: number }).n = 1
    })

    const slow = emit(tg, { from: { id: 1 } })

    await emit(tg, { from: { id: 2 } })
    expect(storage.json('user:2')).toEqual({ n: 1 })
    expect(storage.json('user:1')).toBeUndefined()

    stalled.resolve()
    await slow
    expect(storage.json('user:1')).toEqual({ n: 1 })

    await tg.shutdown()
  })
})

describe('field ttl with a controlled clock', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const bump = (tg: Telegram, fn: (s: any, update: any) => void | Promise<void>) => on(tg, async (update) => {
    await fn(await update.session, update)
  })

  it('a field is alive at ttl-1 and gone at exactly ttl, across updates', async () => {
    const storage = new WireStorage()
    const tg = await makeApp(storage)
    const seen: unknown[] = []

    bump(tg, (s, update) => {
      if (update.step === 'write') {
        s.flash = ttl('hi', 1_000)
      } else {
        seen.push(s.flash)
      }
    })

    await emit(tg, { from: { id: 1 }, step: 'write' })
    vi.setSystemTime(1_000_999)
    await emit(tg, { from: { id: 1 }, step: 'read' })
    vi.setSystemTime(1_001_000)
    await emit(tg, { from: { id: 1 }, step: 'read' })

    expect(seen).toEqual(['hi', undefined])
    expect(storage.json('user:1')).toBeUndefined()

    await tg.shutdown()
  })

  it('a field that expires between load and save is dropped from the saved value', async () => {
    const storage = new WireStorage()
    const tg = await makeApp(storage)

    await storage.set('user:1', ['@puregram/session', 1, { keep: 1, tmp: 2 }, [['["tmp"]', { t: 500, at: 1_000_000 }]]])

    bump(tg, (s) => {
      s.touched = true
      vi.setSystemTime(1_000_600)
    })

    await emit(tg, { from: { id: 1 } })

    expect(storage.json('user:1')).toEqual({ keep: 1, touched: true })

    await tg.shutdown()
  })

  it('a session whose only fields expired is deleted from storage', async () => {
    const storage = new WireStorage()
    const tg = await makeApp(storage)

    bump(tg, (s, update) => {
      if (update.step === 'write') {
        s.only = ttl(1, 100)
      }
    })

    await emit(tg, { from: { id: 1 }, step: 'write' })
    expect(storage.data.has('user:1')).toBe(true)

    vi.setSystemTime(1_000_100)
    await emit(tg, { from: { id: 1 }, step: 'noop' })

    expect(storage.data.has('user:1')).toBe(false)

    await tg.shutdown()
  })

  it('reassigning a ttl field with a plain value renews its deadline', async () => {
    const storage = new WireStorage()
    const tg = await makeApp(storage)
    const seen: unknown[] = []

    bump(tg, (s, update) => {
      if (update.step === 'write') {
        s.f = ttl(1, 1_000)
      } else if (update.step === 'renew') {
        s.f = 2
      } else {
        seen.push(s.f)
      }
    })

    await emit(tg, { from: { id: 1 }, step: 'write' })
    vi.setSystemTime(1_000_900)
    await emit(tg, { from: { id: 1 }, step: 'renew' })
    vi.setSystemTime(1_001_800)
    await emit(tg, { from: { id: 1 }, step: 'read' })
    vi.setSystemTime(1_001_900)
    await emit(tg, { from: { id: 1 }, step: 'read' })

    expect(seen).toEqual([2, undefined])

    await tg.shutdown()
  })

  it('a restarted bot over the same storage continues the original deadlines', async () => {
    const storage = new WireStorage()
    const first = await makeApp(storage)

    bump(first, (s) => {
      s.visits = 1
      s.flash = ttl('hi', 1_000)
    })
    await emit(first, { from: { id: 1 } })
    await first.shutdown()

    vi.setSystemTime(1_000_500)

    const seen: unknown[] = []
    const second = await makeApp(storage)

    bump(second, (s) => {
      seen.push([s.visits, s.flash])
      s.visits++
    })
    await emit(second, { from: { id: 1 } })
    vi.setSystemTime(1_001_000)
    await emit(second, { from: { id: 1 } })
    await second.shutdown()

    expect(seen).toEqual([[1, 'hi'], [2, undefined]])
  })
})

describe('storage keys', () => {
  const run = async (storage: KVStorage<unknown>, updates: Record<string, unknown>[], options: SessionOptions = {}, botId = 1) => {
    const tg = await makeApp(storage, options, botId)

    on(tg, async (update) => {
      const s = await update.session as { hits?: number }

      s.hits = (s.hits ?? 0) + 1
    })

    for (const update of updates) {
      await emit(tg, update)
    }

    await tg.shutdown()
  }

  const keys = (storage: WireStorage) => [...storage.data.keys()].sort()

  it('anonymous group admins all share one record, apart from the real user', async () => {
    const storage = new WireStorage()
    const anonymous = { id: 1087968824 }

    await run(storage, [
      { from: anonymous, senderChat: { id: -100 }, chat: { id: -100 } },
      { from: anonymous, senderChat: { id: -100 }, chat: { id: -100 } },
      { from: { id: 7 }, chat: { id: -100 } }
    ])

    expect(keys(storage)).toEqual(['user:1087968824:chat:-100', 'user:7:chat:-100'])
    expect(storage.json('user:1087968824:chat:-100')).toEqual({ hits: 2 })
  })

  it('forum topics share one record because message_thread_id is not part of the default key', async () => {
    const storage = new WireStorage()

    await run(storage, [
      { from: { id: 7 }, chat: { id: -100 }, messageThreadId: 1 },
      { from: { id: 7 }, chat: { id: -100 }, messageThreadId: 2 }
    ])

    expect(keys(storage)).toEqual(['user:7:chat:-100'])
    expect(storage.json('user:7:chat:-100')).toEqual({ hits: 2 })
  })

  it('a thread descriptor splits topics', async () => {
    const storage = new WireStorage()

    await run(storage, [
      { from: { id: 7 }, chat: { id: -100 }, messageThreadId: 1 },
      { from: { id: 7 }, chat: { id: -100 }, messageThreadId: 2 }
    ], { getStorageKey: (u: any) => ({ user: u.from.id, chat: u.chat.id, thread: u.messageThreadId }) })

    expect(keys(storage)).toEqual(['user:7:chat:-100:thread:1', 'user:7:chat:-100:thread:2'])
  })

  it('two bots on one storage collide in a private chat unless the key carries the bot', async () => {
    const shared = new WireStorage()

    await run(shared, [{ from: { id: 5 }, chat: { id: 5 } }], {}, 1)
    await run(shared, [{ from: { id: 5 }, chat: { id: 5 } }], {}, 2)

    expect(shared.json('user:5:chat:5')).toEqual({ hits: 2 })

    const separated = new WireStorage()
    const scoped = (id: number) => ({
      getStorageKey: (u: any) => ({ user: u.from.id, chat: u.chat.id, key: `bot${id}` })
    })

    await run(separated, [{ from: { id: 5 }, chat: { id: 5 } }], scoped(1), 1)
    await run(separated, [{ from: { id: 5 }, chat: { id: 5 } }], scoped(2), 2)

    expect(keys(separated)).toEqual(['user:5:chat:5:key:bot1', 'user:5:chat:5:key:bot2'])
  })

  it('a business update neither reads nor rewrites the pre-existing per-user record', async () => {
    const storage = new WireStorage()

    await storage.set('user:5:chat:5', { hits: 10 })
    await run(storage, [{ from: { id: 5 }, chat: { id: 5 }, businessConnectionId: 'A' }])

    expect(storage.json('user:5:chat:5')).toEqual({ hits: 10 })
    expect(storage.json('business:A:chat:5')).toEqual({ hits: 1 })
  })

  it('owner and customer of one business connection lose updates to each other under concurrency', async () => {
    const storage = new WireStorage()
    const tg = await makeApp(storage)
    const loaded = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const go = Promise.withResolvers<void>()

    on(tg, async (update) => {
      const s = await update.session as { hits?: number }
      const slot = update.from.id === 5 ? 0 : 1

      loaded[slot]!.resolve()
      await go.promise
      s.hits = (s.hits ?? 0) + 1
    })

    const customer = emit(tg, { from: { id: 5 }, chat: { id: 5 }, businessConnectionId: 'A' })
    const owner = emit(tg, { from: { id: 99 }, chat: { id: 5 }, businessConnectionId: 'A' })

    await Promise.all(loaded.map(l => l.promise))
    go.resolve()
    await Promise.all([customer, owner])

    expect(storage.json('business:A:chat:5')).toEqual({ hits: 1 })

    await tg.shutdown()
  })
})
