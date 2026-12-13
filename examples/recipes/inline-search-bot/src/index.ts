import { createBot } from './bot'

const telegram = createBot(process.env.TOKEN!)

await telegram.startPolling()

console.log(`[inline-search-bot] logged in as @${telegram.bot.username ?? '<unknown>'}`)
