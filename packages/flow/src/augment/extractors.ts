import type { UpdateKindMap } from '@puregram/api'

export interface ExtractedScope {
  chat: number | string | undefined
  from: number | undefined
  thread?: number
  /** the source message is inaccessible, so its topic cannot be told from the general topic */
  threadUnknown?: boolean
  businessConnectionId?: string
}

export type Extractor = (update: { kind: string, raw: unknown }) => ExtractedScope

interface MessageRaw {
  chat?: { id?: number | string }
  from?: { id?: number }
  message_thread_id?: number
  is_topic_message?: boolean
  business_connection_id?: string
}
interface CallbackRaw {
  message?: MessageRaw & { date?: number }
  from?: { id?: number }
}

const chatFromRaw = (raw: unknown) =>
  (raw as MessageRaw).chat?.id

const fromFromRaw = (raw: unknown) =>
  (raw as MessageRaw).from?.id

function withRouting (scope: ExtractedScope, raw: MessageRaw | undefined) {
  if (raw?.is_topic_message === true && raw.message_thread_id !== undefined) {
    scope.thread = raw.message_thread_id
  }

  if (raw?.business_connection_id !== undefined) {
    scope.businessConnectionId = raw.business_connection_id
  }

  return scope
}

// shared extractor for kinds whose raw payload is TelegramMessage-shaped
// (`message`, `edited_message`, `business_message`, message-derived service events)
const messageShapedExtractor: Extractor = u => withRouting({
  chat: chatFromRaw(u.raw),
  from: fromFromRaw(u.raw)
}, u.raw as MessageRaw)

const channelPostExtractor: Extractor = u => withRouting({
  chat: chatFromRaw(u.raw),
  from: undefined
}, u.raw as MessageRaw)

const callbackQueryExtractor: Extractor = (u) => {
  const raw = u.raw as CallbackRaw

  const scope = withRouting({ chat: raw.message?.chat?.id, from: raw.from?.id }, raw.message)

  if (raw.message?.date === 0) {
    scope.threadUnknown = true
  }

  return scope
}

const MESSAGE_KINDS = [
  'message',
  'edited_message',
  'channel_post',
  'edited_channel_post',
  'business_message',
  'edited_business_message',
  'new_chat_members',
  'left_chat_member',
  'new_chat_title',
  'new_chat_photo',
  'delete_chat_photo',
  'group_chat_created',
  'pinned_message',
  'invoice',
  'successful_payment',
  'users_shared',
  'chat_shared',
  'web_app_data',
  'video_chat_scheduled',
  'video_chat_started',
  'video_chat_ended',
  'video_chat_participants_invited',
  'forum_topic_created',
  'forum_topic_edited',
  'forum_topic_closed',
  'forum_topic_reopened',
  'general_forum_topic_hidden',
  'general_forum_topic_unhidden',
  'giveaway_created',
  'giveaway_completed',
  'giveaway_winners',
  'boost_added',
  'message_auto_delete_timer_changed',
  'migrate_to_chat_id',
  'migrate_from_chat_id',
  'passport_data',
  'proximity_alert_triggered',
  'write_access_allowed',
  'community_chat_added',
  'community_chat_removed',
  'paid_messages_waived',
  'ton_wallet_transfer'
] as const satisfies readonly (keyof UpdateKindMap)[]

type MediaGroupKind = typeof MESSAGE_KINDS[number]
export type MediaGroupMessage = UpdateKindMap[MediaGroupKind]

const messageExtractors = Object.fromEntries(MESSAGE_KINDS.map(kind => [kind, messageShapedExtractor] as const))

export function isMediaGroupKind (kind: string): kind is MediaGroupKind {
  return Object.hasOwn(messageExtractors, kind)
}

export const EXTRACTORS: Partial<Record<string, Extractor>> = {
  ...messageExtractors,
  channel_post: channelPostExtractor,
  edited_channel_post: channelPostExtractor,
  callback_query: callbackQueryExtractor,
  widget_query: messageShapedExtractor,
  shared_widget_query: messageShapedExtractor,
  chat_member: messageShapedExtractor,
  my_chat_member: messageShapedExtractor,
  chat_join_request: messageShapedExtractor
}

interface UpdateLike {
  kind?: string
  raw?: unknown
  chat?: { id?: number | string }
  from?: { id?: number }
}

/** scope of a wrapped update; falls back to the update's own `chat` / `from` when its kind has no extractor */
export function scopeOf (update: unknown) {
  const u = update as UpdateLike
  const extractor = u.kind === undefined ? undefined : EXTRACTORS[u.kind]
  const scope: ExtractedScope = extractor !== undefined && u.raw !== undefined
    ? extractor(u as { kind: string, raw: unknown })
    : { chat: undefined, from: undefined }

  scope.chat ??= u.chat?.id
  scope.from ??= u.from?.id

  return scope
}
