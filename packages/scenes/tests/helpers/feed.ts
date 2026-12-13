import type { Telegram } from 'puregram'

interface Feedable {
  handleIncoming: (raw: Record<string, unknown>) => Promise<void>
}

export function feed (tg: Telegram, raw: Record<string, unknown>) {
  return (tg as unknown as Feedable).handleIncoming(raw)
}

let nextUpdateId = 1

export function rawMessage (
  chat: number,
  from: number,
  text: string,
  extra: Record<string, unknown> = {},
  key = 'message'
) {
  return {
    update_id: nextUpdateId++,
    [key]: {
      message_id: nextUpdateId,
      date: 1,
      chat: { id: chat, type: 'private' },
      from: { id: from, is_bot: false, first_name: 'u' },
      text,
      ...extra
    }
  }
}
