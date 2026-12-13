/* eslint-disable @typescript-eslint/require-await */
import { EventEmitter } from 'node:events'

import { createTestEnv } from '@puregram/test'
import { ApiError, Telegram } from 'puregram'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fromBytes, fromOpenAI, fromSSE } from '../src/adapters'
import { runStream, type StreamApi, type StreamStopController } from '../src/core'
import { normalize } from '../src/normalize'
import { stream } from '../src/plugin'

const base = { chatId: 1, draftIdOffset: 0, thinkingPlaceholder: false }

const record = (extra: Partial<StreamApi> = {}) => {
  const drafts: Record<string, unknown>[] = []
  const sent: Record<string, unknown>[] = []
  const api: StreamApi = {
    sendMessageDraft: async (params) => {
      drafts.push(params)

      return true
    },
    sendMessage: async (params) => {
      sent.push(params)

      return { message_id: sent.length } as never
    },
    ...extra
  }

  return { api, drafts, sent }
}

const controller = () => ({ chatId: 1, draftIds: new Set<number>(), stopped: false } as StreamStopController)

const stalled = () => {
  const gate = Promise.withResolvers<void>()
  const state = { returned: false }
  const source = (async function * () {
    yield 'first '
    yield 'second '

    try {
      await gate.promise
    } finally {
      state.returned = true
    }
  })()

  return { source, state, gate }
}

describe('cancellation while the run waits out the edit interval', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('a stop settles the run at once and leaves no timer', async () => {
    const { api } = record()
    const stop = controller()
    const { source, gate } = stalled()
    const run = runStream(api, { ...base, source, stop, editIntervalMs: 60_000, maxEditBackoff: 600_000 })

    await vi.advanceTimersByTimeAsync(0)

    stop.stopped = true
    stop.onStop?.()

    const result = await Promise.race([run, vi.advanceTimersByTimeAsync(1).then(() => 'pending' as const)])

    expect(result).not.toBe('pending')
    expect(vi.getTimerCount()).toBe(0)

    gate.resolve()
  })

  it('an abort settles the run at once and leaves no timer', async () => {
    const { api } = record()
    const abort = new AbortController()
    const { source, gate } = stalled()
    const run = runStream(api, {
      ...base, source, signal: abort.signal, editIntervalMs: 60_000, maxEditBackoff: 600_000
    })

    await vi.advanceTimersByTimeAsync(0)
    abort.abort()

    const result = await Promise.race([run, vi.advanceTimersByTimeAsync(1).then(() => 'pending' as const)])

    expect(result).not.toBe('pending')
    expect(vi.getTimerCount()).toBe(0)

    gate.resolve()
  })

  it('does not call sendMessageDraft again before a 429 retry_after has elapsed', async () => {
    let calls = 0
    const { api, drafts } = record({
      sendMessageDraft: async () => {
        calls += 1

        throw new ApiError({
          ok: false, error_code: 429, description: 'Too Many Requests: retry after 5', parameters: { retry_after: 5 }
        })
      }
    })
    const gate = Promise.withResolvers<void>()
    const source = (async function * () {
      for (let i = 0; i < 40; i++) {
        yield 'x'

        await new Promise(resolve => setTimeout(resolve, 100))
      }

      gate.resolve()
    })()
    const errors: unknown[] = []
    const run = runStream(api, {
      ...base, source, editIntervalMs: 100, maxEditBackoff: 100_000, onError: e => errors.push(e)
    })

    await vi.advanceTimersByTimeAsync(4_000)

    expect(calls).toBe(1)

    await vi.advanceTimersByTimeAsync(2_000)

    expect(calls).toBeLessThanOrEqual(2)

    await vi.advanceTimersByTimeAsync(10_000)
    await run
    await gate.promise

    expect(drafts).toEqual([])
    expect(errors.length).toBe(calls)
  })
})

