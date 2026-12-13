import type { AnyUpdate } from './types'

interface KeyResolvable {
  from?: { id?: number | string }
  senderChat?: { id?: number | string }
  chat?: { id?: number | string }
}

const SHARED_SENDER_IDS = new Set<number | string>([1087968824, 777000, 136817688])

/**
 * default per-user key — prefer the authoring user, fall back to senderChat
 * (channel posts, anonymous admins and linked-channel posts, whose `from` is a shared account),
 * then chat (anonymous service updates). undefined when nothing matches;
 * callers pass through unkeyable updates rather than blocking them
 */
export const defaultGetStorageKey = (update: AnyUpdate) => {
  const u = update as KeyResolvable
  const fromId = u.from?.id
  const senderChatId = u.senderChat?.id

  if (fromId !== undefined && !(senderChatId !== undefined && SHARED_SENDER_IDS.has(fromId))) {
    return String(fromId)
  }

  if (senderChatId !== undefined) {
    return String(senderChatId)
  }

  const chatId = u.chat?.id

  if (chatId !== undefined) {
    return String(chatId)
  }

  return undefined
}

/** combine a resolved user key with an optional bucket name. default bucket is `'default'` */
export const composeKey = (userKey: string, bucket?: string) => `${bucket ?? 'default'}:${userKey}`
