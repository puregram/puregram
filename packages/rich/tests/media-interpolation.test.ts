import { describe, expect, it } from 'vitest'

import { rich } from '../src/namespace'

const blocksOf = (message: { toInputRichMessage: () => unknown }) =>
  (message.toInputRichMessage() as { blocks: unknown[] }).blocks

describe('interpolated markdown media urls', () => {
  const urls = {
    'https://example.com/clip.mp4': 'video',
    'https://example.com/song.mp3': 'audio',
    'https://example.com/report.pdf': 'document',
    'https://example.com/pic.png': 'photo'
  } as const

  for (const [url, kind] of Object.entries(urls)) {
    it(`${kind}: literal and interpolated agree`, () => {
      const literal = blocksOf(rich.md(`![](${url})`))
      const interpolated = blocksOf(rich.md`![](${url})`)

      expect(literal[0]).toMatchObject({ type: kind })
      expect(interpolated).toEqual(literal)
    })

    it(`${kind}: captions agree`, () => {
      const literal = blocksOf(rich.md(`![](${url} "a *cap*")`))
      const interpolated = blocksOf(rich.md`![](${url} "a *cap*")`)

      expect(interpolated).toEqual(literal)
    })
  }

  it('infers from a partially interpolated url', () => {
    const ext = 'mp4'

    expect(blocksOf(rich.md`![](https://example.com/a.${ext})`)).toEqual(blocksOf(rich.md('![](https://example.com/a.mp4)')))
  })

  it('infers inside a blockquote', () => {
    const url = 'https://example.com/clip.mp4'

    expect(blocksOf(rich.md`> ![](${url})`)).toEqual(blocksOf(rich.md(`> ![](${url})`)))
  })

  it('keeps the kind of explicit html media tags', () => {
    const video = 'https://example.com/clip.mp4'
    const photo = 'https://example.com/pic.png'

    expect(blocksOf(rich.html`<img src="${video}"/>`)[0]).toMatchObject({ type: 'photo' })
    expect(blocksOf(rich.html`<video src="${photo}"></video>`)[0]).toMatchObject({ type: 'video' })
    expect(blocksOf(rich.html`<audio src="${photo}"></audio>`)[0]).toMatchObject({ type: 'audio' })
    expect(blocksOf(rich.html`<img src="${video}"/>`)).toEqual(blocksOf(rich.html(`<img src="${video}"/>`)))
  })
})

describe('interpolated tg:// media urls', () => {
  it('agrees with the literal form', () => {
    const url = 'tg://photo?id=1'

    expect(() => rich.md(`![](${url})`)).toThrow(/media must be its own block/)
    expect(() => rich.md`![](${url})`).toThrow(/media must be its own block/)
    expect(blocksOf(rich.md.lenient`![](${url})`)).toEqual(blocksOf(rich.md.lenient(`![](${url})`)))
  })

  it('keeps tg://emoji inline', () => {
    const url = 'tg://emoji?id=1'

    expect(blocksOf(rich.md`![](${url})`)).toEqual(blocksOf(rich.md(`![](${url})`)))
  })

  it('keeps the alt text and caption of tg:// images', () => {
    const emoji = 'tg://emoji?id=5'
    const time = 'tg://time?unix=5'

    expect(blocksOf(rich.md`![ab](${emoji})`)).toEqual(blocksOf(rich.md(`![ab](${emoji})`)))
    expect(blocksOf(rich.md`![ab](${time})`)).toEqual(blocksOf(rich.md(`![ab](${time})`)))
    expect(blocksOf(rich.md`![a${'b'}](${emoji})`)).toEqual(blocksOf(rich.md(`![ab](${emoji})`)))
  })

  it('does not let a tg:// url break out of the image syntax', () => {
    const url = 'tg://emoji?id=5) **x**'

    expect(JSON.stringify(blocksOf(rich.md.lenient`![a](${url})`))).not.toContain('"bold"')
  })

  it('resolves tg:// img src in html like the literal form', () => {
    const emoji = 'tg://emoji?id=4'

    expect(blocksOf(rich.html`<img src="${emoji}" alt="x"/>`)).toEqual(blocksOf(rich.html(`<img src="${emoji}" alt="x"/>`)))
    expect(blocksOf(rich.html`<img src="${emoji}" alt="a${'b'}"/>`)).toEqual(blocksOf(rich.html(`<img src="${emoji}" alt="ab"/>`)))
    expect(() => rich.html`<img src="${'tg://photo?id=1'}"/>`).toThrow(/only work in raw dialect/)
    expect(() => rich.html`<video src="${'tg://x?id=1'}"></video>`).toThrow(/only work in raw dialect/)
    expect(blocksOf(rich.html.lenient`<img src="${'tg://photo?id=1'}"/>`)).toEqual(blocksOf(rich.html.lenient('<img src="tg://photo?id=1"/>')))
  })
})

describe('interpolated tg:// urls holding placeholder characters', () => {
  const evil = 'tg://emoji?id=\u00011\u0001'
  const emojiId = (blocks: unknown[]) =>
    ((blocks[0] as { text: { custom_emoji_id: string } }).text).custom_emoji_id

  it('never resolve against other interpolations in markdown', () => {
    expect(emojiId(blocksOf(rich.md.lenient`![a](${evil})

${'SECRET'}`))).toBe('\u00011\u0001')
  })

  it('never resolve against other interpolations in html', () => {
    expect(emojiId(blocksOf(rich.html.lenient`<img src="${evil}" alt="x"/>${'SECRET'}`))).toBe('\u00011\u0001')
  })
})
