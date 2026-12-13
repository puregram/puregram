import { describe, expect, it } from 'vitest'

import { parseFileId, parseFileUniqueId } from '../src'

const rand = (seed: number) => {
  let state = seed

  return () => {
    state = (state * 1664525 + 1013904223) >>> 0

    return state / 0x100000000
  }
}

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_=+/ \u0000é'

describe('hostile identifiers fail with typed errors in bounded time', () => {
  it('random strings never throw anything but a parse error', () => {
    const next = rand(1)
    const started = Date.now()

    for (let i = 0; i < 3000; i++) {
      const length = Math.floor(next() * 200)
      let text = ''

      for (let j = 0; j < length; j++) {
        text += alphabet[Math.floor(next() * alphabet.length)]
      }

      for (const parse of [parseFileId, parseFileUniqueId]) {
        try {
          parse(text)
        } catch (error) {
          expect((error as Error).name).toMatch(/Error$/)
          expect(error).not.toBeInstanceOf(TypeError)
          expect(error).not.toBeInstanceOf(RangeError)
        }
      }
    }

    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('huge inputs are rejected without hanging', () => {
    const started = Date.now()

    for (const parse of [parseFileId, parseFileUniqueId]) {
      try {
        parse('A'.repeat(5_000_000))
      } catch (error) {
        expect(error).not.toBeInstanceOf(RangeError)
      }
    }

    expect(Date.now() - started).toBeLessThan(5000)
  })
})
