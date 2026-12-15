import type { TestUser } from '../actors/user'

// mirrors `@puregram/session`'s default composite keyer: `user:<from.id>:chat:<chat.id>`
// with undefined segments omitted. testuser→pm convention means user.id === pmChat.id
export const sessionKeyOfUser = (user: TestUser) => `user:${user.id}:chat:${user.id}`
