import { MemoryStorage } from '@puregram/storage'
import { MediaSource, MediaSourceType, type RequestContext, type Telegram } from 'puregram'
import { beforeEach, describe, expect, it } from 'vitest'

import { mediaCacher, type MediaCacherExtension } from '../src/cacher'

type Hook = (ctx: unknown, next: () => Promise<void>) => unknown

interface MockTg {
  tg: Telegram
  run: (name: string, ctx: unknown) => Promise<void>
}

function mockTg () {
  const hooks: Record<string, Hook[]> = { onBeforeRequest: [], onResponseIntercept: [] }
  const tg = {
    useHook (name: string, fn: Hook) {
      const bucket = hooks[name]

      if (bucket !== undefined) {
        bucket.push(fn)
      }

      return tg
    }
  } as unknown as Telegram

  const noop = () => Promise.resolve()

  return {
    tg,
    run: async (name: string, ctx: unknown) => {
      const bucket = hooks[name] ?? []

      for (const h of bucket) {
        await h(ctx, noop)
      }
    }
  } satisfies MockTg
}

function setup (storage = new MemoryStorage<string>()) {
  const fixture = mockTg()
  const ext = mediaCacher({ storage }).install(fixture.tg) as MediaCacherExtension

  return { ...fixture, storage, ext }
}

