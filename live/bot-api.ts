import { setTimeout } from 'node:timers/promises'

import type { LiveEnv } from './env'

export class BotApiFailure extends Error {
  constructor (readonly method: string, readonly code: number, readonly description: string) {
    super(`${method}: ${code} ${description}`)
  }
}

export interface Entity {
  type: string
  offset: number
  length: number
  url?: string
  language?: string
}

export interface SentMessage {
  message_id: number
  text?: string
  entities?: Entity[]
  reply_markup?: { inline_keyboard: { text: string, callback_data?: string }[][] }
}

export function botApi (env: LiveEnv) {
  async function call<T = unknown> (method: string, params: Record<string, unknown> = {}, attempt = 0): Promise<T> {
    const response = await fetch(`https://api.telegram.org/bot${env.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params)
    })
    const body = await response.json() as {
      ok: boolean
      result?: T
      error_code?: number
      description?: string
      parameters?: { retry_after?: number }
    }
    const retryAfter = body.parameters?.retry_after

    if (!body.ok && body.error_code === 429 && retryAfter !== undefined && attempt < 5) {
      await setTimeout((retryAfter + 0.5) * 1000)

      return call<T>(method, params, attempt + 1)
    }

    if (!body.ok) {
      throw new BotApiFailure(method, body.error_code ?? response.status, body.description ?? '')
    }

    return body.result as T
  }

  const sent: number[] = []

  return {
    call,

    async send (params: Record<string, unknown>) {
      const message = await call<SentMessage>('sendMessage', { chat_id: env.chatId, ...params })

      sent.push(message.message_id)

      return message
    },

    async cleanup () {
      for (const id of sent.splice(0)) {
        await call('deleteMessage', { chat_id: env.chatId, message_id: id }).catch(() => undefined)
      }
    }
  }
}

export function canonicalEntities (entities: readonly Entity[] = []) {
  const sorted = entities
    .map(e => ({ type: e.type, offset: e.offset, length: e.length, ...(e.url === undefined ? {} : { url: e.url }) }))
    .sort((a, b) => a.type.localeCompare(b.type) || a.offset - b.offset)
  const merged: typeof sorted = []

  for (const entity of sorted) {
    const last = merged[merged.length - 1]

    const touches = last !== undefined && last.type === entity.type && last.url === entity.url &&
      last.offset + last.length >= entity.offset

    if (last !== undefined && touches) {
      last.length = Math.max(last.length, entity.offset + entity.length - last.offset)
    } else {
      merged.push({ ...entity })
    }
  }

  return merged.map(e => JSON.stringify(e)).sort()
}
