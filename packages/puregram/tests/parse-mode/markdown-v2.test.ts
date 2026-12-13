import { describe, it, expect } from 'vitest'

// eslint-disable-next-line import/no-relative-packages -- internal test helper, not part of public api
import { tdlibMarkdownV2 } from '../../../markup/tests/helpers/tdlib-markdown-v2'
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

describe('MarkdownV2 against the tdlib parser', () => {
  const samples = ['plain', '_*[]()~`>#+-=|{}.!', 'a\\b\\', '\\_\\*', 'C:\\dir\\', '😀 é\nx', '||x||', '__a__', '```']

  it('escape delivers any text verbatim', () => {
    for (const sample of samples) {
      expect(tdlibMarkdownV2(MarkdownV2.escape(sample)), sample).toEqual({ text: sample, entities: [] })
    }
  })

  it('wrappers deliver the text with a single entity of the right type', () => {
    const cases = [
      [(s: string) => MarkdownV2.bold(s), 'bold'],
      [(s: string) => MarkdownV2.italic(s), 'italic'],
      [(s: string) => MarkdownV2.underline(s), 'underline'],
      [(s: string) => MarkdownV2.strikethrough(s), 'strikethrough'],
      [(s: string) => MarkdownV2.spoiler(s), 'spoiler'],
      [(s: string) => MarkdownV2.code(s), 'code']
    ] as const

    for (const [wrap, type] of cases) {
      for (const sample of samples.filter(s => s !== '😀 é\nx' || type !== 'code')) {
        const delivered = tdlibMarkdownV2(wrap(sample))

        expect(delivered.text, `${type} ${sample}`).toBe(sample)
        expect(delivered.entities.map(e => [e.type, e.offset, e.length]), `${type} ${sample}`)
          .toEqual([[type, 0, [...sample].reduce((n, ch) => n + ch.length, 0)]])
      }
    }
  })

  it('url keeps the label and a target with parens and backslashes', () => {
    const delivered = tdlibMarkdownV2(MarkdownV2.url('a_b.', 'https://example.com/a(b)\\c'))

    expect(delivered.text).toBe('a_b.')
    expect(delivered.entities[0]?.url).toBe('https://example.com/a(b)\\c')
  })
})
