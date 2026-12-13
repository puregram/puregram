import type { UpdateKindMap } from '@puregram/api'

const UNSCOPED = '*'

/** extra scope components; both absent keeps the plain `chat:from:kind` key */
export interface RoutingScope {
  threadId?: number | undefined
  businessConnectionId?: string | undefined
}

/** bot api send params that keep a reply inside the topic / business chat it belongs to */
export function routingParams (routing: RoutingScope) {
  const params: Record<string, unknown> = {}

  if (routing.threadId !== undefined) {
    params.message_thread_id = routing.threadId
  }

  if (routing.businessConnectionId !== undefined) {
    params.business_connection_id = routing.businessConnectionId
  }

  return params
}

interface ParsedKey extends RoutingScope {
  chatId: number
  fromId: number | undefined
  kind: keyof UpdateKindMap
}

/** key shape for the persistent storage: one open prompt per (chat, user, kind, thread, business connection) */
export function buildKey (
  chatId: number,
  fromId: number | undefined,
  kind: keyof UpdateKindMap,
  routing: RoutingScope = {}
) {
  let key = `${chatId}:${fromId ?? UNSCOPED}:${kind as string}`

  if (routing.threadId !== undefined) {
    key += `:t${routing.threadId}`
  }

  if (routing.businessConnectionId !== undefined) {
    key += `:b${encodeURIComponent(routing.businessConnectionId)}`
  }

  return key
}

/** inverse of buildKey, returning undefined for malformed input */
// eslint-disable-next-line local-rules/no-redundant-return-type -- explicit `| undefined` documents the contract
export function parseKey (key: string): ParsedKey | undefined {
  const parts = key.split(':')

  if (parts.length < 3 || parts.length > 5) {
    return undefined
  }

  const [chatRaw, fromRaw, kindRaw, ...extras] = parts as [string, string, string, ...string[]]
  const chatId = Number(chatRaw)

  if (chatRaw.length === 0 || !Number.isFinite(chatId)) {
    return undefined
  }

  if (fromRaw !== UNSCOPED && (fromRaw.length === 0 || !Number.isFinite(Number(fromRaw)))) {
    return undefined
  }

  const parsed: ParsedKey = {
    chatId,
    fromId: fromRaw === UNSCOPED ? undefined : Number(fromRaw),
    kind: kindRaw as keyof UpdateKindMap
  }

  for (const extra of extras) {
    if (extra.startsWith('t') && parsed.threadId === undefined && Number.isFinite(Number(extra.slice(1)))) {
      parsed.threadId = Number(extra.slice(1))
    } else if (extra.startsWith('b') && parsed.businessConnectionId === undefined) {
      parsed.businessConnectionId = decodeURIComponent(extra.slice(1))
    } else {
      return undefined
    }
  }

  return parsed
}
