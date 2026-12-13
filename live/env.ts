export interface LiveEnv {
  token: string
  chatId: number
}

export function readLiveEnv () {
  const token = process.env.PUREGRAM_LIVE_TOKEN
  const chat = process.env.PUREGRAM_LIVE_CHAT_ID

  if (token === undefined || token === '' || chat === undefined || chat === '') {
    return null
  }

  const chatId = Number(chat)

  if (!Number.isSafeInteger(chatId)) {
    throw new TypeError('PUREGRAM_LIVE_CHAT_ID must be an integer chat id')
  }

  return { token, chatId }
}

export function readWebhookUrl () {
  const url = process.env.PUREGRAM_LIVE_WEBHOOK_URL

  return url === undefined || url === '' ? null : url
}

export function readPressSeconds () {
  const seconds = Number(process.env.PUREGRAM_LIVE_AWAIT_PRESS_SECONDS ?? 0)

  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0
}
