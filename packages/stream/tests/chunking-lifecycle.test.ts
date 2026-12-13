/* eslint-disable @typescript-eslint/require-await */
import { describe, expect, it } from 'vitest'

import { runStream, type StreamApi } from '../src/core'

function mockApi (failSendAt?: number) {
  const sent: Record<string, unknown>[] = []
  const api: StreamApi = {
    sendMessageDraft: async () => true,
    sendMessage: async (params) => {
      if (failSendAt !== undefined && sent.length + 1 === failSendAt) {
        throw new Error('boom')
      }

      sent.push(params)

      return { message_id: sent.length } as never
    }
  }

  return { api, sent }
}

async function * oneShot (text: string) {
  yield text
}

const base = { chatId: 1, draftIdOffset: 0, thinkingPlaceholder: false, editIntervalMs: 0 }

describe('chunk boundaries', () => {
  it('never splits a surrogate pair', async () => {
    const { api, sent } = mockApi()
    const text = 'a'.repeat(4095) + '😀' + 'b'

    await runStream(api, { ...base, source: oneShot(text) })

    const first = sent[0]?.text as string
    const last = first.charCodeAt(first.length - 1)

    expect(last >= 0xD800 && last <= 0xDBFF).toBe(false)
    expect(sent.map(m => m.text).join('')).toBe(text)
  })

  it('prefers a newline near the limit', async () => {
    const { api, sent } = mockApi()
    const text = 'a'.repeat(4000) + '\n' + 'b'.repeat(500)

    await runStream(api, { ...base, source: oneShot(text) })

    expect(sent[0]?.text).toBe('a'.repeat(4000) + '\n')
    expect(sent[1]?.text).toBe('b'.repeat(500))
  })

  it('does not fall back to a whitespace cut for rich markup', async () => {
    const { api, sent } = mockApi()
    const text = 'a'.repeat(30000) + ' ' + 'b'.repeat(5000)

    await runStream(api, { ...base, rich: 'html', source: oneShot(text) })

    const chunks = sent.map(m => (m.rich_message as { html: string }).html)

    expect(chunks[0]).toHaveLength(32768)
    expect(chunks.join('')).toBe(text)
  })

  it('does not cut inside markup when a newline is available', async () => {
    const { api, sent } = mockApi()
    const text = '*' + 'a'.repeat(3800) + '*\n' + '_' + 'b'.repeat(4200) + '_'

    await runStream(api, { ...base, parseMode: 'MarkdownV2', source: oneShot(text) })

    expect(sent[0]?.text).toBe('a'.repeat(3800) + '\n')
  }, 30_000)
})

describe('failure and abort lifecycle', () => {
  it('reports a failed chunk send and cancels the source', async () => {
    const { api } = mockApi(1)
    const errors: unknown[] = []
    let returned = false
    let pulled = 0
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator] () {
        return {
          async next () {
            pulled += 1
            await new Promise(resolve => setTimeout(resolve, 2))

            return { done: false, value: 'x'.repeat(2000) }
          },
          async return () {
            returned = true

            return { done: true, value: undefined }
          }
        }
      }
    }

    await expect(runStream(api, { ...base, source, onError: err => errors.push(err) })).rejects.toThrow('boom')

    const at = pulled

    await new Promise(resolve => setTimeout(resolve, 50))

    expect(errors).toHaveLength(1)
    expect(returned).toBe(true)
    expect(pulled).toBeLessThanOrEqual(at + 1)
  })

  it('reports a failed later chunk and returns the source exactly once', async () => {
    const { api, sent } = mockApi(2)
    const errors: unknown[] = []
    let returns = 0
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator] () {
        return {
          async next () {
            await new Promise(resolve => setTimeout(resolve, 2))

            return { done: false, value: 'y'.repeat(3000) }
          },
          async return () {
            returns += 1

            return { done: true, value: undefined }
          }
        }
      }
    }

    await expect(runStream(api, { ...base, source, onError: err => errors.push(err) })).rejects.toThrow('boom')

    expect(sent).toHaveLength(1)
    expect(errors).toHaveLength(1)
    expect(returns).toBe(1)
  })

  it('does not flush queued chunks when stopped without keepOnStop', async () => {
    const { api, sent } = mockApi()
    const stop = { chatId: 1, draftIds: new Set<number>(), stopped: false }
    const source = (async function * () {
      yield 'a'.repeat(5000)
      stop.stopped = true
      yield 'b'
    })()

    const result = await runStream(api, { ...base, source, stop })

    expect(result.stopped).toBe(true)
    expect(sent).toHaveLength(0)
  })

  it('flushes finalized chunks on abort so the output has no hole', async () => {
    const { api, sent } = mockApi()
    const controller = new AbortController()
    const source = (async function * () {
      yield 'a'.repeat(5000)
      controller.abort()
      await new Promise(resolve => setTimeout(resolve, 20))
      yield 'never'
    })()

    const result = await runStream(api, { ...base, source, signal: controller.signal })

    expect(result.aborted).toBe(true)
    expect(sent.map(m => m.text).join('')).toBe('a'.repeat(5000))
  })
})
