import { describe, it, expect } from 'vitest'

import type { Entity } from '../src/formatted'
import { Formatted } from '../src/formatted'
import { toMarkdown } from '../src/serializers/markdown'

import { tdlibMarkdownV2 } from './helpers/tdlib-markdown-v2'

const INLINE = ['bold', 'italic', 'underline', 'strikethrough', 'spoiler', 'text_link', 'code'] as const

function make (type: string, offset: number, length: number) {
  const entity = { type, offset, length } as Entity

  if (type === 'text_link') {
    entity.url = 'https://example.com/x_(y)'
  }

  return entity
}

function canonical (entities: readonly Entity[]) {
  const sorted = [...entities].sort((a, b) => a.type.localeCompare(b.type) || a.offset - b.offset)
  const out: Entity[] = []

  for (const e of sorted) {
    const last = out[out.length - 1]

    if (last !== undefined && last.type === e.type && last.url === e.url && last.offset + last.length >= e.offset) {
      last.length = Math.max(last.length, e.offset + e.length - last.offset)
    } else {
      out.push({ ...e })
    }
  }

  return out.map(e => JSON.stringify({ type: e.type, offset: e.offset, length: e.length, url: e.url })).sort()
}

function rng (seed: number) {
  let state = seed

  return () => {
    state = (state * 1664525 + 1013904223) >>> 0

    return state / 0x100000000
  }
}

const ALPHABET = ['a', 'b', '_', '__', '\\', '*', '.', '\n', '😀', 'é', '~', '|', ' ']

function randomText (next: () => number) {
  const length = 1 + Math.floor(next() * 7)

  return Array.from({ length }, () => ALPHABET[Math.floor(next() * ALPHABET.length)]).join('')
}

function randomEntities (next: () => number, text: string) {
  const units = [...text].length
  const entities: Entity[] = []
  const count = 1 + Math.floor(next() * 5)
  const bounds: number[] = [0]
  let at = 0

  for (const ch of text) {
    at += ch.length
    bounds.push(at)
  }

  for (let n = 0; n < count; n++) {
    const type = INLINE[Math.floor(next() * INLINE.length)] as string
    const a = Math.floor(next() * units)
    const b = a + 1 + Math.floor(next() * (units - a))
    const offset = bounds[a] as number
    const end = bounds[b] as number

    const clash = entities.some(e => e.type === type && offset < e.offset + e.length && e.offset < end)
    const crosses = entities.some((e) => {
      const eEnd = e.offset + e.length

      return offset < eEnd && e.offset < end && !(offset <= e.offset && eEnd <= end) && !(e.offset <= offset && end <= eEnd)
    })
    const insideCode = entities.some(e => e.type === 'code' && offset < e.offset + e.length && e.offset < end) || (type === 'code' && entities.length > 0)

    if (!clash && !crosses && !insideCode) {
      entities.push(make(type, offset, end - offset))
    }
  }

  return entities
}

describe('markdownv2 serializer against the tdlib parser', () => {
  it('emits italic around underline with a carriage return that telegram strips', () => {
    const f = new Formatted('a', [make('italic', 0, 1), make('underline', 0, 1)])
    const delivered = tdlibMarkdownV2(toMarkdown(f))

    expect(delivered.text).toBe('a')
    expect(canonical(delivered.entities)).toEqual(canonical(f.entities))
  })

  it('produces the documented empty-bold separator form', () => {
    const delivered = tdlibMarkdownV2('___italic underline_**__')

    expect(delivered.text).toBe('italic underline')
    expect(delivered.entities.map(e => e.type).sort()).toEqual(['italic', 'underline'])
  })

  it('delivers the intended entities for random nested sets', () => {
    const next = rng(11)

    for (let n = 0; n < 3000; n++) {
      const text = randomText(next)
      const entities = randomEntities(next, text)
      const f = new Formatted(text, entities)
      const source = toMarkdown(f)
      const delivered = tdlibMarkdownV2(source)

      expect(delivered.text, JSON.stringify(source)).toBe(text)
      expect(canonical(delivered.entities), JSON.stringify({ source, text, entities })).toEqual(canonical(entities))
    }
  })
})
