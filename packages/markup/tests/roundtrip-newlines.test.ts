import { describe, it, expect } from 'vitest'

import { bold, italic, underline, strikethrough, spoiler, code, link, customEmoji, time, blockquote, expandableBlockquote, pre } from '../src/builders'
import { MarkupParseError } from '../src/error'
import type { Entity, Formatted } from '../src/formatted'
import { html } from '../src/parsers/html'
import { md } from '../src/parsers/markdown'

const canonical = (entities: readonly Entity[]) => [...entities].sort((a, b) => a.offset - b.offset || b.length - a.length || a.type.localeCompare(b.type))

const cases: Record<string, () => Formatted> = {
  bold: () => bold('first\nsecond'),
  italic: () => italic('first\nsecond'),
  underline: () => underline('first\nsecond'),
  strikethrough: () => strikethrough('first\nsecond'),
  spoiler: () => spoiler('first\nsecond'),
  code: () => code('first\nsecond'),
  link: () => link('first\nsecond', 'https://example.com'),
  customEmoji: () => customEmoji('a\nb', '123'),
  time: () => time('a\nb', 1700000000),
  nested: () => bold(italic('a\nb'), ' c\nd'),
  nestedWrap: () => bold.italic('a\nb\n\nc'),
  mixed: () => bold('x\ny'),
  quote: () => blockquote('a\nb'),
  expandable: () => expandableBlockquote('a\nb'),
  pre: () => pre('a\nb', 'ts')
}

describe('newline round trips', () => {
  for (const [name, make] of Object.entries(cases)) {
    it(`markdown: ${name}`, () => {
      const f = make()
      const back = md(f.toMarkdown())

      expect(back.text).toBe(f.text)
      expect(canonical(back.entities)).toEqual(canonical(f.entities))
    })

    it(`html: ${name}`, () => {
      const f = make()
      const back = html(f.toHtml())

      expect(back.text).toBe(f.text)
      expect(canonical(back.entities)).toEqual(canonical(f.entities))
    })
  }

  it('bold across a newline is a single entity', () => {
    const back = md(bold('first\nsecond').toMarkdown())

    expect(back.text).toBe('first\nsecond')
    expect(back.entities).toEqual([{ type: 'bold', offset: 0, length: 12 }])
  })

  it('keeps quote and fence boundaries after a styled paragraph', () => {
    const back = md('*a\nb*\n>q\n```\nx\n```\nz')

    expect(back.text).toBe('a\nb\nq\nx\nz')
    expect(back.entities.map(e => e.type).sort()).toEqual(['blockquote', 'bold', 'pre'])
  })
})

describe('multi-line paragraph errors', () => {
  it('rejects unmatched markers that span lines', () => {
    expect(() => md('*a\nb')).toThrow(MarkupParseError)
    expect(() => md('a\n`b\nc')).toThrow(MarkupParseError)
    expect(() => md('a\n*b\n>c*')).toThrow(MarkupParseError)
    expect(() => md('a\n*b\n```\nc*')).toThrow(MarkupParseError)
  })

  it('reports document-absolute offsets', () => {
    expect(() => md('>q\n*b')).toThrow(expect.objectContaining({ offset: 3, source: '>q\n*b' }))
    expect(() => md('a\nb\n*c\nd')).toThrow(expect.objectContaining({ offset: 4 }))
  })

  it('parses crlf input', () => {
    const f = md('*a\r\nb*')

    expect(f.text).toBe('a\nb')
    expect(f.entities).toEqual([{ type: 'bold', offset: 0, length: 3 }])
  })

  it('keeps an escaped > inside a multi-line bold', () => {
    const f = md('*a\n\\>b*')

    expect(f.text).toBe('a\n>b')
    expect(f.entities).toEqual([{ type: 'bold', offset: 0, length: 4 }])
  })
})