describe('mediaCacher plugin', () => {
  let env: ReturnType<typeof setup>

  beforeEach(() => {
    env = setup()
  })

  it('cache miss on first send leaves params untouched and persists file_id from response', async () => {
    const ctx: RequestContext = {
      method: 'sendPhoto',
      params: { chat_id: 42, photo: MediaSource.path('/tmp/a.jpg') }
    }

    await env.run('onBeforeRequest', ctx)

    expect(ctx.params!.photo).toMatchObject({ type: MediaSourceType.Path, value: '/tmp/a.jpg' })

    ctx.json = { ok: true, result: { photo: [{ file_id: 'small' }, { file_id: 'large' }] } }
    await env.run('onResponseIntercept', ctx)

    expect(await env.storage.get('["sendPhoto","42","/tmp/a.jpg"]')).toBe('large')
  })

  it('cache hit on second send replaces media with MediaSource.fileId', async () => {
    await env.storage.set('["sendPhoto","42","/tmp/a.jpg"]', 'cached_id')

    const ctx: RequestContext = {
      method: 'sendPhoto',
      params: { chat_id: 42, photo: MediaSource.path('/tmp/a.jpg', { filename: 'a.jpg' }) }
    }

    await env.run('onBeforeRequest', ctx)

    expect(ctx.params!.photo).toEqual({
      type: MediaSourceType.FileId,
      value: 'cached_id',
      filename: 'a.jpg'
    })
  })

  it('animation responses come back as document — extract file_id from there', async () => {
    const ctx: RequestContext = {
      method: 'sendAnimation',
      params: { chat_id: 7, animation: MediaSource.url('https://x/a.gif') }
    }

    await env.run('onBeforeRequest', ctx)
    ctx.json = { ok: true, result: { document: { file_id: 'anim_id' } } }
    await env.run('onResponseIntercept', ctx)

    expect(await env.storage.get('["sendAnimation","7","https://x/a.gif"]')).toBe('anim_id')
  })

  it('caches voice uploads and reuses the file_id', async () => {
    const first: RequestContext = {
      method: 'sendVoice',
      params: { chat_id: 9, voice: MediaSource.path('/tmp/v.ogg') }
    }

    await env.run('onBeforeRequest', first)
    first.json = { ok: true, result: { voice: { file_id: 'voice_id' } } }
    await env.run('onResponseIntercept', first)

    const second: RequestContext = {
      method: 'sendVoice',
      params: { chat_id: 9, voice: MediaSource.path('/tmp/v.ogg') }
    }

    await env.run('onBeforeRequest', second)

    expect(second.params!.voice).toMatchObject({ type: MediaSourceType.FileId, value: 'voice_id' })
  })

  it('skips caching for non-Path/Url media (e.g. fileId, buffer)', async () => {
    const ctx: RequestContext = {
      method: 'sendPhoto',
      params: { chat_id: 1, photo: MediaSource.fileId('already_cached') }
    }

    await env.run('onBeforeRequest', ctx)
    ctx.json = { ok: true, result: { photo: [{ file_id: 'response_id' }] } }
    await env.run('onResponseIntercept', ctx)

    expect(await env.ext.get('sendPhoto', '1', 'already_cached')).toBeUndefined()
  })

  it('does nothing when method is not in the upload map', async () => {
    const ctx: RequestContext = {
      method: 'sendMessage',
      params: { chat_id: 1, text: 'hi' }
    }

    await env.run('onBeforeRequest', ctx)
    await env.run('onResponseIntercept', ctx)

    expect(await env.ext.get('sendPhoto', '1', 'hi')).toBeUndefined()
  })

  it.each([
    ['a raw file_id string', { chat_id: 1, photo: 'raw-string-id' }],
    ['a missing media param', { chat_id: 1 }]
  ])('passes %s through untouched', async (_name, params) => {
    const ctx: RequestContext = { method: 'sendPhoto', params: { ...params } }

    await env.run('onBeforeRequest', ctx)

    expect(ctx.params).toEqual(params)
  })

  it('does not persist when response is not ok', async () => {
    const ctx: RequestContext = {
      method: 'sendPhoto',
      params: { chat_id: 1, photo: MediaSource.path('/tmp/x.jpg') }
    }

    await env.run('onBeforeRequest', ctx)
    ctx.json = { ok: false, error_code: 400, description: 'bad request' }
    await env.run('onResponseIntercept', ctx)

    expect(await env.ext.get('sendPhoto', '1', '/tmp/x.jpg')).toBeUndefined()
  })

  it.each([undefined, 42])('skips callback-only replies with ignored chat id %s', async (chatId) => {
    await env.storage.set('["sendPhoto","42","/tmp/a.jpg"]', 'cached_id')

    const ctx: RequestContext = {
      method: 'sendPhoto',
      params: {
        ...(chatId === undefined ? {} : { chat_id: chatId }),
        photo: MediaSource.path('/tmp/a.jpg'),
        ephemeral_message_parameters: { callback_query_id: 'inline_q' }
      }
    }

    await env.run('onBeforeRequest', ctx)
    expect(ctx.params!.photo).toMatchObject({ type: MediaSourceType.Path })

    ctx.json = { ok: true, result: { photo: [{ file_id: 'new_id' }] } }
    await env.run('onResponseIntercept', ctx)
    expect(await env.storage.get('["sendPhoto","42","/tmp/a.jpg"]')).toBe('cached_id')
    expect(await env.storage.get('["sendPhoto","undefined","/tmp/a.jpg"]')).toBeUndefined()
  })

  it('still caches receiver-targeted ephemeral media by chat', async () => {
    await env.storage.set('["sendPhoto","42","/tmp/a.jpg"]', 'cached_id')

    const ctx: RequestContext = {
      method: 'sendPhoto',
      params: {
        chat_id: 42,
        photo: MediaSource.path('/tmp/a.jpg'),
        ephemeral_message_parameters: { receiver_user_id: 5, callback_query_id: 'q' }
      }
    }

    await env.run('onBeforeRequest', ctx)
    expect(ctx.params!.photo).toMatchObject({ type: MediaSourceType.FileId, value: 'cached_id' })
  })
})

describe('mediaCacher across upload methods', () => {
  it('reuses a file_id only for the method that produced it', async () => {
    const env = setup()
    const send = async (method: string, key: string, result: unknown) => {
      const ctx: RequestContext = { method, params: { chat_id: 42, [key]: MediaSource.path('/tmp/a.jpg') } }

      await env.run('onBeforeRequest', ctx)

      const reused = (ctx.params![key] as { type: MediaSourceType }).type === MediaSourceType.FileId

      ctx.json = { ok: true, result }
      await env.run('onResponseIntercept', ctx)

      return { reused, ctx }
    }

    expect((await send('sendPhoto', 'photo', { photo: [{ file_id: 'photo_id' }] })).reused).toBe(false)
    expect((await send('sendDocument', 'document', { document: { file_id: 'doc_id' } })).reused).toBe(false)

    const photo = await send('sendPhoto', 'photo', { photo: [{ file_id: 'x' }] })
    const doc = await send('sendDocument', 'document', { document: { file_id: 'y' } })

    expect(photo.reused).toBe(true)
    expect(photo.ctx.params!.photo).toMatchObject({ value: 'photo_id' })
    expect(doc.reused).toBe(true)
    expect(doc.ctx.params!.document).toMatchObject({ value: 'doc_id' })
  })
})

