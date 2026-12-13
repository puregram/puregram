import type { editMessageText, setGameScore, stopMessageLiveLocation } from '@puregram/api'
import { defineFilter } from '@puregram/api'
import {
  type CallbackQueryUpdate,
  type MessageUpdate,
  type Plugin,
  type StartPollingOptions,
  type TelegramMessage,
  type TelegramOptions,
  type WebhookOptions,
  ApiError,
  createPlugin,
  filters,
  InlineKeyboard,
  Keyboard,
  Telegram,
  TelegramError
} from 'puregram'

declare function use (...values: unknown[]): void
declare function expectType<T> (value: T): void
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
declare function assertEqual<A, B> (...ok: Equal<A, B> extends true ? [] : ['types differ']): void

const options: TelegramOptions = { token: 'x' }
const telegram = new Telegram(options)
const viaFactory = Telegram.fromToken('token', { apiHeaders: {} })

expectType<Promise<void>>(telegram.shutdown())
expectType<Promise<void>>(telegram.startPolling({} satisfies StartPollingOptions))
expectType<Promise<void>>(telegram.startPolling())
expectType<Promise<void>>(telegram.start())
expectType<Telegram>(viaFactory)

const webhookOptions: WebhookOptions = {}

use(telegram.webhookHandler(webhookOptions))

expectType<Promise<TelegramMessage>>(telegram.api.editMessageText({ chat_id: 1, message_id: 2, text: 'x' }))

const inlineId = 'abc' as string

expectType<Promise<TelegramMessage>>(telegram.api.editMessageText({ inline_message_id: inlineId, text: 'x' }))
expectType<Promise<TelegramMessage>>(telegram.api.editMessageText({ inline_message_id: 'abc', text: 'x' }))
expectType<Promise<TelegramMessage>>(telegram.api.editMessageCaption({ inline_message_id: 'abc', caption: 'x' }))
expectType<Promise<TelegramMessage>>(telegram.api.editMessageReplyMarkup({ inline_message_id: 'abc' }))
expectType<Promise<TelegramMessage>>(telegram.api.editMessageLiveLocation({ inline_message_id: 'abc', latitude: 1, longitude: 2 }))
expectType<Promise<TelegramMessage>>(telegram.api.stopMessageLiveLocation({ inline_message_id: 'abc' }))
expectType<Promise<TelegramMessage>>(telegram.api.setGameScore({ inline_message_id: 'abc', user_id: 1, score: 2 }))
expectType<Promise<TelegramMessage>>(telegram.api.setGameScore({ chat_id: 1, message_id: 2, user_id: 1, score: 2 }))
expectType<Promise<TelegramMessage>>(telegram.api.stopMessageLiveLocation({ chat_id: 1, message_id: 2 }))

assertEqual<ReturnType<Telegram['api']['editMessageText']>, Promise<TelegramMessage>>()
assertEqual<ReturnType<Telegram['api']['editMessageCaption']>, Promise<TelegramMessage>>()
assertEqual<ReturnType<Telegram['api']['editMessageMedia']>, Promise<TelegramMessage>>()
assertEqual<ReturnType<Telegram['api']['editMessageReplyMarkup']>, Promise<TelegramMessage>>()
assertEqual<ReturnType<Telegram['api']['editMessageLiveLocation']>, Promise<TelegramMessage>>()
assertEqual<ReturnType<Telegram['api']['setGameScore']>, Promise<TelegramMessage>>()
assertEqual<ReturnType<Telegram['api']['stopMessageLiveLocation']>, Promise<TelegramMessage>>()

const sent = await telegram.send(1, 'hi')

expectType<MessageUpdate>(sent)

telegram.onMessage((message) => {
  expectType<MessageUpdate>(message)
  expectType<number>(message.raw.message_id)
  expectType<Promise<MessageUpdate>>(message.send('x'))
  expectType<Promise<MessageUpdate>>(message.reply('x'))
  expectType<Promise<MessageUpdate>>(message.send('x', { parse_mode: 'HTML' }))
})

telegram.onCallbackQuery((query) => {
  expectType<CallbackQueryUpdate>(query)
  expectType<string>(query.raw.id)
})

telegram.onMessage(filters.hasText, (update) => {
  expectType<string>(update.text)
})

telegram.onMessage(filters.and(filters.hasText, filters.hasPhoto), (update) => {
  expectType<string>(update.text)
})

telegram.onMessage(filters.or(filters.hasText, filters.hasPhoto), (update) => {
  expectType<number>(update.raw.message_id)
})

telegram.onUpdate((update): update is MessageUpdate => update.kind === 'message', (update) => {
  expectType<MessageUpdate>(update)
})

telegram.onUpdate(update => update.kind === 'message', (update, next) => {
  expectType<() => Promise<void>>(next)
  use(update)
})

telegram.onUpdate(filters.hasText, (update) => {
  expectType<string>(update.text)
})

const custom = defineFilter<unknown, { custom: true }>('custom', () => true)

telegram.onMessage(custom, (update) => {
  expectType<true>(update.custom)
})

telegram.on('message', () => {})
telegram.command('start', (message) => {
  expectType<MessageUpdate>(message)
})
telegram.callbackQuery('x', (query) => {
  expectType<CallbackQueryUpdate>(query)
})

telegram.onMessage(async (message, next) => {
  await next()
  use(message)
})

telegram.useHook('onInit', async (_ctx, next) => next())
telegram.useHook('onShutdown', async (_ctx, next) => next())
telegram.useHook('onBeforeRequest', async (ctx, next) => {
  expectType<string>(ctx.method)

  return next()
})
telegram.useHook('onApiCall', (_ctx, next) => next())
telegram.useHook('onError', () => {})
telegram.useHook('onDispatchError', () => {})
telegram.use((_update, next) => next())

const plugin: Plugin<'compat', { enabled: boolean }> = createPlugin({
  name: 'compat',
  install: () => ({ enabled: true })
})

const extended = telegram.extend(plugin)

expectType<boolean>(extended.compat.enabled)

const one: Plugin<'one', { a: number }> = createPlugin({ name: 'one', install: () => ({ a: 1 }) })
const two: Plugin<'two', { b: string }> = createPlugin({ name: 'two', install: () => ({ b: 'x' }) })
const chained = telegram.extend(one).extend(two)

expectType<number>(chained.one.a)
expectType<string>(chained.two.b)

createPlugin({
  name: 'dep',
  dependsOn: ['compat'],
  install: tg => ({ ok: tg.has('compat') })
})

expectType<Error>(new TelegramError({ error_code: 400, description: 'x' }))
expectType<Error>(new ApiError({ ok: false, error_code: 400, description: 'x' }))

const inline = InlineKeyboard.keyboard([[InlineKeyboard.textButton({ text: 'a', payload: 'b' })]])
const reply = Keyboard.keyboard([[Keyboard.textButton('a')]])

use(inline)
use(reply)

declare const bareEdit: editMessageText
declare const bareScore: setGameScore
declare const bareStop: stopMessageLiveLocation

use(bareEdit)
use(bareScore)
use(bareStop)
