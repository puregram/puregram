import { createBot } from './bot'

const telegram = createBot(process.env.TOKEN!)

await telegram.startPolling()

let shutdown: Promise<void> | undefined

const handleSignal = () => {
  shutdown ??= telegram.shutdown()
}

process.once('SIGINT', handleSignal)
process.once('SIGTERM', handleSignal)
