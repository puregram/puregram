import { describe, expect, it } from 'vitest'

import { WebApp } from '../src'

const TOKEN = '123456:SYNTHETIC-token_value-for-tests-only'

function sign (fields: [string, string][]) {
  const key = WebApp.generateSecretKey(TOKEN)
  const unsigned = new URLSearchParams(fields).toString()
  const hash = WebApp.generateInitDataHash(unsigned, key)

  return `${unsigned}&hash=${hash}`
}

describe('WebApp.validate against hostile initData', () => {
  it('rejects a signed payload extended with a shadowing duplicate', () => {
    const signed = sign([['auth_date', '1'], ['user', '{"id":1}']])

    expect(WebApp.validate({ initData: signed, token: TOKEN })).toBe(true)
    expect(WebApp.validate({ initData: `${signed}&user=%7B%22id%22%3A2%7D`, token: TOKEN })).toBe(false)
    expect(WebApp.validate({ initData: `user=%7B%22id%22%3A2%7D&${signed}`, token: TOKEN })).toBe(false)
  })

  it('rejects percent-encoded spellings of a duplicate name', () => {
    const signed = sign([['auth_date', '1']])

    expect(WebApp.validate({ initData: `${signed}&%61uth_date=2`, token: TOKEN })).toBe(false)
    expect(WebApp.validate({ initData: `${signed}&hash=00`, token: TOKEN })).toBe(false)
    expect(WebApp.validate({ initData: `${signed}&%68ash=00`, token: TOKEN })).toBe(false)
  })

  it('treats prototype-looking names as ordinary fields', () => {
    const signed = sign([['__proto__', 'x'], ['constructor', 'y'], ['auth_date', '1']])

    expect(WebApp.validate({ initData: signed, token: TOKEN })).toBe(true)
    expect(WebApp.validate({ initData: signed.replace('__proto__=x', '__proto__=z'), token: TOKEN })).toBe(false)
    expect(Object.getPrototypeOf(WebApp.parseInitData(signed))).toBe(Object.prototype)
    expect(({} as Record<string, unknown>).auth_date).toBeUndefined()
  })

  it('does not unicode-normalise signed values', () => {
    const signed = sign([['auth_date', '1'], ['first_name', 'é']])

    expect(WebApp.validate({ initData: signed, token: TOKEN })).toBe(true)
    expect(WebApp.validate({ initData: signed.replace('%C3%A9', 'e%CC%81'), token: TOKEN })).toBe(false)
  })

  it('rejects an uppercase or padded hash and a hash given as an empty value', () => {
    const signed = sign([['auth_date', '1']])
    const hash = /hash=([0-9a-f]+)$/.exec(signed)?.[1] as string

    expect(WebApp.validate({ initData: signed.replace(hash, hash.toUpperCase()), token: TOKEN })).toBe(false)
    expect(WebApp.validate({ initData: `${signed} `, token: TOKEN })).toBe(false)
    expect(WebApp.validate({ initData: signed.replace(hash, ''), token: TOKEN })).toBe(false)
  })

  it('expiry rejects auth_date spellings that Number() would accept', () => {
    for (const auth_date of ['1e12', '0x10', ' 5', '-1', '1.5', '']) {
      const signed = sign([['auth_date', auth_date]])

      expect(WebApp.validate({ initData: signed, token: TOKEN, expiresIn: 60 })).toBe(false)
    }
  })
})
