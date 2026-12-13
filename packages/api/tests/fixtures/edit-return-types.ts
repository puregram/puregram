import type { editMessageText, setGameScore, stopMessageLiveLocation } from '../../src/generated/methods'
import type { TelegramMessage } from '../../src/generated/types'

declare function expectType<T> (value: T): void

declare const editText: editMessageText
declare const stopLocation: stopMessageLiveLocation
declare const gameScore: setGameScore
declare const anyEdit: Parameters<editMessageText>[0]

expectType<Promise<true>>(editText({ inline_message_id: 'abc', text: 'x' }))
expectType<Promise<TelegramMessage>>(editText({ chat_id: 1, message_id: 2, text: 'x' }))
expectType<Promise<TelegramMessage | true>>(editText(anyEdit))
expectType<Promise<true>>(stopLocation({ inline_message_id: 'abc' }))
expectType<Promise<TelegramMessage>>(stopLocation({ chat_id: 1, message_id: 2 }))
expectType<Promise<true>>(gameScore({ user_id: 1, score: 2, inline_message_id: 'abc' }))
expectType<Promise<TelegramMessage>>(gameScore({ user_id: 1, score: 2, chat_id: 1, message_id: 2 }))
// @ts-expect-error
expectType<Promise<TelegramMessage>>(editText({ inline_message_id: 'abc', text: 'x' }))
