import { createBot } from './bot'

const telegram = createBot(process.env.TOKEN!)

await telegram.startPolling()