describe('cancelling a source that is stuck waiting for its next chunk', () => {
  const stuck = <T>(first: T) => {
    const state = { returned: 0 }
    const source: AsyncIterable<T> = {
      [Symbol.asyncIterator] () {
        let step = 0

        return {
          next: () => {
            step += 1

            return step === 1
              ? Promise.resolve({ value: first, done: false as const })
              : new Promise<IteratorResult<T>>(() => {})
          },
          return: () => {
            state.returned += 1

            return Promise.resolve({ value: undefined, done: true as const })
          }
        }
      }
    }

    return { source, state }
  }

  const stopAfterFirstDraft = async (source: AsyncIterable<string>) => {
    const stop = controller()
    const drafted = Promise.withResolvers<void>()
    const { api } = record({
      sendMessageDraft: async () => {
        drafted.resolve()

        return true
      }
    })
    const run = runStream(api, { ...base, source, stop, editIntervalMs: 0 })

    await drafted.promise

    stop.stopped = true
    stop.onStop?.()

    return run
  }

  it('closes a plain async iterable straight through normalize', async () => {
    const { source, state } = stuck('hello')

    await stopAfterFirstDraft(normalize(source))

    expect(state.returned).toBe(1)
  })

  it('closes an openai-shaped stream wrapped by fromOpenAI', async () => {
    const { source, state } = stuck({ choices: [{ delta: { content: 'hi' } }] })

    await stopAfterFirstDraft(normalize(fromOpenAI(source)))

    expect(state.returned).toBe(1)
  })

  it('cancels the underlying web stream so the producer is told to stop', async () => {
    const cancelled = Promise.withResolvers<unknown>()
    const web = new ReadableStream<string>({
      start (c) {
        c.enqueue('hello')
      },
      cancel (reason) {
        cancelled.resolve(reason)
      }
    })

    await stopAfterFirstDraft(normalize(web))
    await cancelled.promise
  })

  it('closes the byte source under fromBytes and fromSSE', async () => {
    for (const adapt of [fromBytes, (bytes: AsyncIterable<Uint8Array>) => fromSSE(bytes)]) {
      const { source, state } = stuck(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'))
      const adapted: AsyncIterable<unknown> = adapt(source)

      await stopAfterFirstDraft(normalize(adapted as AsyncIterable<string>))

      expect(state.returned).toBe(1)
    }
  })

  it('detaches every emitter listener and drops buffered text when the run is cancelled', async () => {
    const emitter = new EventEmitter()
    const source = normalize(emitter)
    const drafted = Promise.withResolvers<void>()
    const { api } = record({
      sendMessageDraft: async () => {
        drafted.resolve()

        return true
      }
    })
    const stop = controller()
    const run = runStream(api, { ...base, source, stop, editIntervalMs: 0 })

    expect(emitter.listenerCount('text')).toBe(1)

    emitter.emit('text', 'hello')
    await drafted.promise

    stop.stopped = true
    stop.onStop?.()
    await run

    expect(['text', 'end', 'error'].map(name => emitter.listenerCount(name))).toEqual([0, 0, 0])
  })
})

describe('cancellation before generation starts', () => {
  const tracked = () => {
    const state = { pulled: 0, returned: 0 }
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator] () {
        return {
          next: () => {
            state.pulled += 1

            return Promise.resolve({ value: 'x', done: false as const })
          },
          return: () => {
            state.returned += 1

            return Promise.resolve({ value: undefined, done: true as const })
          }
        }
      }
    }

    return { source, state }
  }

  it('an already aborted signal sends nothing and still returns the source', async () => {
    const { api, drafts, sent } = record()
    const { source, state } = tracked()
    const abort = new AbortController()

    abort.abort()

    const result = await runStream(api, { ...base, source, signal: abort.signal, editIntervalMs: 0 })

    expect(result).toMatchObject({ aborted: true, messages: [] })
    expect([drafts, sent]).toEqual([[], []])
    expect(state).toEqual({ pulled: 0, returned: 1 })
  })

  it('a controller stopped before the first pull sends nothing and returns the source', async () => {
    const { api, drafts, sent } = record()
    const { source, state } = tracked()
    const stop = controller()

    stop.stopped = true

    const result = await runStream(api, { ...base, source, stop, editIntervalMs: 0 })

    expect(result).toMatchObject({ stopped: true, messages: [] })
    expect([drafts, sent]).toEqual([[], []])
    expect(state).toEqual({ pulled: 0, returned: 1 })
  })
})

