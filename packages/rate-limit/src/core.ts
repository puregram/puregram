import type { KVStorage } from '@puregram/storage'

import type { RateLimitEntry, RateLimitOutcome } from './types'

// hits are serialized per storage and key in-process; across processes last-write-wins and can undercount
const queues = new WeakMap<object, Map<string, Promise<unknown>>>()

const serialize = <T>(storage: object, key: string, task: () => Promise<T>) => {
  const keys = queues.get(storage) ?? new Map<string, Promise<unknown>>()

  queues.set(storage, keys)

  const previous = keys.get(key) ?? Promise.resolve()
  const run = previous.then(task, task)
  const tail = run.catch(() => undefined)

  keys.set(key, tail)

  tail.then(() => {
    if (keys.get(key) === tail) {
      keys.delete(key)
    }
  }, () => undefined)

  return run
}

const ALLOWED: RateLimitOutcome = { allowed: true }

/**
 * fixed-window hit — start a new window if absent/expired, increment if under budget,
 * return retry-after at the cap
 */

export function hit (
  storage: KVStorage<RateLimitEntry>,
  key: string,
  limit: number,
  window: number,
  now: number
) {
  return serialize(storage, key, () => hitUnlocked(storage, key, limit, window, now))
}

async function hitUnlocked (
  storage: KVStorage<RateLimitEntry>,
  key: string,
  limit: number,
  window: number,
  now: number
) {
  const entry = await storage.get(key)

  if (entry === undefined || now >= entry.resetAt) {
    if (limit < 1) {
      return { allowed: false, retryAfter: Math.ceil(window) } satisfies RateLimitOutcome
    }

    await storage.set(key, { hits: 1, resetAt: now + window * 1000 })

    return ALLOWED
  }

  if (entry.hits < limit) {
    await storage.set(key, { hits: entry.hits + 1, resetAt: entry.resetAt })

    return ALLOWED
  }

  const blocked: RateLimitOutcome = {
    allowed: false,
    retryAfter: Math.ceil((entry.resetAt - now) / 1000)
  }

  return blocked
}

/** drop the entry for `key`. no-op if absent */
export function reset (storage: KVStorage<RateLimitEntry>, key: string) {
  return serialize(storage, key, () => storage.delete(key))
}
