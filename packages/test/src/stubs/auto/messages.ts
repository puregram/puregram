import type { TestChat } from '../../actors/chat'
import { TestMessage } from '../../actors/message'
import type { FileHandle } from '../../world/files'
import type { World } from '../../world/world'
import { apiError, isApiErrorSentinel } from '../api-error'

const MAX_TEXT_LENGTH = 4096
const MAX_CAPTION_LENGTH = 1024

function wireJson (value: unknown) {
  if (value === undefined || value === null) {
    return undefined
  }

  return JSON.parse(JSON.stringify(value)) as unknown
}

function checkBlocked (world: World, params: Record<string, unknown>) {
  const chatId = params.chat_id

  if (typeof chatId === 'number' && world.blockedUsers.has(chatId)) {
    return apiError(403, 'Forbidden: bot was blocked by the user')
  }

  return undefined
}

function resolveChat (world: World, chatId: unknown) {
  if (chatId === undefined || chatId === null || chatId === '') {
    return apiError(400, 'Bad Request: chat_id is empty')
  }

  if (typeof chatId === 'number') {
    return world.findOrCreatePrivate(chatId)
  }

  if (typeof chatId !== 'string') {
    return apiError(400, 'Bad Request: chat not found')
  }

  const numeric = Number(chatId)

  if (!Number.isNaN(numeric)) {
    return world.findOrCreatePrivate(numeric)
  }

  const username = chatId.replace(/^@/, '').toLowerCase()
  const byUsername = world.chats.find(c => c.username?.toLowerCase() === username)

  return byUsername ?? apiError(400, 'Bad Request: chat not found')
}

function coerceText (value: unknown) {
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : value
}

function checkText (params: Record<string, unknown>) {
  const text = coerceText(params.text)

  if (typeof text !== 'string' || text.length === 0) {
    return apiError(400, 'Bad Request: message text is empty')
  }

  if (text.length > MAX_TEXT_LENGTH && params.parse_mode === undefined) {
    return apiError(400, 'Bad Request: message is too long')
  }

  return undefined
}

function checkCaption (caption: unknown, parseMode: unknown) {
  if (typeof caption === 'string' && caption.length > MAX_CAPTION_LENGTH && parseMode === undefined) {
    return apiError(400, 'Bad Request: message caption is too long')
  }

  return undefined
}

function buildAndAppend (world: World, params: Record<string, unknown>, mutate?: (msg: TestMessage) => void) {
  const blocked = checkBlocked(world, params)

  if (blocked !== undefined) {
    return blocked
  }

  const chat = resolveChat(world, params.chat_id)

  if (isApiErrorSentinel(chat)) {
    return chat
  }

  const msg = new TestMessage({
    chat,
    from: undefined,
    botFrom: world.botSender(),
    message_id: chat.nextMessageId(),
    date: Math.floor(Date.now() / 1000)
  })

  msg.replyMarkup = wireJson(params.reply_markup)
  mutate?.(msg)
  chat.appendMessage(msg)

  return msg
}

function findMessage (world: World, chatId: number | string, messageId: number) {
  const chat = world.findChat(chatId)

  if (chat === undefined) {
    return undefined
  }

  const msg = chat.messages.find(m => m.message_id === messageId)

  return msg !== undefined ? { chat, msg } : undefined
}

function locateForEdit (world: World, params: Record<string, unknown>) {
  if (params.inline_message_id !== undefined) {
    return true as const
  }

  const found = findMessage(world, params.chat_id as number | string, params.message_id as number)

  return found ?? apiError(400, 'Bad Request: message to edit not found')
}

function resolveMediaParam (world: World, value: unknown) {
  if (typeof value === 'string') {
    if (value.startsWith('http://') || value.startsWith('https://')) {
      return world.files.registerUrl(value)
    }

    return world.files.registerFileId(value)
  }

  if (typeof value === 'object' && value !== null) {
    const media = value as { type?: string, value?: unknown }

    if (media.type === 'buffer' && (Buffer.isBuffer(media.value) || media.value instanceof Uint8Array)) {
      return world.files.registerBuffer(media.value)
    }

    if (media.type === 'url' && typeof media.value === 'string') {
      return world.files.registerUrl(media.value)
    }

    if (media.type === 'file_id' && typeof media.value === 'string') {
      return world.files.registerFileId(media.value)
    }

    if (typeof media.type === 'string') {
      const filename = (media as { filename?: string }).filename ?? ''

      return world.files.registerFileId('source-' + media.type + '-' + filename)
    }
  }

  return world.files.registerFileId('unknown-' + String(value))
}

