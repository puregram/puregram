import { describe, it, expect } from 'vitest'

import { MarkdownV2 } from '../../src/parse-mode'

describe('MarkdownV2', () => {
  it('escapes reserved chars', () => {
    const escaped = MarkdownV2.escape('hello.world!')

    expect(escaped).toContain('\\.')
    expect(escaped).toContain('\\!')
  })
  it('bold wraps in *', () => {
    expect(MarkdownV2.bold('hi')).toBe('*hi*')
  })
})

describe('MarkdownV2 backslash escaping', () => {
  it('escapes the backslash first so user escapes cannot leak', () => {
    expect(MarkdownV2.escape('a\\*b\\')).toBe('a\\\\\\*b\\\\')
  })

  it('escapes only backticks and backslashes inside code and pre', () => {
    expect(MarkdownV2.code('a.b\\`')).toBe('`a.b\\\\\\``')
    expect(MarkdownV2.pre('x-y\\', 'ts')).toBe('```ts\nx-y\\\\\n```')
  })

  it('escapes parens and backslashes inside link urls', () => {
    expect(MarkdownV2.url('t', 'http://a.b/c)d\\')).toBe('[t](http://a.b/c\\)d\\\\)')
  })
})
