import { Telegram } from 'puregram'

const secretToken = process.env.WEBHOOK_SECRET

if (secretToken === undefined || secretToken === '') {
  console.error('set WEBHOOK_SECRET= in .env (1-256 characters of A-Z a-z 0-9 _ -, sent back by telegram in x-telegram-bot-api-secret-token)')
  process.exit(1)
}

const telegram = Telegram.fromToken(process.env.TOKEN!)

telegram.onMessage((message) => message.send('pong'))

// startWebhook calls setWebhook on the telegram api and starts a node http server in one shot
await telegram.startWebhook({
  url: process.env.WEBHOOK_URL!,
  port: Number(process.env.PORT ?? 3000),
  secretToken
})

let shutdown: Promise<void> | undefined

const handleSignal = () => {
  shutdown ??= telegram.shutdown()
}

process.once('SIGINT', handleSignal)
process.once('SIGTERM', handleSignal)
