import { TestChat } from '../actors/chat'
import { defaultBotIdentity } from '../actors/identity'
import type { TestUser } from '../actors/user'

import { FileStore } from './files'

const SUPERGROUP_BOUNDARY = -1_000_000_000_000

function inferChatType (id: number) {
  if (id > 0) {
    return 'private' as const
  }

  return id <= SUPERGROUP_BOUNDARY ? 'supergroup' as const : 'group' as const
}

export class World {
  readonly bot = defaultBotIdentity()
  updateIdCounter = 0
  readonly users: TestUser[] = []
  readonly chats: TestChat[] = []
  readonly files = new FileStore()
  readonly blockedUsers = new Set<number>()

  nextUpdateId () {
    this.updateIdCounter += 1

    return this.updateIdCounter
  }

  findChat (id: number | string) {
    const numeric = typeof id === 'string' ? Number(id) : id

    return this.chats.find(c => c.id === numeric)
  }

  findOrCreatePrivate (id: number) {
    let chat = this.findChat(id)

    if (chat === undefined) {
      chat = new TestChat({ id, type: inferChatType(id) })
      this.chats.push(chat)
    }

    return chat
  }

  botSender () {
    return {
      id: this.bot.id,
      is_bot: true as const,
      first_name: this.bot.first_name,
      ...(this.bot.username !== undefined ? { username: this.bot.username } : {})
    }
  }
}
