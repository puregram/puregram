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

describe('MarkdownV2 remaining attributes', () => {
  it('escapes mention ids and emoji parts', () => {
    expect(MarkdownV2.mention('n', '1)\\')).toBe('[n](tg://user?id=1\\)\\\\)')
    expect(MarkdownV2.emoji('a.b', '1)')).toBe('![a\\.b](tg://emoji?id=1\\))')
  })

  it('strips invalid characters from the pre language', () => {
    expect(MarkdownV2.pre('x', 'ts\n`b')).toBe('```tsb\nx\n```')
    expect(MarkdownV2.pre('x', 'c++')).toBe('```c++\nx\n```')
  })
})
