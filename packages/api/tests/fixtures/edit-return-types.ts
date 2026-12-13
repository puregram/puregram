import type { editMessageText, EditMessageTextParams, setGameScore, stopMessageLiveLocation } from '../../src/generated/methods'
import type { TelegramMessage } from '../../src/generated/types'
import type { TelegramLike } from '../../src/telegram-like'

declare function expectType<T> (value: T): void

declare const editText: editMessageText
declare const stopLocation: stopMessageLiveLocation
declare const gameScore: setGameScore
declare const wide: EditMessageTextParams
declare const api: TelegramLike['api']

expectType<Promise<true>>(editText({ inline_message_id: 'abc', text: 'x' }))
expectType<Promise<TelegramMessage>>(editText({ chat_id: 1, message_id: 2, text: 'x' }))
expectType<Promise<TelegramMessage>>(editText(wide))
expectType<Promise<true>>(stopLocation({ inline_message_id: 'abc' }))
expectType<Promise<TelegramMessage>>(stopLocation({ chat_id: 1, message_id: 2 }))
expectType<Promise<true>>(gameScore({ user_id: 1, score: 2, inline_message_id: 'abc' }))
expectType<Promise<TelegramMessage>>(gameScore({ user_id: 1, score: 2, chat_id: 1, message_id: 2 }))
// @ts-expect-error inline target resolves true
expectType<Promise<TelegramMessage>>(editText({ inline_message_id: 'abc', text: 'x' }))

const edited = await api.editMessageText({ chat_id: 1, message_id: 2, text: 'x' })

expectType<number>(edited.message_id)
expectType<Promise<TelegramMessage>>(api.editMessageText(wide))
