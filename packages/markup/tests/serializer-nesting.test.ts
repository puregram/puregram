import { describe, it, expect } from 'vitest'

import type { Entity } from '../src/formatted'
import { Formatted } from '../src/formatted'
import { html } from '../src/parsers/html'
import { md } from '../src/parsers/markdown'
import { toHtml } from '../src/serializers/html'
import { toMarkdown } from '../src/serializers/markdown'

const INLINE = ['bold', 'italic', 'underline', 'strikethrough', 'spoiler', 'text_link'] as const

function make (type: string, offset: number, length: number) {
  const entity = { type, offset, length } as Entity

  if (type === 'text_link') {
    entity.url = 'https://example.com/x'
  }

  return entity
}

function canonical (entities: readonly Entity[]) {
  return entities
    .map(e => JSON.stringify({ ...e, user: undefined }))
    .sort()
}

function mergeTouching (entities: readonly Entity[]) {
  const sorted = [...entities].sort((a, b) => a.type.localeCompare(b.type) || (a.url ?? '').localeCompare(b.url ?? '') || a.offset - b.offset)
  const out: Entity[] = []

  for (const e of sorted) {
    const last = out[out.length - 1]

    if (last !== undefined && last.type === e.type && last.url === e.url && last.offset + last.length >= e.offset) {
      last.length = Math.max(last.length, e.offset + e.length - last.offset)
    } else {
      out.push({ ...e })
    }
  }

  return canonical(out)
}

function rng (seed: number) {
  let state = seed

  return () => {
    state = (state * 1664525 + 1013904223) >>> 0

    return state / 0x100000000
  }
}

function randomText (next: () => number) {
  const alphabet = ['a', 'b', 'c', '_', '*', '.', '<', '&']
  const words = 1 + Math.floor(next() * 4)

  return Array.from({ length: words }, () => {
    const len = 1 + Math.floor(next() * 4)

    return Array.from({ length: len }, () => alphabet[Math.floor(next() * alphabet.length)]).join('')
  }).join(' ')
}

function randomEntities (next: () => number, text: string, laminar: boolean) {
  const entities: Entity[] = []
  const count = 1 + Math.floor(next() * 5)

  for (let n = 0; n < count; n++) {
    const type = INLINE[Math.floor(next() * INLINE.length)] as string
    const offset = Math.floor(next() * text.length)
    const length = 1 + Math.floor(next() * (text.length - offset))
    const end = offset + length

    const clash = entities.some((e) => {
      if (e.type !== type) {
        return false
      }

      return offset < e.offset + e.length && e.offset < end
    })

    const crosses = laminar && entities.some((e) => {
      const eEnd = e.offset + e.length

      return offset < eEnd && e.offset < end && !(offset <= e.offset && eEnd <= end) && !(e.offset <= offset && end <= eEnd)
    })

    if (!clash && !crosses) {
      entities.push(make(type, offset, length))
    }
  }

  return entities
}

describe('serializer nesting', () => {
  it('keeps a contained entity nested inside a blockquote', () => {
    const f = new Formatted('aaa bbb ccc', [
      { type: 'blockquote', offset: 0, length: 11 },
      { type: 'bold', offset: 4, length: 3 }
    ])

    expect(toMarkdown(f)).toBe('>aaa *bbb* ccc')
    expect(toHtml(f)).toBe('<blockquote>aaa <b>bbb</b> ccc</blockquote>')
    expect(md(toMarkdown(f))).toEqual(f)
    expect(html(toHtml(f))).toEqual(f)
  })

  it('keeps an expandable blockquote whole around inner styles', () => {
    const f = new Formatted('aaa bbb ccc', [
      { type: 'expandable_blockquote', offset: 0, length: 11 },
      { type: 'bold', offset: 4, length: 3 }
    ])

    expect(toMarkdown(f)).toBe('**>aaa *bbb* ccc||')
    expect(toHtml(f)).toBe('<blockquote expandable>aaa <b>bbb</b> ccc</blockquote>')
    expect(md(toMarkdown(f))).toEqual(f)
    expect(html(toHtml(f))).toEqual(f)
  })

  it('keeps a link whole around inner bold', () => {
    const f = new Formatted('aaa bbb ccc', [
      { type: 'text_link', offset: 0, length: 11, url: 'https://a.b' },
      { type: 'bold', offset: 4, length: 3 }
    ])

    expect(toMarkdown(f)).toBe('[aaa *bbb* ccc](https://a.b)')
    expect(toHtml(f)).toBe('<a href="https://a.b">aaa <b>bbb</b> ccc</a>')
  })

  it('splits only the entity that partially overlaps its container', () => {
    const f = new Formatted('abcdef', [
      { type: 'bold', offset: 0, length: 4 },
      { type: 'italic', offset: 2, length: 4 }
    ])

    expect(toHtml(f)).toBe('<b>ab<i>cd</i></b><i>ef</i>')
  })

  it('round-trips italic and underline over the same range', () => {
    for (const order of [['italic', 'underline'], ['underline', 'italic']] as const) {
      const f = new Formatted('a', order.map(type => make(type, 0, 1)))

      expect(canonical(md(toMarkdown(f)).entities)).toEqual(canonical(f.entities))
      expect(canonical(html(toHtml(f)).entities)).toEqual(canonical(f.entities))
    }
  })

  it('separates touching italic and underline delimiters with a carriage return', () => {
    const f = new Formatted('a', [make('italic', 0, 1), make('underline', 0, 1)])

    expect(toMarkdown(f)).toBe('_\r__a___')
    expect(canonical(md('___a_\r__').entities)).toEqual(canonical(f.entities))
  })

  it('round-trips random nested entity sets exactly', () => {
    const next = rng(7)

    for (let n = 0; n < 400; n++) {
      const text = randomText(next)
      const entities = randomEntities(next, text, true)
      const f = new Formatted(text, entities)

      expect(md(toMarkdown(f)).text).toBe(text)
      expect(canonical(md(toMarkdown(f)).entities), toMarkdown(f)).toEqual(canonical(entities))
      expect(html(toHtml(f)).text).toBe(text)
      expect(canonical(html(toHtml(f)).entities), toHtml(f)).toEqual(canonical(entities))
    }
  })

  it('round-trips random partially overlapping sets up to fragment merging', () => {
    const next = rng(11)

    for (let n = 0; n < 400; n++) {
      const text = randomText(next)
      const entities = randomEntities(next, text, false)
      const f = new Formatted(text, entities)

      expect(md(toMarkdown(f)).text).toBe(text)
      expect(mergeTouching(md(toMarkdown(f)).entities), toMarkdown(f)).toEqual(mergeTouching(entities))
      expect(html(toHtml(f)).text).toBe(text)
      expect(mergeTouching(html(toHtml(f)).entities), toHtml(f)).toEqual(mergeTouching(entities))
    }
  })

  it('wraps a whole-text quote around random inner styles', () => {
    const next = rng(23)

    for (let n = 0; n < 200; n++) {
      const text = randomText(next)
      const inner = randomEntities(next, text, true)

      for (const type of ['blockquote', 'expandable_blockquote']) {
        const entities = [make(type, 0, text.length), ...inner]
        const f = new Formatted(text, entities)

        expect(md(toMarkdown(f)).text).toBe(text)
        expect(canonical(md(toMarkdown(f)).entities), toMarkdown(f)).toEqual(canonical(entities))
        expect(canonical(html(toHtml(f)).entities), toHtml(f)).toEqual(canonical(entities))
      }
    }
  })
})