describe('mediaCacher extension', () => {
  it('exposes get / invalidate / storage on the install return', async () => {
    const env = setup()

    await env.storage.set('["sendPhoto","chat","src"]', 'photo_id')
    await env.storage.set('["sendDocument","chat","src"]', 'document_id')

    expect(await env.ext.get('sendPhoto', 'chat', 'src')).toBe('photo_id')

    await env.ext.invalidate('sendPhoto', 'chat', 'src')

    expect(await env.ext.get('sendPhoto', 'chat', 'src')).toBeUndefined()
    expect(await env.ext.get('sendDocument', 'chat', 'src')).toBe('document_id')
    expect(env.ext.storage).toBe(env.storage)
  })
})

describe('mediaCacher bot scope', () => {
  const tgWithToken = (token: string) => {
    const fixture = mockTg()

    ;(fixture.tg as unknown as { options: { token: string } }).options = { token }

    return fixture
  }

  const send = async (fixture: ReturnType<typeof mockTg>, fileId: string) => {
    const ctx: RequestContext = {
      method: 'sendPhoto',
      params: { chat_id: 1, photo: MediaSource.path('/tmp/a.jpg') }
    }

    await fixture.run('onBeforeRequest', ctx)

    const sent = ctx.params?.photo as { type: string, value: string }

    ctx.json = { ok: true, result: { photo: [{ file_id: fileId }] } }
    await fixture.run('onResponseIntercept', ctx)

    return sent
  }

  it('does not share entries between bots on one storage', async () => {
    const storage = new MemoryStorage<string>()
    const a = tgWithToken('111:AAA')
    const b = tgWithToken('222:BBB')
    const extA = mediaCacher({ storage }).install(a.tg) as MediaCacherExtension
    const extB = mediaCacher({ storage }).install(b.tg) as MediaCacherExtension

    await send(a, 'fid_a')
    const sentB = await send(b, 'fid_b')

    expect(sentB.type).toBe(MediaSourceType.Path)
    expect(await extA.get('sendPhoto', '1', '/tmp/a.jpg')).toBe('fid_a')
    expect(await extB.get('sendPhoto', '1', '/tmp/a.jpg')).toBe('fid_b')

    await extA.invalidate('sendPhoto', '1', '/tmp/a.jpg')

    expect(await extA.get('sendPhoto', '1', '/tmp/a.jpg')).toBeUndefined()
    expect(await extB.get('sendPhoto', '1', '/tmp/a.jpg')).toBe('fid_b')
  })

  it('hashes a token without a numeric prefix instead of storing it', async () => {
    const storage = new MemoryStorage<string>()
    const a = tgWithToken('not-numeric:secret')

    mediaCacher({ storage }).install(a.tg)
    await send(a, 'fid')

    const keys: string[] = []

    for await (const key of storage.keys?.() ?? []) {
      keys.push(key)
    }

    expect(keys).toHaveLength(1)
    expect(keys[0]).not.toContain('secret')
    expect(JSON.parse(keys[0] ?? '[]')).toHaveLength(4)
  })

  it('honours an explicit namespace over the bot id', async () => {
    const storage = new MemoryStorage<string>()
    const a = tgWithToken('111:AAA')
    const b = tgWithToken('222:BBB')

    mediaCacher({ storage, namespace: 'shared' }).install(a.tg)
    mediaCacher({ storage, namespace: 'shared' }).install(b.tg)

    await send(a, 'fid_shared')
    const sentB = await send(b, 'unused')

    expect(sentB.type).toBe(MediaSourceType.FileId)
    expect(sentB.value).toBe('fid_shared')
  })
})