describe('failures', () => {
  it('a 429 on the final send cancels the source, reports once and leaves earlier chunks as sent', async () => {
    let n = 0
    const { api, sent } = record({
      sendMessage: async (params) => {
        n += 1

        if (n === 2) {
          throw new ApiError({
            ok: false, error_code: 429, description: 'Too Many Requests: retry after 3', parameters: { retry_after: 3 }
          })
        }

        sent.push(params)

        return { message_id: n } as never
      }
    })
    let returns = 0
    const errors: unknown[] = []
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator] () {
        let step = 0

        return {
          next: () => {
            step += 1

            return step === 1
              ? Promise.resolve({ value: 'a'.repeat(4096 * 2 + 10), done: false as const })
              : new Promise<IteratorResult<string>>(() => {})
          },
          return: () => {
            returns += 1

            return Promise.resolve({ value: undefined, done: true as const })
          }
        }
      }
    }

    const run = runStream(api, { ...base, source, editIntervalMs: 0, onError: e => errors.push(e) })

    await expect(run).rejects.toMatchObject({ code: 429, parameters: { retry_after: 3 } })

    expect(sent).toHaveLength(1)
    expect(errors).toHaveLength(1)
    expect(returns).toBe(1)
  })

  it('a source that throws after a rollover still flushes what was complete', async () => {
    const { api, sent } = record()
    const source = (async function * () {
      yield 'a'.repeat(5000)

      throw new Error('upstream died')
    })()

    await expect(runStream(api, { ...base, source, editIntervalMs: 0 })).rejects.toThrow('upstream died')

    expect(sent.map(m => (m.text as string).length)).toEqual([4096, 904])
  })

  it('a rich plus parseMode misuse throws before touching the source', async () => {
    const { api } = record()
    let touched = false
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator] () {
        touched = true

        return { next: async () => ({ value: undefined, done: true as const }) }
      }
    }

    await expect(runStream(api, { ...base, source, rich: true, parseMode: 'markdown' })).rejects.toThrow()
    expect(touched).toBe(false)
  })
})

describe('chunk boundaries', () => {
  const chunks = async (text: string, extra: Record<string, unknown> = {}) => {
    const { api, sent } = record()

    await runStream(api, {
      ...base,
      source: (async function * () {
        yield text
      })(),
      editIntervalMs: 0,
      ...extra
    })

    return sent.map(m => m.text as string)
  }

  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

  it.each([
    ['emoji', '😀'],
    ['zwj family', '👨‍👩‍👧‍👦'],
    ['flag', '🇷🇺'],
    ['combining acute', 'é'],
    ['skin tone', '👍🏽']
  ])('splits a long run of %s into lossless chunks within the limit', async (_name, unit) => {
    const text = unit.repeat(Math.ceil(9000 / unit.length))
    const parts = await chunks(text)

    expect(parts.join('')).toBe(text)

    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(4096)
      expect(lone.test(part)).toBe(false)
    }
  })

  it.each([
    ['zwj family', '👨‍👩‍👧‍👦'],
    ['flag', '🇷🇺'],
    ['combining acute', 'é'],
    ['skin tone', '👍🏽']
  ])('never cuts inside a grapheme cluster of %s', async (_name, unit) => {
    const lead = 'a'.repeat(4096 - Math.floor(unit.length / 2))
    const parts = await chunks(lead + unit + 'tail')
    const segmenter = new Intl.Segmenter()

    expect(parts.join('')).toBe(lead + unit + 'tail')

    for (const part of parts) {
      expect([...segmenter.segment(part)].map(s => s.segment).join('')).toBe(part)
    }

    const cluster = [...segmenter.segment(lead + unit + 'tail')].find(s => s.segment === unit)
    const boundary = parts[0]?.length as number

    expect(cluster !== undefined && (boundary <= cluster.index || boundary >= cluster.index + unit.length)).toBe(true)
  })

  it('splits rich messages at the rich cap and stays lossless', async () => {
    const text = '😀'.repeat(20_000)
    const { api, sent } = record()

    await runStream(api, {
      ...base,
      source: (async function * () {
        yield text
      })(),
      editIntervalMs: 0,
      rich: true
    })

    const parts = sent.map(m => (m.rich_message as { markdown: string }).markdown)

    expect(parts.length).toBe(2)
    expect(parts.join('')).toBe(text)
    expect(parts[0]?.length).toBeLessThanOrEqual(32_768)
  })

  it('markdown cut inside a span still delivers every character as plain text', async () => {
    const { api, sent } = record()
    const text = '**' + 'bold '.repeat(1100) + '**'

    await runStream(api, {
      ...base,
      source: (async function * () {
        yield text
      })(),
      editIntervalMs: 0,
      parseMode: 'markdown'
    })

    const joined = sent.map(m => m.text as string).join('')

    expect(sent.length).toBe(2)
    expect(joined.replace(/\s/g, '')).toBe(text.replace(/\s/g, ''))
    expect(sent.every(m => m.parse_mode === undefined)).toBe(true)
  })
})

