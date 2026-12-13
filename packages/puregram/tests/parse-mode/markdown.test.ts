import { describe, it, expect } from 'vitest'

import { Markdown } from '../../src/parse-mode'

import { tdlibLegacyMarkdown } from './tdlib-legacy-markdown'

describe('Markdown (legacy)', () => {
  it('leaves backslashes alone and escapes the four special chars', () => {
    expect(Markdown.escape('C:\\dir')).toBe('C:\\dir')
    expect(Markdown.escape('a\\*_[`')).toBe('a\\\\*\\_\\[\\`')
  })

  it('percent-encodes closing parens in link urls', () => {
    expect(Markdown.url('t', 'http://a.b/c_(d)')).toBe('[t](http://a.b/c_(d%29)')
  })
})

describe('Markdown (legacy) against the tdlib parser', () => {
  const samples = ['plain', 'a*b', '*', '**', '_a_b_', 'x_y*z`w[v]u', 'C:\\dir\\_x', '\\', 'a\\*', '😀*é_', 'a]b', ']', '[a]', 'a b']

  it('escape delivers any text verbatim', () => {
    for (const sample of samples) {
      expect(tdlibLegacyMarkdown(Markdown.escape(sample)), sample).toEqual({ text: sample, entities: [] })
    }
  })

  it('bold and italic split around their delimiter instead of escaping inside the entity', () => {
    expect(Markdown.bold('2*2=4')).toBe('*2*\\**2=4*')
    expect(Markdown.italic('snake_case')).toBe('_snake_\\__case_')

    for (const sample of samples.filter(s => !s.includes('\\'))) {
      const bold = tdlibLegacyMarkdown(Markdown.bold(sample))
      const italic = tdlibLegacyMarkdown(Markdown.italic(sample))

      expect(bold.text, sample).toBe(sample)
      expect(italic.text, sample).toBe(sample)
      expect(bold.entities.every(e => e.type === 'bold'), sample).toBe(true)
      expect(italic.entities.every(e => e.type === 'italic'), sample).toBe(true)
      expect(bold.entities.reduce((sum, e) => sum + e.length, 0), sample).toBe(sample.replace(/\*/g, '').length)
    }
  })

  it('code splits around backticks', () => {
    expect(Markdown.code('a`b')).toBe('`a`\\``b`')
    expect(tdlibLegacyMarkdown(Markdown.code('a`b')).text).toBe('a`b')
  })

  it('url and mention keep the label verbatim', () => {
    expect(tdlibLegacyMarkdown(Markdown.url('a[b', 'http://x.y/z_(w%29')).text).toBe('a[b')
    expect(tdlibLegacyMarkdown(Markdown.url('a]b', 'http://x.y')).text).toBe('a]b')
    expect(tdlibLegacyMarkdown(Markdown.mention('a[b', 7)).entities[0]?.url).toBe('tg://user?id=7')
  })
})
