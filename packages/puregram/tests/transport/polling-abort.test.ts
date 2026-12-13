import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { HttpClient } from '../../src/http/client'
import { Telegram } from '../../src/telegram'

/* eslint-disable @typescript-eslint/no-explicit-any */
const STUB_BOT = { id: 1, is_bot: true, first_name: 'stub', username: 'stubbot' } as any

interface Call {
  url: URL
  signal: AbortSignal
  resolve: (result: unknown) => void
  fail: (error: Error) => void
}

function hangingClient () {
  const calls: Call[] = []
  const client: HttpClient = {
    request: ({ url, init }) => new Promise((resolve, reject) => {
      const signal = init.signal as AbortSignal
      const call: Call = {
        url: new URL(url),
        signal,
        resolve: result => resolve({ status: 200, json: () => Promise.resolve({ ok: true, result }) }),
        fail: reject
      }

      calls.push(call)
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
    })
  }

  return { calls, client }
}

const message = (id: number) => ({
  update_id: id,
  message: { message_id: id, date: 0, chat: { id: 1, type: 'private' }, text: 'x' }
})

const flush = () => new Promise(resolve => setImmediate(resolve))

describe('polling abort', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not report the aborted long poll to onError hooks', async () => {
    const { calls, client } = hangingClient()
    const tg = new Telegram({ token: 'X', bot: STUB_BOT, httpClient: client })
    const seen: Error[] = []

    tg.useHook('onError', (error) => {
      seen.push(error)
    })

    await tg.startPolling()
    await flush()

    expect(calls).toHaveLength(1)

    await tg.shutdown()
    await flush()

    expect(seen).toEqual([])
  })

  it('aborts the open long poll on shutdown and leaves no timer armed', async () => {
    const { calls, client } = hangingClient()
    const tg = new Telegram({ token: 'X', bot: STUB_BOT, httpClient: client })

    await tg.startPolling()
    await flush()

    expect(calls).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(1)

    await tg.shutdown()
    await flush()

    expect(calls[0]!.signal.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(calls).toHaveLength(1)
  })

  it('does not retry the aborted request even when network retries are on', async () => {
    const { calls, client } = hangingClient()
    const tg = new Telegram({
      token: 'X',
      bot: STUB_BOT,
      httpClient: client,
      retryOnFloodWait: { on: ['network'], max: 3 }
    })

    await tg.startPolling()
    await flush()
    tg.stopPolling()
    await flush()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(calls).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels the apiWait sleep after a network error when polling stops', async () => {
    const { calls, client } = hangingClient()
    const tg = new Telegram({ token: 'X', bot: STUB_BOT, httpClient: client, apiWait: 5000 })

    await tg.startPolling()
    await flush()
    calls[0]!.fail(new Error('ECONNRESET'))
    await flush()

    expect(vi.getTimerCount()).toBe(1)

    tg.stopPolling()
    await flush()

    expect(vi.getTimerCount()).toBe(0)

    await vi.advanceTimersByTimeAsync(10_000)

    expect(calls).toHaveLength(1)
  })

  it('drops the aborted batch, keeps the offset, and redelivers on restart', async () => {
    const { calls, client } = hangingClient()
    const tg = new Telegram({ token: 'X', bot: STUB_BOT, httpClient: client })
    const received: number[] = []

    tg.onMessage((u) => {
      received.push((u as any).id)
    })

    await tg.startPolling()
    await flush()
    calls[0]!.resolve([message(1), message(2)])
    await flush()

    expect(received).toEqual([1, 2])
    expect(calls[1]!.url.searchParams.get('offset')).toBe('3')

    tg.stopPolling()
    await flush()

    expect(calls[1]!.signal.aborted).toBe(true)

    await tg.startPolling()
    await flush()

    expect(calls).toHaveLength(3)
    expect(calls[2]!.url.searchParams.get('offset')).toBe('3')
    expect(calls[2]!.signal.aborted).toBe(false)

    calls[2]!.resolve([message(3)])
    await flush()

    expect(received).toEqual([1, 2, 3])

    await tg.shutdown()
  })

  it('restart does not wait for the previous long poll to time out', async () => {
    const { calls, client } = hangingClient()
    const tg = new Telegram({ token: 'X', bot: STUB_BOT, httpClient: client })

    await tg.startPolling()
    await flush()
    tg.stopPolling()
    await tg.startPolling()
    await flush()

    expect(calls).toHaveLength(2)
    expect(calls.filter(call => !call.signal.aborted)).toHaveLength(1)

    await tg.shutdown()
  })

  it('never sends the abort signal to telegram as a parameter', async () => {
    const { calls, client } = hangingClient()
    const tg = new Telegram({ token: 'X', bot: STUB_BOT, httpClient: client })

    await tg.startPolling()
    await flush()

    expect([...calls[0]!.url.searchParams.keys()].sort()).toEqual(['allowed_updates', 'timeout'])

    await tg.shutdown()
  })
})
