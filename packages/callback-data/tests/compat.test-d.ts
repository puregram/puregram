import type { CallbackQueryUpdate, TelegramInlineKeyboardButton } from '@puregram/api'
import { CallbackDataBuilder, callbackData, CallbackDataInvalid, CallbackDataTooLong, defineCallbackData, missing, present } from '@puregram/callback-data'
import type { Telegram } from 'puregram'

declare function use (...values: unknown[]): void
declare function expectType<T> (value: T): void
declare const tg: Telegram

const ban = defineCallbackData('ban').number('userId').string('reason', { optional: true }).boolean('silent')
const action = defineCallbackData('action').literal('kind', ['a', 'b', 'c'] as const)
const narrowed = action.with({ kind: ['a', 'b'] as const })
const viaPredicate = action.with({ kind: (kind: string) => kind !== 'c' })
const viaMissing = ban.with({ reason: missing })
const viaPresent = ban.with({ reason: present })
const viaBuilder = CallbackDataBuilder.create('legacy').string('x')

expectType<string>(ban.pack({ userId: 1, silent: true }))
expectType<string>(ban.slug)
expectType<boolean>(ban.validate('x'))
expectType<TelegramInlineKeyboardButton>(ban.button({ text: 'ban', userId: 1, silent: false }))
expectType<string>(ban.repack('x', { userId: 2 }))
expectType<number | undefined>(ban.unpack('x')?.userId)
expectType<string>(viaBuilder.pack({ x: 'y' }))
use(viaPredicate)
use(viaMissing)
use(viaPresent)

tg.extend(callbackData())

tg.onCallbackQuery(ban.filter, (query) => {
  expectType<CallbackQueryUpdate>(query)
  expectType<number>(query.payload.userId)
  expectType<boolean>(query.payload.silent)
  expectType<string | undefined>(query.payload.reason)
})

tg.onCallbackQuery(narrowed.filter, (query) => {
  expectType<'a' | 'b'>(query.payload.kind)
})

tg.onCallbackQuery(action.filter, (query) => {
  expectType<'a' | 'b' | 'c'>(query.payload.kind)
})

expectType<Error>(new CallbackDataInvalid('field', 'x'))
expectType<Error>(new CallbackDataTooLong('x', 65))
