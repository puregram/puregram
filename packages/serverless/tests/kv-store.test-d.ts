import { cache, kv } from 'sdk'

import { TelegramKvStorage } from '../src/kv-storage'

export const kvBacked = new TelegramKvStorage({ prefix: 'sessions', store: kv })
export const cacheBacked = new TelegramKvStorage({ prefix: 'sessions', store: cache })
export const eventualCache = new TelegramKvStorage({ prefix: 'sessions', store: cache, consistent: false })
