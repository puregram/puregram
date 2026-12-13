import { readLiveEnv } from './env'

export function setup () {
  if (readLiveEnv() === null) {
    console.warn(
      '\n[live] PUREGRAM_LIVE_TOKEN and PUREGRAM_LIVE_CHAT_ID are not both set: every live test is skipped.\n' +
      '[live] see live/README.md. use a dedicated test bot and a private chat, never production.\n'
    )
  }
}