function attachMedia (raw: Record<string, unknown>, field: string, handle: FileHandle) {
  if (field === 'photo') {
    raw.photo = [{
      file_id: handle.file_id,
      file_unique_id: handle.file_unique_id,
      width: 100,
      height: 100
    }]

    return
  }

  raw[field] = { file_id: handle.file_id, file_unique_id: handle.file_unique_id }
}

function makeMediaVerb (field: string) {
  return (world: World, params: Record<string, unknown>) => {
    const invalid = checkCaption(params.caption, params.parse_mode)

    if (invalid !== undefined) {
      return invalid
    }

    const handle = resolveMediaParam(world, params[field])
    const msg = buildAndAppend(world, params, (m) => {
      if (params.caption !== undefined) {
        m.caption = params.caption as string
      }
    })

    if (isApiErrorSentinel(msg)) {
      return msg
    }

    const raw = msg.toRaw()

    attachMedia(raw, field, handle)

    return raw
  }
}

export function sendMessage (world: World, params: Record<string, unknown>) {
  const invalid = checkText(params)

  if (invalid !== undefined) {
    return invalid
  }

  const msg = buildAndAppend(world, params, (m) => {
    m.text = coerceText(params.text) as string
  })

  return isApiErrorSentinel(msg) ? msg : msg.toRaw()
}

export const sendPhoto = makeMediaVerb('photo')
export const sendDocument = makeMediaVerb('document')
export const sendVideo = makeMediaVerb('video')
export const sendAudio = makeMediaVerb('audio')
export const sendVoice = makeMediaVerb('voice')
export const sendAnimation = makeMediaVerb('animation')
export const sendVideoNote = makeMediaVerb('video_note')
export const sendSticker = makeMediaVerb('sticker')

export function sendLocation (world: World, params: Record<string, unknown>) {
  const msg = buildAndAppend(world, params)

  if (isApiErrorSentinel(msg)) {
    return msg
  }

  const raw = msg.toRaw()

  raw.location = {
    latitude: params.latitude as number,
    longitude: params.longitude as number
  }

  return raw
}

export function sendVenue (world: World, params: Record<string, unknown>) {
  const msg = buildAndAppend(world, params)

  if (isApiErrorSentinel(msg)) {
    return msg
  }

  const raw = msg.toRaw()
  const lat = params.latitude as number
  const lon = params.longitude as number

  raw.location = { latitude: lat, longitude: lon }
  raw.venue = {
    location: { latitude: lat, longitude: lon },
    title: params.title as string,
    address: params.address as string
  }

  return raw
}

export function sendContact (world: World, params: Record<string, unknown>) {
  const msg = buildAndAppend(world, params)

  if (isApiErrorSentinel(msg)) {
    return msg
  }

  const raw = msg.toRaw()
  const payload: Record<string, unknown> = {
    phone_number: params.phone_number as string,
    first_name: params.first_name as string
  }

  if (params.last_name !== undefined) {
    payload.last_name = params.last_name as string
  }

  raw.contact = payload

  return raw
}

export function sendPoll (world: World, params: Record<string, unknown>) {
  const msg = buildAndAppend(world, params)

  if (isApiErrorSentinel(msg)) {
    return msg
  }

  const raw = msg.toRaw()
  const options = ((params.options as unknown[]) ?? []).map((opt) => {
    const text = typeof opt === 'string' ? opt : (opt as { text: string }).text

    return { text, voter_count: 0 }
  })

  raw.poll = {
    id: 'poll_' + world.nextUpdateId(),
    question: (params.question as string) ?? '',
    options,
    total_voter_count: 0,
    is_closed: false,
    is_anonymous: params.is_anonymous !== false,
    type: (params.type as string) ?? 'regular',
    allows_multiple_answers: params.allows_multiple_answers === true
  }

  return raw
}

export function sendDice (world: World, params: Record<string, unknown>) {
  const msg = buildAndAppend(world, params)

  if (isApiErrorSentinel(msg)) {
    return msg
  }

  const raw = msg.toRaw()

  raw.dice = {
    emoji: (params.emoji as string) ?? '🎲',
    value: 1
  }

  return raw
}

export function sendMediaGroup (world: World, params: Record<string, unknown>) {
  const media = (params.media as { type: string, media: unknown, caption?: string }[]) ?? []
  const out: Record<string, unknown>[] = []

  for (const item of media) {
    const invalid = checkCaption(item.caption, (item as { parse_mode?: unknown }).parse_mode)

    if (invalid !== undefined) {
      return invalid
    }

    const handle = resolveMediaParam(world, item.media)
    const msg = buildAndAppend(world, params, (m) => {
      if (item.caption !== undefined) {
        m.caption = item.caption
      }
    })

    if (isApiErrorSentinel(msg)) {
      return msg
    }

    const raw = msg.toRaw()

    attachMedia(raw, item.type, handle)
    out.push(raw)
  }

  return out
}

