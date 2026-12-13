import { bold, format, markup } from '@puregram/markup'
import { createBot, tasks } from '@puregram/serverless'
import { TelegramKvStorage, TelegramStorage } from '@puregram/serverless/storage'
import { session } from '@puregram/session'
import { InlineKeyboard } from 'puregram/keyboards'

declare module '@puregram/session' {
  interface SessionData {
    lastText?: string
  }
}

const MAX_MESSAGE_LENGTH = 4096
const PREVIOUS_LABEL = 'previous message:'
const MAX_PREVIEW_LENGTH = MAX_MESSAGE_LENGTH - PREVIOUS_LABEL.length - 1

function preview (text: string) {
  if (text.length <= MAX_PREVIEW_LENGTH) {
    return text
  }

  let end = MAX_PREVIEW_LENGTH - 1
  const last = text.charCodeAt(end - 1)

  if (last >= 0xd800 && last <= 0xdbff) {
    end--
  }

  return `${text.slice(0, end)}…`
}

const reminders = new TelegramKvStorage<number>({ prefix: 'reminders' })

const tg = createBot()
  .extend(markup())
  .extend(session({ storage: new TelegramStorage({ table: 'sessions' }) }))

tg.command('remind', async (message) => {
  const count = (await reminders.get(String(message.chat.id)) ?? 0) + 1

  await reminders.set(String(message.chat.id), count)
  await tasks.enqueue('remind', { chatId: message.chat.id, count }, { delay: 10 })
  await message.send('ok, i will remind you in 10 seconds')
})

tg.task<{ chatId: number, count: number }>('remind', async ({ chatId, count }) => {
  await tg.api.sendMessage({ chat_id: chatId, text: `reminder #${count}` })
})

tg.onMessage(async (message) => {
  const previous = message.session.lastText ?? '(none)'

  message.session.lastText = preview(message.text ?? '(no text)')

  await message.send(format`${bold(PREVIOUS_LABEL)} ${previous}`, {
    reply_markup: InlineKeyboard.keyboard([
      [InlineKeyboard.textButton({ text: 'acknowledge', payload: 'ack' })]
    ])
  })
})

tg.callbackQuery('ack', async (query) => {
  await query.answer({ text: 'got it!' })
})

export default tg
