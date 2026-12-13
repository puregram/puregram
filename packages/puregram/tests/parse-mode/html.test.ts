import { describe, it, expect } from 'vitest'

import { HTML } from '../../src/parse-mode'

describe('HTML', () => {
  it('escapes special chars', () => {
    expect(HTML.escape('<script>')).toBe('&lt;script&gt;')
    expect(HTML.escape('a&b')).toBe('a&amp;b')
  })
  it('bold wraps in b tags', () => {
    expect(HTML.bold('<x>')).toBe('<b>&lt;x&gt;</b>')
  })
  it('escape=false skips escape', () => {
    expect(HTML.bold('<b>x</b>', false)).toBe('<b><b>x</b></b>')
  })
})

describe('HTML attribute escaping', () => {
  it('escapes quotes and markup in url links', () => {
    expect(HTML.url('t', 'http://a"><b>x</b><a href="')).toBe(
      '<a href="http://a&quot;&gt;&lt;b&gt;x&lt;/b&gt;&lt;a href=&quot;">t</a>'
    )
  })

  it('escapes pre language, mention id and emoji attributes', () => {
    expect(HTML.pre('x', 'a"><b>')).not.toContain('<b>')
    expect(HTML.mention('n', '1"><b>')).not.toContain('<b>')
    expect(HTML.emoji('e<', '1"><b>')).toBe('<tg-emoji emoji-id="1&quot;&gt;&lt;b&gt;">e&lt;</tg-emoji>')
  })
})
