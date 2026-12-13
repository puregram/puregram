import { Telegram } from 'puregram'

const telegram = Telegram.fromToken(process.env.TOKEN!)

telegram.onMessage((message) => message.send('pong'))

// startWebhook calls setWebhook on the telegram api and starts a node http server in one shot
await telegram.startWebhook({
  url: process.env.WEBHOOK_URL!,
  port: Number(process.env.PORT ?? 3000),
  ...(process.env.WEBHOOK_SECRET !== undefined && { secretToken: process.env.WEBHOOK_SECRET })
})

let shutdown: Promise<void> | undefined

const handleSignal = () => {
  shutdown ??= telegram.shutdown()
}

process.once('SIGINT', handleSignal)
process.once('SIGTERM', handleSignal)
