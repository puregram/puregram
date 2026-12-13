import type { CallbackQueryUpdate, MessageUpdate } from '@puregram/api'
import { isTtlStorage, LruMemoryStorage, MemoryStorage, session, ttl, type AnyUpdate as SessionUpdate, type KVStorage, type SessionContext, type SessionData, type SessionOptions, type StorageKeyDescriptor } from '@puregram/session'
import type { Telegram } from 'puregram'

declare module '@puregram/session' {
  interface SessionData {
    compatCounter: number
    compatProfile: { name: string }
  }
}

declare function use (...values: unknown[]): void
declare function expectType<T> (value: T): void
declare const tg: Telegram

const keyed: SessionOptions = {
  storage: new MemoryStorage() satisfies KVStorage<unknown>,
  getStorageKey: () => ({ chat: 1, user: 2 }) satisfies StorageKeyDescriptor,
  lazy: false
}

expectType<((update: SessionUpdate) => SessionData) | undefined>(keyed.initial)

const withSession = tg.extend(session(keyed))

use(new LruMemoryStorage({ max: 10 }))
use(isTtlStorage)
use(ttl)

withSession.onMessage((message: MessageUpdate) => {
  expectType<number>(message.session.compatCounter)
  expectType<string>(message.session.compatProfile.name)
  expectType<SessionContext>(message.session)
  message.session.compatCounter += 1
})

withSession.onCallbackQuery(async (query: CallbackQueryUpdate) => {
  expectType<number>(query.session.compatCounter)
  await query.session.$forceUpdate()
})

expectType<Promise<unknown>>(withSession.session.get('k'))
expectType<Promise<void>>(withSession.session.set('k', 1))
expectType<Promise<boolean>>(withSession.session.has('k'))
