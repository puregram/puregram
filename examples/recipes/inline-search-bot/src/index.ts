import { createBot } from './bot'

const telegram = createBot(process.env.TOKEN!)

await telegram.startPolling()

console.log(`[inline-search-bot] logged in as @${telegram.bot.username ?? '<unknown>'}`)

let shutdown: Promise<void> | undefined

const handleSignal = () => {
  shutdown ??= telegram.shutdown()
}

process.once('SIGINT', handleSignal)
process.once('SIGTERM', handleSignal)
