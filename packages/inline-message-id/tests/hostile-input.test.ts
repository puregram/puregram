import { describe, expect, it } from 'vitest'

import { InlineMessageIdParseError, parseInlineMessageId } from '../src'

describe('hostile inline message ids', () => {
  const inputs = ['', ' ', '=', '====', '\u0000', 'A'.repeat(5_000_000), '-_-_-_', '%%%%', 'é'.repeat(100), '__proto__']

  it('fail with the parse error only, in bounded time', () => {
    const started = Date.now()

    for (const input of inputs) {
      try {
        parseInlineMessageId(input)
      } catch (error) {
        expect(error).toBeInstanceOf(InlineMessageIdParseError)
      }
    }

    expect(Date.now() - started).toBeLessThan(3000)
  })
})