export function editMessageText (world: World, params: Record<string, unknown>) {
  const invalid = checkText(params)

  if (invalid !== undefined) {
    return invalid
  }

  const found = locateForEdit(world, params)

  if (found === true || isApiErrorSentinel(found)) {
    return found
  }

  found.msg.text = coerceText(params.text) as string
  found.msg.replyMarkup = wireJson(params.reply_markup)

  return found.msg.toRaw()
}

export function editMessageCaption (world: World, params: Record<string, unknown>) {
  const invalid = checkCaption(params.caption, params.parse_mode)

  if (invalid !== undefined) {
    return invalid
  }

  const found = locateForEdit(world, params)

  if (found === true || isApiErrorSentinel(found)) {
    return found
  }

  found.msg.caption = params.caption !== undefined ? params.caption as string : undefined
  found.msg.replyMarkup = wireJson(params.reply_markup)

  return found.msg.toRaw()
}

export function editMessageReplyMarkup (world: World, params: Record<string, unknown>) {
  const found = locateForEdit(world, params)

  if (found === true || isApiErrorSentinel(found)) {
    return found
  }

  found.msg.replyMarkup = wireJson(params.reply_markup)

  return found.msg.toRaw()
}

function editInPlace (world: World, params: Record<string, unknown>) {
  const found = locateForEdit(world, params)

  if (found === true || isApiErrorSentinel(found)) {
    return found
  }

  found.msg.replyMarkup = wireJson(params.reply_markup)

  return found.msg.toRaw()
}

export const editMessageMedia = editInPlace
export const editMessageLiveLocation = editInPlace
export const stopMessageLiveLocation = editInPlace

function removeMessage (chat: TestChat, messageId: unknown) {
  const idx = chat.messages.findIndex(m => m.message_id === messageId)
  const msg = chat.messages[idx]

  if (msg === undefined) {
    return false
  }

  msg.isDeleted = true
  chat.removeAt(idx)

  return true
}

export function deleteMessage (world: World, params: Record<string, unknown>) {
  const chat = world.findChat(params.chat_id as number | string)

  if (chat === undefined || !removeMessage(chat, params.message_id)) {
    return apiError(400, 'Bad Request: message to delete not found')
  }

  return true
}

export function deleteMessages (world: World, params: Record<string, unknown>) {
  const chat = world.findChat(params.chat_id as number | string)

  if (chat === undefined) {
    return true
  }

  for (const id of (params.message_ids as number[]) ?? []) {
    removeMessage(chat, id)
  }

  return true
}

function locateSource (world: World, params: Record<string, unknown>, verb: string) {
  const original = world.findChat(params.from_chat_id as number | string)
    ?.messages.find(m => m.message_id === params.message_id)

  return original ?? apiError(400, `Bad Request: message to ${verb} not found`)
}

function cloneInto (world: World, params: Record<string, unknown>, original: TestMessage) {
  const copy = buildAndAppend(world, params, (m) => {
    m.text = original.text

    if (original.caption !== undefined) {
      m.caption = original.caption
    }
  })

  return copy
}

export function forwardMessage (world: World, params: Record<string, unknown>) {
  const original = locateSource(world, params, 'forward')

  if (isApiErrorSentinel(original)) {
    return original
  }

  const copy = cloneInto(world, { ...params, reply_markup: undefined }, original)

  if (isApiErrorSentinel(copy)) {
    return copy
  }

  const raw = copy.toRaw()

  raw.forward_origin = {
    type: 'user',
    sender_user: original.toRaw().from ?? null,
    date: original.date
  }

  return raw
}

export function forwardMessages (world: World, params: Record<string, unknown>) {
  const out: { message_id: number }[] = []

  for (const id of (params.message_ids as number[]) ?? []) {
    const single = forwardMessage(world, { ...params, message_id: id })

    if (isApiErrorSentinel(single)) {
      return single
    }

    out.push({ message_id: single.message_id as number })
  }

  return out
}

export function copyMessage (world: World, params: Record<string, unknown>) {
  const original = locateSource(world, params, 'copy')

  if (isApiErrorSentinel(original)) {
    return original
  }

  const copy = cloneInto(world, params, original)

  return isApiErrorSentinel(copy) ? copy : { message_id: copy.message_id }
}

export function copyMessages (world: World, params: Record<string, unknown>) {
  const out: { message_id: number }[] = []

  for (const id of (params.message_ids as number[]) ?? []) {
    const single = copyMessage(world, { ...params, message_id: id })

    if (isApiErrorSentinel(single)) {
      return single
    }

    out.push(single)
  }

  return out
}
