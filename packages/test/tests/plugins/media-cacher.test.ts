import { mediaCacher } from '@puregram/media-cacher'
import { MemoryStorage } from '@puregram/storage'
import { MediaSource, Telegram } from 'puregram'
import { afterEach, describe, expect, it } from 'vitest'

import { createTestEnv } from '../../src'

// side-effect import: makes env.mediaCache available
import '../../src/plugins/media-cacher'

const STUB_BOT = { id: 1, is_bot: true, first_name: 'stub', username: 'stubbot' } as never

describe('@puregram/test/media-cacher', () => {
  let cleanup: (() => Promise<void>) | undefined

  afterEach(async () => {
    await cleanup?.()
    cleanup = undefined
  })

  it('entries() is empty before any uploads', () => {
    const tg = new Telegram({ token: 'TEST', bot: STUB_BOT }).extend(mediaCacher())
    const env = createTestEnv(tg)

    cleanup = () => env.shutdown()

    expect(env.mediaCache!.entries().size).toBe(0)
  })

  it('caches file_id after a successful sendPhoto', async () => {
    const tg = new Telegram({ token: 'TEST', bot: STUB_BOT }).extend(mediaCacher())
    const env = createTestEnv(tg)

    cleanup = () => env.shutdown()

    await tg.api.sendPhoto({ chat_id: 42, photo: MediaSource.url('https://x/a.jpg') })

    const entries = env.mediaCache!.entries()

    expect(entries.size).toBe(1)

    const [[key, fileId]] = [...entries]

    expect((JSON.parse(key) as string[]).slice(0, 3)).toEqual(['sendPhoto', '42', 'https://x/a.jpg'])
    expect(typeof fileId).toBe('string')
  })

  it('second sendPhoto with the same source hits the cache (no extra entry)', async () => {
    const tg = new Telegram({ token: 'TEST', bot: STUB_BOT }).extend(mediaCacher())
    const env = createTestEnv(tg)

    cleanup = () => env.shutdown()

    await tg.api.sendPhoto({ chat_id: 42, photo: MediaSource.url('https://x/a.jpg') })
    await tg.api.sendPhoto({ chat_id: 42, photo: MediaSource.url('https://x/a.jpg') })

    const entries = env.mediaCache!.entries()

    expect(entries.size).toBe(1)
    expect(env.mediaCache!.hits).toBe(1)
    expect(env.mediaCache!.misses).toBe(1)
  })

  it('seed(key, fileId) pre-populates the cache', async () => {
    const tg = new Telegram({ token: 'TEST', bot: STUB_BOT }).extend(mediaCacher())
    const env = createTestEnv(tg)

    cleanup = () => env.shutdown()

    await tg.api.sendPhoto({ chat_id: 42, photo: MediaSource.url('https://x/seeded.jpg') })

    const [key] = [...env.mediaCache!.entries().keys()]

    await env.mediaCache!.clear()
    await env.mediaCache!.seed(key!, 'pre_fid')

    const entries = env.mediaCache!.entries()

    expect(entries.get(key)).toBe('pre_fid')

    await tg.api.sendPhoto({ chat_id: 42, photo: MediaSource.url('https://x/seeded.jpg') })

    expect(env.mediaCache!.hits).toBe(1)
    expect(env.mediaCache!.misses).toBe(1)
    expect(env.mediaCache!.entries().get(key!)).toBe('pre_fid')
  })

  it('clear() empties the cache', () => {
    const tg = new Telegram({ token: 'TEST', bot: STUB_BOT }).extend(mediaCacher())
    const env = createTestEnv(tg)

    cleanup = () => env.shutdown()

    env.mediaCache!.seed('a:1', 'fid_a')
    env.mediaCache!.seed('b:2', 'fid_b')

    expect(env.mediaCache!.entries().size).toBe(2)

    env.mediaCache!.clear()

    expect(env.mediaCache!.entries().size).toBe(0)
  })

  it('hits/misses counters reflect access patterns', async () => {
    const tg = new Telegram({ token: 'TEST', bot: STUB_BOT }).extend(mediaCacher())
    const env = createTestEnv(tg)

    cleanup = () => env.shutdown()

    expect(env.mediaCache!.hits).toBe(0)
    expect(env.mediaCache!.misses).toBe(0)

    // first send: miss
    await tg.api.sendPhoto({ chat_id: 1, photo: MediaSource.url('https://x/one.jpg') })

    expect(env.mediaCache!.misses).toBe(1)
    expect(env.mediaCache!.hits).toBe(0)

    // second send same source: hit
    await tg.api.sendPhoto({ chat_id: 1, photo: MediaSource.url('https://x/one.jpg') })

    expect(env.mediaCache!.misses).toBe(1)
    expect(env.mediaCache!.hits).toBe(1)

    // different source: miss
    await tg.api.sendPhoto({ chat_id: 1, photo: MediaSource.url('https://x/two.jpg') })

    expect(env.mediaCache!.misses).toBe(2)
    expect(env.mediaCache!.hits).toBe(1)
  })

  it('shutdown restores a reused storage so counters do not stack', async () => {
    const storage = new MemoryStorage<string>()
    const first = new Telegram({ token: 'TEST', bot: STUB_BOT }).extend(mediaCacher({ storage }))
    const firstEnv = createTestEnv(first)

    await firstEnv.shutdown()

    const second = new Telegram({ token: 'TEST', bot: STUB_BOT }).extend(mediaCacher({ storage }))
    const secondEnv = createTestEnv(second)

    cleanup = () => secondEnv.shutdown()

    await second.api.sendPhoto({ chat_id: 42, photo: MediaSource.url('https://x/a.jpg') })

    expect(secondEnv.mediaCache!.misses).toBe(1)
    expect(firstEnv.mediaCache!.misses).toBe(0)
  })

  it('seed and clear resolve once the storage is written', async () => {
    const storage = new MemoryStorage<string>()
    const tg = new Telegram({ token: 'TEST', bot: STUB_BOT }).extend(mediaCacher({ storage }))
    const env = createTestEnv(tg)

    cleanup = () => env.shutdown()

    await env.mediaCache!.seed('k', 'fid')
    await expect(storage.get('k')).resolves.toBe('fid')

    await env.mediaCache!.clear()
    await expect(storage.get('k')).resolves.toBeUndefined()
  })
})
