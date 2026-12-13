import type { UpdateKindMap } from '@puregram/api'
import type { Telegram } from 'puregram'

import { scopeOf } from './augment/extractors'
import { FlowChatIdNotNumeric } from './errors'
import { routingParams } from './persistent/storage-keys'
import type { WaiterRegistry } from './wait-for/registry'
import type { Filter, WaitForOptions } from './wait-for/types'
import { Waiter } from './wait-for/waiter'

export interface PromptOptions<K extends keyof UpdateKindMap = 'message', T = UpdateKindMap[K]>
  extends Omit<WaitForOptions<K, T>, 'filter'> {
  /** which update kind closes this prompt; default 'message' */
  kind?: K
  /** restrict to replies from this user id (also used as fromId on the persistent path) */
  from?: number
  /** restrict to replies in this forum topic and send the prompt into it */
  threadId?: number
  /** restrict to replies on this business connection and send the prompt through it */
  businessConnectionId?: string
  /** additional filter on the matched update; combined with chat / from via AND */
  filter?: Filter<UpdateKindMap[K]>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- bot api shape lives in @puregram/api codegen
  reply_markup?: any
}

export function createPrompt (tg: Telegram, registry: WaiterRegistry) {
  return async function prompt <K extends keyof UpdateKindMap = 'message', T = UpdateKindMap[K]> (
    chat: number | string,
    text: string,
    options: PromptOptions<K, T> = {}
  ) {
    const kind = (options.kind ?? 'message') as K

    // chatIdOf reads a numeric id off the wire, so a string would build an unmatchable waiter
    if (typeof chat !== 'number') {
      throw new FlowChatIdNotNumeric(typeof chat)
    }

    const callerFilter = options.filter
    const expectedFrom = options.from

    const waiterOptions: WaitForOptions<K, T> = {
      filter: (u) => {
        const scope = scopeOf(u)

        if (scope.chat !== chat) {
          return false
        }

        if (expectedFrom !== undefined && scope.from !== expectedFrom) {
          return false
        }

        if (options.threadId !== undefined && scope.thread !== options.threadId) {
          return false
        }

        if (options.businessConnectionId !== undefined && scope.businessConnectionId !== options.businessConnectionId) {
          return false
        }

        if (callerFilter !== undefined && !callerFilter(u)) {
          return false
        }

        return true
      }
    }

    if (options.consume !== undefined) {
      waiterOptions.consume = options.consume
    }

    if (options.validate !== undefined) {
      waiterOptions.validate = options.validate
    }

    if (options.transform !== undefined) {
      waiterOptions.transform = options.transform
    }

    if (options.signal !== undefined) {
      waiterOptions.signal = options.signal
    }

    const waiter = new Waiter<K, T>(kind, waiterOptions)

    if (waiter.settled) {
      return waiter.promise
    }

    // registering after the send would drop a reply that lands while it is still in flight
    registry.register(waiter)

    // a cancelAll inside the send window rejects this before the caller ever awaits it
    waiter.promise.catch(() => {})

    try {
      const sendParams = routingParams(options)

      if (options.reply_markup !== undefined) {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        sendParams.reply_markup = options.reply_markup
      }

      if (Object.keys(sendParams).length > 0) {
        await tg.send(chat, text, sendParams)
      } else {
        await tg.send(chat, text)
      }
    } catch (error) {
      waiter.cancel()

      throw error
    }

    // armed after delivery so a flood-wait retry on the send cannot eat the reply budget
    if (options.timeout !== undefined) {
      waiter.armTimeout(options.timeout, options.nullOnTimeout === true)
    }

    return waiter.promise
  }
}