describe('two bots streaming in one private chat at once', () => {
  const private1 = (id: number) => ({
    update_id: id,
    message: {
      message_id: 5,
      date: 0,
      chat: { id: 7, type: 'private' as const, first_name: 'u' },
      from: { id: 7, is_bot: false, first_name: 'u' },
      text: 'go'
    }
  })

  const makeBot = () => {
    const tg = new Telegram({ token: 'X' }).extend(stream())
    const env = createTestEnv(tg)
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    let result: Promise<{ stopped: boolean }> | undefined

    tg.onMessage((update) => {
      result = update.stream((async function * () {
        yield 'partial'

        await gate.promise
      })(), { canStop: true, keepOnStop: true, thinkingPlaceholder: false, editIntervalMs: 0 })
      started.resolve()
    })

    return { tg, env, gate, started, result: () => result as Promise<{ stopped: boolean }> }
  }

  it('a stop reported to one bot stops only that bot with identical draft ids', async () => {
    const a = makeBot()
    const b = makeBot()

    await Promise.all([a.env.inject(private1(1)), b.env.inject(private1(1))])
    await Promise.all([a.started.promise, b.started.promise])

    while (a.env.callsTo('sendMessageDraft').length === 0 || b.env.callsTo('sendMessageDraft').length === 0) {
      await new Promise(resolve => setImmediate(resolve))
    }

    const draftA = (a.env.callsTo('sendMessageDraft')[0] as { params: { draft_id: number } }).params.draft_id
    const draftB = (b.env.callsTo('sendMessageDraft')[0] as { params: { draft_id: number } }).params.draft_id

    expect(draftA).toBe(draftB)

    await a.env.inject({
      update_id: 2,
      stopped_message_generation: { chat: { id: 7, type: 'private', first_name: 'u' }, draft_id: draftA }
    })

    expect(a.tg.stream.active.map(r => r.stopped)).toEqual([true])
    expect(b.tg.stream.active.map(r => r.stopped)).toEqual([false])

    a.gate.resolve()
    b.gate.resolve()

    expect((await a.result()).stopped).toBe(true)
    expect((await b.result()).stopped).toBe(false)

    await Promise.all([a.env.shutdown(), b.env.shutdown()])
  })
})

describe('shutdown with a live stream', () => {
  it('returns the source, empties the registry and leaves no abort listener on the caller signal', async () => {
    const tg = new Telegram({ token: 'X' }).extend(stream())
    const env = createTestEnv(tg)
    const abort = new AbortController()
    const removed = vi.spyOn(abort.signal, 'removeEventListener')
    const state = { returned: false }
    const started = Promise.withResolvers<void>()
    let result: Promise<{ stopped: boolean }> | undefined

    await tg.start()

    tg.onMessage((update) => {
      result = update.stream((async function * () {
        try {
          while (true) {
            yield 'tick '
            started.resolve()

            await new Promise(resolve => setTimeout(resolve, 5))
          }
        } finally {
          state.returned = true
        }
      })(), { thinkingPlaceholder: false, editIntervalMs: 0, signal: abort.signal })
    })

    await env.inject({
      update_id: 1,
      message: {
        message_id: 3,
        date: 0,
        chat: { id: 9, type: 'private', first_name: 'u' },
        from: { id: 9, is_bot: false, first_name: 'u' },
        text: 'go'
      }
    })
    await started.promise

    expect(tg.stream.active).toHaveLength(1)

    await env.shutdown()

    expect((await result)?.stopped).toBe(true)
    expect(tg.stream.active).toEqual([])
    await vi.waitFor(() => expect(state.returned).toBe(true))
    expect(removed.mock.calls.filter(([type]) => type === 'abort')).toHaveLength(1)
  })
})
