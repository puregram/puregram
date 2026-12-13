import { kv } from 'sdk'

import type { TtlStorage } from '@puregram/storage'

export interface TelegramKeyValueStore {
  get: (key: string, options?: { consistent?: boolean, bigint?: boolean }) => Promise<unknown>
  set: (key: string, value: unknown, options?: { ttl?: number }) => Promise<unknown>
  delete: (key: string) => Promise<unknown>
  compareAndSwap: (key: string, expected: unknown, value: unknown, options?: { ttl?: number }) => Promise<unknown>
}

export interface TelegramKvStorageOptions {
  prefix: string
  store?: TelegramKeyValueStore
  ttlMs?: number
  /** read with `{ consistent: true }`; defaults to true for the sdk `kv` store and false for any other store */
  consistent?: boolean
}

const maxTtlSeconds = 2_592_000
const touchAttempts = 3

interface Envelope<V> {
  value?: V
}

export class TelegramKvStorage<V = unknown> implements TtlStorage<V> {
  private readonly store: TelegramKeyValueStore
  private readonly prefix: string
  private readonly ttl: number | undefined
  private readonly consistent: boolean

  constructor (options: TelegramKvStorageOptions) {
    if (typeof options.prefix !== 'string' || !/^[A-Za-z0-9_\-.:/]{1,64}$/.test(options.prefix)) {
      throw new TypeError('prefix must be 1-64 characters from A-Z a-z 0-9 _ - . : /')
    }

    const ttlMs = options.ttlMs ?? 0

    if (!Number.isFinite(ttlMs) || ttlMs < 0 || ttlMs > maxTtlSeconds * 1000) {
      throw new TypeError(`ttlMs must be between 0 and ${maxTtlSeconds * 1000} (30 days)`)
    }

    this.store = options.store ?? kv
    this.consistent = options.consistent ?? (options.store === undefined || options.store === kv)
    this.prefix = `${options.prefix}:`
    this.ttl = ttlMs === 0 ? undefined : Math.ceil(ttlMs / 1000)
  }

  async get (key: string) {
    const envelope = await this.read(key)

    return envelope?.value
  }

  async set (key: string, value: V) {
    if (typeof value === 'function' || typeof value === 'symbol') {
      throw new TypeError('storage values must be JSON serializable or undefined')
    }

    const envelope = JSON.parse(JSON.stringify({ value })) as Envelope<V>

    await this.store.set(this.prefix + key, envelope, this.options())
  }

  async delete (key: string) {
    await this.store.delete(this.prefix + key)
  }

  async has (key: string) {
    return await this.read(key) !== undefined
  }

  async touch (key: string) {
    if (this.ttl === undefined) {
      return
    }

    let current = await this.fetch(key, false)

    for (let attempt = 0; attempt < touchAttempts; attempt++) {
      if (current === null || current === undefined) {
        return
      }

      const swapped = await this.store.compareAndSwap(this.prefix + key, current, current, this.options())
      const result = swapped as { ok?: boolean, value?: unknown } | undefined

      if (result?.ok !== false) {
        return
      }

      current = result.value
    }
  }

  private async read (key: string) {
    const stored = await this.fetch(key)

    if (stored === null || stored === undefined) {
      return undefined
    }

    if (typeof stored !== 'object' || Array.isArray(stored)) {
      throw new TypeError(`key '${this.prefix + key}' does not hold a TelegramKvStorage entry`)
    }

    return stored as Envelope<V>
  }

  private async fetch (key: string, consistent = this.consistent) {
    return await this.store.get(this.prefix + key, consistent ? { consistent: true } : undefined)
  }

  private options () {
    return this.ttl === undefined ? undefined : { ttl: this.ttl }
  }
}
