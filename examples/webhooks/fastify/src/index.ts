import Fastify from 'fastify'
import { Telegram } from 'puregram'
import { fastifyAdapter } from 'puregram/webhook'

const secretToken = process.env.WEBHOOK_SECRET

if (secretToken === undefined || secretToken === '') {
  console.error('set WEBHOOK_SECRET= in .env (1-256 characters of A-Z a-z 0-9 _ -, sent back by telegram in x-telegram-bot-api-secret-token)')
  process.exit(1)
}

const telegram = Telegram.fromToken(process.env.TOKEN!)

telegram.onMessage((message) => message.send('pong'))

// fastifyAdapter wraps the framework-agnostic webhookHandler into a fastify route handler
// fastify auto-parses json bodies, so no raw stream buffering happens here
const handler = fastifyAdapter(telegram.webhookHandler({ secretToken }))

const app = Fastify()

app.post('/webhook', handler)

await app.listen({ port: Number(process.env.PORT ?? 3000), host: '0.0.0.0' })

try {
  await telegram.api.setWebhook({
    url: process.env.WEBHOOK_URL!,
    secret_token: secretToken
  })
} catch (error) {
  await app.close()

  throw error
}

let shutdown: Promise<void> | undefined

const handleSignal = () => {
  shutdown ??= Promise.all([app.close(), telegram.shutdown()]).then(() => undefined)
}

process.once('SIGINT', handleSignal)
process.once('SIGTERM', handleSignal)
