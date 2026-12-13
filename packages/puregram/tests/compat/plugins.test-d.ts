import type { CallbackQueryUpdate, MessageUpdate, TelegramMessage } from '@puregram/api'
import { parseFileId } from '@puregram/file-id'
import { flow, type FlowExtension, type FlowOptions, type PersistedFlow } from '@puregram/flow'
import { InlineMessageId, parseInlineMessageId } from '@puregram/inline-message-id'
import { bold, format, html, italic, link, markup, md } from '@puregram/markup'
import { mediaCacher } from '@puregram/media-cacher'
import { rateLimit, rateLimitFilter, rateLimitMiddleware, type RateLimitOptions } from '@puregram/rate-limit'
import { enhanceStorage, LruMemoryStorage, MemoryStorage, type KVStorage } from '@puregram/storage'
import { stream, type StreamExtension } from '@puregram/stream'
import { createTestEnv, type TestEnv } from '@puregram/test'
import { throttler, ThrottlerDroppedError, type ThrottlerOptions } from '@puregram/throttler'
import { parseCommand, parseDeepLink, deepLink } from '@puregram/utils'
import { widgets, defineWidget } from '@puregram/widgets'
import type { Telegram } from 'puregram'

declare function use (...values: unknown[]): void
declare function expectType<T> (value: T): void
declare const tg: Telegram

const storage: KVStorage<unknown> = new MemoryStorage()
const wrapped = enhanceStorage<number>(new MemoryStorage(), { millisecondPrecision: true })
const lru = new LruMemoryStorage<number>({ max: 2 })

expectType<Promise<number | undefined>>(wrapped.get('k'))
use(storage)
use(lru)

const flowOptions: FlowOptions = { mediaGroupWindow: 500, defaultTtl: 1000, storage: new MemoryStorage<PersistedFlow>() }
const rateOptions: RateLimitOptions = { getStorageKey: () => 'key' }
const throttlerOptions: ThrottlerOptions = { globalPerSec: 20, mode: 'queue' }

const app = tg
  .extend(markup())
  .extend(flow(flowOptions))
  .extend(rateLimit(rateOptions))
  .extend(throttler(throttlerOptions))
  .extend(stream())
  .extend(mediaCacher())

expectType<FlowExtension>(app.flow)
expectType<StreamExtension>(app.stream)
expectType<number>(app.throttler.pending)

rateLimitFilter(app, { limit: 1, window: 60 })
rateLimitMiddleware(app, { limit: 1, window: 60 })

app.onMessage(async (message: MessageUpdate) => {
  const answer = await app.flow.prompt(message.chat.id, 'name?')

  expectType<MessageUpdate | null>(answer)

  const reply = await app.flow.waitFor('message', { timeout: 1000, filter: m => m.text !== undefined })

  expectType<MessageUpdate | null>(reply)
  expectType<CallbackQueryUpdate | null>(await app.flow.waitForCallbackQuery())
  expectType<MessageUpdate | null>(await app.flow.waitForCommand('cancel'))

  await message.send(format`${bold('a')} ${italic('b')} ${link('c', 'https://example.com')}`)
  await message.send(html`<b>x</b>`)
  await message.send(md`*x*`)
})

expectType<Error>(new ThrottlerDroppedError('sendMessage', 'global'))

declare const env: TestEnv<Telegram>

expectType<Promise<void>>(env.shutdown())
use(createTestEnv)

use(parseCommand)
use(parseDeepLink)
use(deepLink)
use(InlineMessageId)
use(parseInlineMessageId)
use(parseFileId)
use(widgets)
use(defineWidget)

declare const messageResult: TelegramMessage

use(messageResult)
