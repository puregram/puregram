import { kv } from 'sdk'

import type { TtlStorage } from '@puregram/storage'

export interface TelegramKeyValueStore {
  get: (key: string) => Promise<unknown>
  set: (key: string, value: unknown, options?: { ttl?: number }) => Promise<unknown>
  delete: (key: string) => Promise<unknown>
  compareAndSwap: (key: string, expected: unknown, value: unknown, options?: { ttl?: number }) => Promise<unknown>
}

export interface TelegramKvStorageOptions {
  prefix: string
  store?: TelegramKeyValueStore
  ttlMs?: number
}

const maxTtlSeconds = 2_592_000

interface Envelope<V> {
  value?: V
}

export class TelegramKvStorage<V = unknown> implements TtlStorage<V> {
  private readonly store: TelegramKeyValueStore
  private readonly prefix: string
  private readonly ttl: number | undefined

  constructor (options: TelegramKvStorageOptions) {
    if (typeof options.prefix !== 'string' || !/^[A-Za-z0-9_\-.:/]{1,64}$/.test(options.prefix)) {
      throw new TypeError('prefix must be 1-64 characters from A-Z a-z 0-9 _ - . : /')
    }

    const ttlMs = options.ttlMs ?? 0

    if (!Number.isFinite(ttlMs) || ttlMs < 0 || ttlMs > maxTtlSeconds * 1000) {
      throw new TypeError(`ttlMs must be between 0 and ${maxTtlSeconds * 1000} (30 days)`)
    }

    this.store = options.store ?? kv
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

    const current = await this.store.get(this.prefix + key)

    if (current !== null) {
      await this.store.compareAndSwap(this.prefix + key, current, current, this.options())
    }
  }

  private async read (key: string) {
    const stored = await this.store.get(this.prefix + key)

    if (stored === null || stored === undefined) {
      return undefined
    }

    if (typeof stored !== 'object' || Array.isArray(stored)) {
      throw new TypeError(`key '${this.prefix + key}' does not hold a TelegramKvStorage entry`)
    }

    return stored as Envelope<V>
  }

  private options () {
    return this.ttl === undefined ? undefined : { ttl: this.ttl }
  }
}
